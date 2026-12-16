import { memberArchive } from "../../packages/team-archive/export.ts";
import { personKey } from "../person-key.ts";
import { resolveMemoryPath } from "../memory-store.ts";
import { memoryFilesOnDisk } from "../workspace.ts";
import { threadsReferencing } from "../message-db.ts";
import { redactSecretsInText } from "../redact.ts";
import { CLOUD_NOBODY_KEY, CLOUD_OUTSIDE_KEY } from "../cloud-sharing.ts";
import type { Store } from "../store.ts";
import type { ThreadStarters } from "../thread-starters.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

export function teamArchive(d: {
  root: string;
  team: string;
  store: Store;
  starters: ThreadStarters;
  visible(auth: RequestAuth): VisibleSet;
  privateTo(id: string): string | null;
  live(id: string): boolean;
}): RouteHandler {
  return async ({ path, method, url, auth, req, res, json }) => {
    if (path !== "/api/team/my-archive") return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    if (
      method !== "GET" ||
      url.search ||
      req.headers["transfer-encoding"] ||
      Number(req.headers["content-length"] ?? 0) !== 0 ||
      auth.kind !== "session" ||
      auth.via === "ticket" ||
      auth.session.membershipAuthority !== "team" ||
      !auth.session.email ||
      !auth.session.teamRole ||
      !d.live(auth.session.id)
    )
      return json(res, 403, { error: "只能导出当前团队会话的资料" });
    const visible = d.visible(auth),
      person = personKey(auth.session);
    const shared = (id: string) =>
      !!d.store.groupByThread(id) ||
      (d.starters.get(id) === undefined && !!d.store.botByThread(id) && !d.store.botByThread(id)?.defaultBot?.person) ||
      [CLOUD_NOBODY_KEY, CLOUD_OUTSIDE_KEY].includes(d.starters.get(id) ?? "");
    const result = memberArchive({
      root: d.root,
      team: d.team,
      person,
      bots: d.store.bots,
      opened: d.starters.threadsOf(person, 50000),
      privateTo: d.privateTo,
      visible: (id) => visible.thread(id),
      canRead: (id) => visible.bot(id),
      messages: (id) => d.store.messagesFor(id),
      refs: threadsReferencing,
      shared,
      picture: (url) => d.store.bots.some((b) => b.avatarUrl === url),
      allowedMemory: (id) =>
        memoryFilesOnDisk(id).map((f) => {
          resolveMemoryPath(id, f.path);
          return f.path;
        }),
      attachment: (name) => visible.attachment(name, threadsReferencing),
      redact: redactSecretsInText,
    });
    if (!d.live(auth.session.id))
      return json(res, 403, { error: "会话已结束" });
    if (!result.send)
      return json(res, 409, { error: "无法安全导出", issues: result.problems });
    await result.send(res);
  };
}
