import { z } from "zod";
import { createHash } from "node:crypto";
import type { Entry } from "./legacy-source.ts";

const id = z.string().min(1).max(512);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const line = z.strictObject({
  id,
  role: z.enum(["bot", "user"]),
  text: z.string(),
  at: z.number(),
  attachments: z.array(id),
});
const pack = z.strictObject({
  format: z.literal("eac-member-v1"),
  source: digest,
  about: z.strictObject({text:z.string().max(4000),digest}).optional(),
  counts: z.strictObject({
    bots: z.number(),
    threads: z.number(),
    messages: z.number(),
    files: z.number(),
  }),
  bots: z.array(z.strictObject({ id, name: z.string() })),
  chats: z.array(
    z.strictObject({ bot: id, id, title: z.string(), messages: z.array(line) }),
  ),
  files: z.array(
    z.strictObject({
      name: id,
      bot: id,
      kind: z.enum(["attachment", "memory"]),
      size: z.number().int().nonnegative(),
      digest,
      data: z.string().optional(),
    }),
  ),
});
const hash = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
export function privateEntries(
  raw: unknown,
  invalid: (reason: string) => never,
) {
  const checked = pack.safeParse(raw);
  if (!checked.success) return invalid("成员归档格式不完整");
  const { counts, bots, chats, files, source } = checked.data;
  const entries: Entry[] = [];
  const keys = new Set<string>();
  const key = (...parts: string[]) =>
    "private:" + hash(JSON.stringify([source, ...parts]));
  const add = (entry: Entry) => {
    if (keys.has(entry.key)) invalid("成员归档编号重复");
    keys.add(entry.key);
    entries.push(entry);
  };
  const owners = new Set(bots.map((b) => b.id));
  const attached = new Set<string>();
  let total = 0;
  const about=checked.data.about;
  if(about){
    if(hash(about.text)!==about.digest)invalid("个人资料摘要不一致");
    const owner=key("about",about.digest);
    add({kind:"privateAbout",key:owner,owner,value:{name:about.text}});
  }
  for (const b of bots) {
    const owner = key("shell", b.id);
    add({
      kind: "private",
      owner,
      key: owner,
      value: { name: b.name, originalId: b.id },
    });
  }
  for (const chat of chats) {
    if (!owners.has(chat.bot)) invalid("缺少会话所属 Bot");
    const owner = key("chat", chat.id);
    add({
      kind: "thread",
      key: owner,
      owner: key("shell", chat.bot),
      value: { title: chat.title },
    });
    for (const m of chat.messages) {
      total++;
      for (const name of m.attachments)
        attached.add(key("attachment", chat.bot, name));
      add({
        kind: "message",
        key: key("line", chat.id, m.id),
        owner,
        value: { ...m, text: [m.text, ...m.attachments].join("\n") },
      });
    }
  }
  for (const f of files) {
    const k = key(f.kind, f.bot, f.name);
    if (!owners.has(f.bot) || (f.kind === "attachment" && !attached.delete(k)))
      invalid("文件归属不一致");
    if (f.data !== undefined) {
      const bytes = Buffer.from(f.data, "base64");
      if (
        bytes.length !== f.size ||
        hash(bytes) !== f.digest ||
        bytes.toString("base64") !== f.data
      )
        invalid("文件摘要不一致");
    } else if (f.kind !== "attachment") invalid("记忆文件内容缺失");
    add({ kind: "privateFile", key: k, owner: key("shell", f.bot), value: f });
  }
  if (
    attached.size ||
    counts.bots !== bots.length ||
    counts.threads !== chats.length ||
    counts.messages !== total ||
    counts.files !== files.length
  )
    invalid("成员归档数量或附件引用不一致");
  return {
    entries,
    issues: ["成员归档仅供查阅，不激活 Bot，不恢复授权或自动化"],
    active: [] as string[],
  };
}
