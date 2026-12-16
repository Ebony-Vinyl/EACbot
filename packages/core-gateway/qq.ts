import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { chmodSync, existsSync, lstatSync } from "node:fs";
import type { Connection } from "./host.ts";
import type {
  PlatformInboundDeps,
  PlatformDelivery,
} from "../../server/host/platform-inbound.ts";
import type { PlatformRoute } from "../../server/plugins/platform-accounts.ts";

type Delivered = Extract<PlatformRoute, { action: "delivered" }>;
type Entry = {
  id: string;
  account: string;
  bot: string;
  route: string;
  state: string;
  delivery: string;
  created: number;
  thread: string;
  notice: string | null;
};
const hash = (...items: unknown[]) =>
  createHash("sha256").update(JSON.stringify(items)).digest("hex");
const day = 86400000;
const labels: Record<string, string> = {
  unknown: "发送结果未知",
  refused: "QQ 拒绝发送",
  expired: "已过期",
  revoked: "已撤销，未发送",
  waiting: "QQ 未回复",
  missing: "QQ 未回复（无法恢复收件人）",
};
const inactive = "此 Bot 尚未激活，请主人在 EACbot 里处理";
const unsupported = "这个 Bot 的引擎不支持访客对话";
function metadata({ event, account, principal, botId, audienceId }: Delivered) {
  const { accountId, eventId, receivedAt, conversation, sender } = event;
  return JSON.stringify({
    event: {
      platform: "qq",
      accountId,
      eventId,
      receivedAt,
      conversation: { kind: conversation.kind, id: conversation.id },
      sender: { id: sender.id },
    },
    botId,
    audienceId,
    identity: hash(principal, account.externalAccountId),
  });
}
export function qqBridge(connect: () => Promise<Connection>, root: string) {
  const active = process.env.EAC_CORE_TAKEOVER === "1";
  const file = join(root, "qq-delivery.sqlite");
  if (!active && !existsSync(file)) return undefined;
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1))
    throw Error("QQ 回执路径无效");
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  db.exec(`CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY,account TEXT,bot TEXT,route TEXT,thread TEXT,state TEXT,created INTEGER,until INTEGER,lease TEXT,notice TEXT,closed INTEGER,delivery TEXT);
 CREATE INDEX IF NOT EXISTS waiting ON deliveries(state,account,created);
 CREATE TABLE IF NOT EXISTS outdated(account TEXT PRIMARY KEY)`);
  const outdated = (account: string) =>
    db.prepare("INSERT OR IGNORE INTO outdated VALUES(?)").run(account);
  function sweep() {
    const now = Date.now();
    db.prepare(
      "UPDATE deliveries SET state='unknown',lease=NULL WHERE state='leased' AND until<=?",
    ).run(now);
    db.prepare(
      "UPDATE deliveries SET state='expired' WHERE (state='ready' AND created<=?) OR (state='retry' AND until<=?)",
    ).run(now - day, now);
    db.prepare("DELETE FROM deliveries WHERE closed<=?").run(now - 30 * day);
  }
  const all = (where: string, ...params: (string | number)[]) =>
    db
      .prepare("SELECT * FROM deliveries WHERE " + where)
      .all(...params) as unknown as Entry[];
  async function request(path: string, payload?: object) {
    const conn = await connect();
    const response = await fetch(conn.baseUrl + "/qq/inbound" + path, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: "Bearer " + conn.token,
        "Content-Type": "application/json",
      },
      ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}),
    });
    if (!response.ok) throw Error("QQ 接管不可用");
    return (await response.json()) as {
      done?: boolean;
      text?: string;
      receipt?: string;
      missing?: string[];
    };
  }
  function valid(deps: PlatformInboundDeps, row: Entry) {
    const route = deps.accounts.resolveInbound(JSON.parse(row.route).event, {
      remember: false,
      ignoreDuplicate: true,
    });
    return (
      route.action === "delivered" &&
      route.known &&
      metadata(route) === row.route
    );
  }
  function ready(id: string, text: string) {
    const notice =
      text === inactive
        ? "inactive"
        : text === unsupported
          ? "unsupported"
          : null;
    db.prepare(
      "UPDATE deliveries SET state=?,notice=? WHERE id=? AND state='waiting'",
    ).run(
      text.trim()
        ? Date.now() -
            Number(
              db.prepare("SELECT created FROM deliveries WHERE id=?").get(id)
                ?.created,
            ) >=
          day
          ? "expired"
          : "ready"
        : "missing",
      notice,
      id,
    );
  }
  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try {
      sweep();
      for (const row of all(
        "state='waiting' ORDER BY until,created LIMIT 15",
      )) {
        db.prepare("UPDATE deliveries SET until=? WHERE id=?").run(
          Date.now(),
          row.id,
        );
        const reply = await request("/" + row.id + "?delivery=" + row.delivery);
        if (reply.done) ready(row.id, reply.text ?? "");
      }
    } finally {
      polling = false;
    }
  }
  let reconciled = false;
  async function reconcile() {
    if (reconciled || !active) return;
    const { missing } = await request("/unrouted");
    for (const id of missing ?? [])
      if (/^[a-f0-9]{64}$/.test(id))
        db.prepare(
          "INSERT OR IGNORE INTO deliveries(id,state,created,bot) SELECT ?,'missing',?,'QQ' WHERE (SELECT count(*) FROM deliveries)<50000",
        ).run(id, Date.now());
    reconciled = true;
  }
  const refresh = () => void poll().catch(() => {});
  setInterval(refresh, 3000).unref();
  refresh();
  async function deliver(
    deps: PlatformInboundDeps,
    route: Delivered,
    _raw: unknown,
    speak: (bot: string, thread: string, text: string) => { speak: boolean },
  ): Promise<PlatformDelivery> {
    const { event, botId, audienceId, principal } = route;
    const threadId = hash(botId, event.accountId, audienceId),
      id = hash(event.accountId, event.eventId);
    const seen = () => deps.accounts.markSeen(event.accountId, event.eventId);

    if (!route.known) {
      seen();
      return {
        status: 200,
        body: {
          route: { action: "ignored", reason: "unregistered-sender", event },
        },
      };
    }
    if (all("id=?", id).length) {
      seen();
      return { status: 200, body: { route, threadId, silent: true } };
    }
    if (!active)
      return { status: 409, body: { error: "QQ 未接管", code: "inactive" } };
    if (all("thread=? AND state='waiting'", threadId).length)
      return {
        status: 409,
        body: {
          route,
          threadId,
          error: "QQ 会话正在回复",
          code: "thread_busy",
        },
      };
    if (!speak(botId, threadId, event.text!).speak) {
      seen();
      return { status: 200, body: { route, threadId, silent: true } };
    }
    try {
      await connect();
    } catch {
      return {
        status: 502,
        body: { error: "QQ 接管不可用", code: "unavailable" },
      };
    }
    const check = deps.accounts.resolveInbound(event, {
      remember: false,
      ignoreDuplicate: true,
    });
    if (
      check.action !== "delivered" ||
      !check.known ||
      metadata(check) !== metadata(route)
    )
      return { status: 200, body: { route } };
    const delivery = randomUUID();
    if (
      !db
        .prepare(
          "INSERT INTO deliveries(id,account,bot,route,thread,state,created,delivery) SELECT ?,?,?,?,?,'waiting',?,? WHERE (SELECT count(*) FROM deliveries)<50000 AND NOT EXISTS(SELECT 1 FROM deliveries WHERE id=? OR (thread=? AND state='waiting'))",
        )
        .run(
          id,
          event.accountId,
          botId,
          metadata(route),
          threadId,
          Date.now(),
          delivery,
          id,
          threadId,
        ).changes
    )
      return { status: 500, body: { error: "QQ 回执已满", code: "internal" } };
    try {
      const reply = await request("", {
        delivery,
        account: event.accountId,
        event: event.eventId,
        bot: botId,
        audience: audienceId,
        kind: event.conversation.kind,
        role: principal.kind === "owner" ? "owner" : "member",
        sender: event.sender.id,
        text: event.text,
      });
      if (reply.done) ready(id, reply.text ?? "");
      seen();
      return { status: 202, body: { route, threadId, accepted: true } };
    } catch {
      return {
        status: 500,
        body: { error: "QQ 接管不可用", code: "internal" },
      };
    }
  }
  const text = async (row: Entry) =>
    row.notice === "inactive"
      ? inactive
      : row.notice === "unsupported"
        ? unsupported
        : (await request("/" + row.id + "?delivery=" + row.delivery)).text;
  async function claim(deps: PlatformInboundDeps, account: string) {
    sweep();
    db.prepare("DELETE FROM outdated WHERE account=?").run(account);
    const row = all(
      "account=? AND state IN ('ready','retry') ORDER BY created LIMIT 1",
      account,
    )[0];
    if (!row) return null;
    await connect();
    if (!valid(deps, row)) {
      db.prepare(
        "UPDATE deliveries SET state='revoked',closed=? WHERE id=? AND state IN ('ready','retry')",
      ).run(Date.now(), row.id);
      return null;
    }
    const body = await text(row);
    if (!body) {
      db.prepare(
        "UPDATE deliveries SET state='missing' WHERE id=? AND state=?",
      ).run(row.id, row.state);
      return null;
    }
    const now = Date.now();
    sweep();
    if (!valid(deps, row)) {
      db.prepare(
        "UPDATE deliveries SET state='revoked',closed=? WHERE id=? AND state IN ('ready','retry')",
      ).run(now, row.id);
      return null;
    }
    const lease = randomUUID();
    if (
      !db
        .prepare(
          "UPDATE deliveries SET state='leased',lease=?,until=? WHERE id=? AND state=?",
        )
        .run(lease, now + 60000, row.id, row.state).changes
    )
      return null;
    const { event } = JSON.parse(row.route);
    return {
      id: row.id,
      lease,
      accountId: account,
      conversationId: event.conversation.id,
      conversationKind: event.conversation.kind,
      replyToEventId: event.eventId,
      threadId: row.thread,
      text: body,
    };
  }
  function ack(account: string, input: Record<string, unknown>) {
    sweep();
    return (
      typeof input.id === "string" &&
      typeof input.lease === "string" &&
      !!db
        .prepare(
          "UPDATE deliveries SET state=?,closed=?,lease=NULL WHERE account=? AND id=? AND state='leased' AND lease=?",
        )
        .run(input.action==="reject"?"refused":input.action==="revoke"?"revoked":"done", input.action==="reject"?null:Date.now(), account, input.id, input.lease).changes
    );
  }
  function decide(input: Record<string, unknown>) {
    sweep();
    if (typeof input.id !== "string" || typeof input.state !== "string")
      return false;
    if (
      input.action === "retry" &&
      ["unknown", "expired", "refused"].includes(input.state)
    )
      return !!db
        .prepare(
          "UPDATE deliveries SET state='retry',until=? WHERE id=? AND state=?",
        )
        .run(Date.now() + day, input.id, input.state).changes;
    return (
      input.action === "close" &&
      !!labels[input.state] &&
      !!db
        .prepare(
          "UPDATE deliveries SET state='done',closed=? WHERE id=? AND state=?",
        )
        .run(Date.now(), input.id, input.state).changes
    );
  }
  async function attention() {
    sweep();
    await reconcile().catch(() => {});
    const rows = all(
      "state IN ('unknown','expired','refused','revoked','missing') OR (state='waiting' AND created<=?) ORDER BY created LIMIT 30",
      Date.now() - 1800000,
    );
    const items = await Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        bot: row.bot,
        state: row.state,
        label: labels[row.state],
        text: ["unknown", "expired", "refused"].includes(row.state)
          ? await text(row).catch(() => undefined)
          : undefined,
      })),
    );
    return { items, full:Number(db.prepare("SELECT count(*) AS n FROM deliveries").get()?.n)>=50000, upgrade: !!db.prepare("SELECT 1 FROM outdated").get() };
  }
  return Object.assign(deliver, {
    active,
    owns: (account: string, event: string) =>
      !!db
        .prepare("SELECT 1 FROM deliveries WHERE id=?")
        .get(hash(account, event)),
    claim,
    ack,
    decide,
    attention,
    outdated,
    pending: () =>
      Number(
        db
          .prepare("SELECT count(*) AS n FROM deliveries WHERE state='waiting'")
          .get()?.n,
      ),
  });
}
