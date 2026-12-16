import { archiveReads } from "./check-access.ts";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep, resolve } from "node:path";
import {
  lstatSync,
  realpathSync,
  readdirSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { ApiError } from "../http/errors.ts";
import { privateEntries } from "./member-archive.ts";
import { hashMemoryText } from "./memory.ts";
import { BOT_PROFILE_LIMITS } from "../../shared/bot-profile.ts";

type Obj = Record<string, unknown>;
export type Entry = {
  kind: string;
  key: string;
  owner: string;
  value: Obj;
  bytes?: Buffer;
};
export const sha = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
export function invalid(message: string): never {
  throw new ApiError("legacy_invalid", message, 409);
}
function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const strings = (v: unknown) =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
function metadata(name: string, raw: unknown) {
  const item = obj(raw);
  let host: string | undefined;
  try {
    const u = new URL(String(item.url));
    if (["http:", "https:"].includes(u.protocol)) host = u.origin;
  } catch {}
  const executable =
    typeof item.command === "string"
      ? basename(item.command.replaceAll("\\", "/")).split(/\s/)[0]
      : undefined;
  return {
    name,
    type:
      typeof item.type === "string" &&
      ["http", "sse", "stdio"].includes(item.type)
        ? item.type
        : host
          ? "http"
          : "stdio",
    executable:
      executable && /^[\w.-]+$/.test(executable) ? executable : undefined,
    host,
    digest: raw === undefined ? null : sha(JSON.stringify(raw)),
  };
}
export function scanCopy(source: string, target: string, inspectConfig?: (config: Obj) => void) {
  if (!isAbsolute(source) || lstatSync(source).isSymbolicLink())
    invalid("请选择旧数据目录的离线副本");
  const root = realpathSync(source);
  const live = [
    join(homedir(), ".eacbot"),
    join(homedir(), ".opengrokbot"),
    process.env.EAC_DATA_DIR,
    target,
  ].filter((p): p is string => !!p);
  if (
    live.some((p) => {
      const path = lstatSync(p, { throwIfNoEntry: false })
        ? realpathSync(p)
        : resolve(p);
      return inside(path, root) || inside(root, path);
    })
  )
    invalid("副本不能与运行目录重叠");
  const entries: Entry[] = [];
  const issues: string[] = [];
  const active: string[] = [];
  let size = 0;
  function pathFor(parts: string[]) {
    let p = root;
    for (const part of parts) {
      if (!part || part === "." || part === ".." || /[\\/:\0]/.test(part))
        invalid("副本中有不安全的路径");
      p = join(p, part);
      const st = lstatSync(p, { throwIfNoEntry: false });
      if (!st) return;
      if (
        st.isSymbolicLink() ||
        (!st.isDirectory() && (!st.isFile() || st.nlink !== 1)) ||
        !inside(root, realpathSync(p))
      )
        invalid("副本包含链接或特殊文件");
    }
    return p;
  }
  function bytes(...parts: string[]) {
    const p = pathFor(parts);
    if (!p) return;
    size += lstatSync(p).size;
    if (size > 512 * 1024 * 1024) invalid("副本超过 512 MiB，请分批导入");
    return readFileSync(p);
  }
  const member = bytes("member-archive.json");
  if (member) return privateEntries(JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(member)),invalid);
  function json(...parts: string[]): unknown {
    const data = bytes(...parts);
    return data
      ? JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(data))
      : undefined;
  }
  function sql(file: string, fn: (db: DatabaseSync) => void) {
    const data = bytes(file);
    if (!data) return;
    if (bytes(file + "-journal")?.length)
      invalid("请使用已正常关闭的数据库副本");
    const dir = mkdtempSync(join(tmpdir(), "eac-import-"));
    try {
      const path = join(dir, file);
      writeFileSync(path, data, { mode: 0o600 });
      const wal = bytes(file + "-wal");
      if (wal) writeFileSync(path + "-wal", wal, { mode: 0o600 });
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
        fn(db);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const seen = new Set<string>();
  function add(
    kind: string,
    key: string,
    owner: string,
    value: Obj,
    data?: Buffer,
  ) {
    const k = JSON.stringify([kind, key]);
    if (!key || seen.has(k)) invalid("缺少编号或存在重复记录：" + kind);
    seen.add(k);
    entries.push({ kind, key, owner, value, ...(data ? { bytes: data } : {}) });
  }
  const threads = new Map<string, string>();
  function thread(id: unknown, owner: string, title: unknown) {
    if (typeof id !== "string" || !id) return;
    if (threads.has(id)) {
      if (threads.get(id) !== owner) invalid("会话归属冲突");
      return;
    }
    threads.set(id, owner);
    add("thread", id, owner, { title: typeof title === "string" ? title : id });
  }
  const accounts = obj(json("platforms", "accounts.json")).accounts;
  if (Array.isArray(accounts) && accounts.some(a => obj(a).platform === "qq" && obj(a).registeredSendersOnly === false))
    issues.push("以前允许陌生人，新版本不再允许；需要的人请登记为成员");
  const config = obj(json("config.json"));
  inspectConfig?.(config);
  if (!pathFor(["runtime.db"]))
    issues.push("缺少 runtime.db，无法核实副本以外的在途任务");
  if (!pathFor(["messages.db"]))
    issues.push("缺少 messages.db，仅核对旧 JSON 消息");
  const globalMcp = obj(config.mcpServers);
  const fileNames = readdirSync(root)
    .filter((n) => /^messages-.+\.json$/.test(n))
    .sort();
  const bots = json("bots.json");
  const groups = json("groups.json") ?? [];
  if (!Array.isArray(bots) || !Array.isArray(groups))
    invalid("需要 bots.json 和有效的群聊清单");
  const botIds = new Set(bots.map((b) => obj(b).id));
  for (const [kind, rows] of [
    ["bot", bots],
    ["group", groups],
  ] as const) {
    for (const raw of rows) {
      const b = obj(raw);
      const id = b.id;
      if (typeof id !== "string" || !id || id.includes("\0"))
        invalid("缺少旧编号");
      const owner = kind + ":" + id;
      if (!b.threadId && !Array.isArray(b.tasks))
        issues.push(owner + " 未找到会话编号");
      const name = typeof b.name === "string" ? b.name : id;
      thread(b.threadId, owner, name);
      if (Array.isArray(b.tasks))
        for (const t of b.tasks) thread(obj(t).threadId, owner, obj(t).title);
      if (kind === "group") {
        const members = strings(b.memberIds);
        for (const m of members)
          if (!botIds.has(m)) issues.push(name + " 缺少群成员 " + m);
        add(kind, id, owner, {
          name,
          members,
          defaultResponder: b.defaultResponder,
        });
        continue;
      }
      const soul = typeof b.soul === "string" ? b.soul : "";
      if (Buffer.byteLength(soul) > BOT_PROFILE_LIMITS.soul)
        invalid(name + " 人格超过 24000 字节，无法安全导入");
      const mirror = bytes("bots", id, "SOUL.md");
      if (!mirror) issues.push(name + " 缺少人格镜像，按可信人格重建");
      const drift = !!mirror && !mirror.equals(Buffer.from(soul));
      if (drift) issues.push(name + " 的 SOUL.md 与可信人格不同，待主人裁决");
      if (mirror)
        add(
          "mirror",
          id,
          owner,
          { path: "SOUL.md", digest: sha(mirror) },
          mirror,
        );
      const mcp = strings(b.mcpServers).map((n) =>
        metadata(n, Object.hasOwn(globalMcp, n) ? globalMcp[n] : undefined),
      );
      for (const service of mcp)
        issues.push(
          name +
            " · " +
            service.name +
            (service.digest ? " 含凭据，切换时需要你确认" : " 未找到对应配置"),
        );
      const cwd = typeof b.cwd === "string" ? b.cwd : "";
      const location = cwd;
      const overlap =
        !!cwd &&
        (!isAbsolute(cwd) ||
          [root, target, ...live].some(
            (p) => inside(location, p) || inside(p, location),
          ));
      if (overlap)
        issues.push(
          name +
            " 原工作目录 " +
            cwd +
            " 与数据目录重叠或路径无效，改用空白工作区",
        );
      const skills = Object.entries(
        obj(json("skill-state", id, "skills.json")),
      ).map(([ref, entry]) => ({ ref, enabled: obj(entry).enabled === true }));
      add(kind, id, owner, {
        name,
        soul,
        soulHash: hashMemoryText(soul),
        drift,
        cwd,
        overlap,
        skills,
        connectorReads: archiveReads(b),
        connectorDigest: config.composio ? sha(JSON.stringify([config.composio,archiveReads(b).digest])) : null,
        mcp,
        toolScope: b.toolScope,
        approvalMode: b.approvalMode,
        autoApprove: b.autoApprove,
        modelSelection: b.modelSelection,
        mainThreadId: b.mainThreadChoice ?? b.mainThreadId ?? b.threadId,
        switches: {
          healthTools: b.healthTools,
          homeAccess: b.homeAccess,
          homeZones: b.homeZones,
          musicAccess: b.musicAccess,
          healthShare: obj(config.health).shareWithModels,
          homeDefault: obj(config.home).botAccess,
          musicDefault: obj(config.music).botAccess,
        },
      });
      const base = ["workspaces", id];
      function memory(parts: string[]) {
        if (parts.length > 32) invalid("记忆目录嵌套过深");
        const p = pathFor([...base, ...parts]);
        if (!p) return;
        if (lstatSync(p).isDirectory()) {
          for (const child of readdirSync(p).sort()) memory([...parts, child]);
          return;
        }
        const data = bytes(...base, ...parts)!;
        add(
          "memory",
          JSON.stringify([id, ...parts]),
          owner,
          { path: parts.join("/"), digest: sha(data) },
          data,
        );
      }
      memory(["MEMORY.md"]);
      memory(["memory"]);
    }
  }
  function message(t: string, id: string, raw: unknown) {
    if (!t || !id) invalid("消息缺少会话或消息编号");
    if (!threads.has(t)) {
      thread(t, "orphan", t);
      issues.push("无法对应会话 " + t + "，保留为独立历史");
    }
    add("message", JSON.stringify([t, id]), t, obj(raw));
  }
  sql("messages.db", (db) => {
    for (const row of db
      .prepare("SELECT thread_id,id,json FROM messages ORDER BY rowid")
      .iterate()) {
      message(
        String(row.thread_id),
        String(row.id),
        JSON.parse(String(row.json)),
      );
    }
  });
  for (const name of fileNames) {
    const t = name.slice(9, -5);
    const old = json(name);
    if (!Array.isArray(old)) invalid("消息文件格式错误 " + name);
    if (Array.isArray(old))
      for (const msg of old) {
        const id = obj(msg).id;
        if (typeof id !== "string") invalid("旧消息缺少编号");
        if (!seen.has(JSON.stringify(["message", JSON.stringify([t, id])])))
          message(t, id, msg);
      }
  }
  const legacyRules = json("routines.json");
  const routines = legacyRules === undefined ? [] : obj(legacyRules).routines;
  if (!Array.isArray(routines)) invalid("自动化清单无效");
  for (const raw of routines) {
    const a = obj(raw);
    if (typeof a.id !== "string") invalid("自动化缺少编号");
    const unsupported = !!(
      !["daily", "once", "interval", "cron"].includes(
        String(obj(a.schedule).type),
      ) ||
      (Array.isArray(a.checks) && a.checks.length) ||
      !botIds.has(a.botId)
    );
    if (unsupported)
      issues.push(a.id + " 新版本暂不支持额度重置、条件检查或缺少目标 Bot");
    add("automation", a.id, "bot:" + String(a.botId), {
      definition: a,
      enabled: false,
      unsupported,
    });
  }
  sql("runtime.db", (db) => {
    for (const row of db
      .prepare(
        "SELECT id,status,assignee_bot_id,json FROM assignments WHERE status NOT IN ('completed','failed','cancelled')",
      )
      .iterate()) {
      active.push(String(row.id) + " · " + String(row.status));
      add("assignment", String(row.id), "bot:" + String(row.assignee_bot_id), {
        status: "interrupted",
        history: JSON.parse(String(row.json)),
      });
    }
  });
  return { entries, issues, active };
}
