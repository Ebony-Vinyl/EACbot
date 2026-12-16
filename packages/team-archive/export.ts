import { createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import {
  constants,
  openSync,
  closeSync,
  readFileSync,
  lstatSync,
  fstatSync,
  realpathSync,
  readdirSync,
} from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ServerResponse } from "node:http";
import { layerId, memberAudience } from "../contracts/team-audience.ts";
import type { WireMessage } from "../../shared/wire.ts";

type Bot = {
  id: string;
  name: string;
  threadId: string;
  tasks?: readonly { threadId: string; title?: string }[];
  avatarUrl?: string | null;
};
type Input = {
  root: string;
  team: string;
  person: string;
  bots: readonly Bot[];
  opened: readonly string[];
  privateTo: (id: string) => string | null;
  visible: (id: string) => boolean;
  canRead: (id: string) => boolean;
  messages: (id: string) => readonly WireMessage[];
  refs: (name: string) => readonly string[];
  shared: (id: string) => boolean;
  picture: (url: string) => boolean;
  allowedMemory: (layer: string) => string[];
  attachment: (name: string) => boolean;
  redact: (text: string) => string;
};
const hash = (v: Buffer | string) =>
  createHash("sha256").update(v).digest("hex");
export function memberArchive(d: Input) {
  const root = realpathSync(d.root);
  const problems: string[] = [];
  const files = new Map<
    string,
    {
      name: string;
      bot: string;
      kind: string;
      digest: string;
      size: number;
      data?: string;
    }
  >();
  const chats = [];
  const shells = new Map<string, string>();
  const seen = new Set<string>();
  const opened = new Set(d.opened);
  let bytes = 0,
    messages = 0;
  function file(
    kind: "attachment" | "memory",
    bot: string,
    name: string,
    parts: string[],
    reference = false,
  ) {
    const key = JSON.stringify([kind, bot, name]);
    if (files.has(key)) return;
    let p = root;
    for (const part of parts) {
      if (!part || part === "." || part === ".." || /[\\/:\0]/.test(part))
        throw Error();
      p = join(p, part);
      if (lstatSync(p).isSymbolicLink()) throw Error();
    }
    const st = lstatSync(p);
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      realpathSync(p) !== p ||
      st.size > 64 * 1024 ** 2 ||
      (bytes += st.size) > 192 * 1024 ** 2
    )
      throw Error();
    const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const check = fstatSync(fd);
      if (
        check.dev !== st.dev ||
        check.ino !== st.ino ||
        check.nlink !== 1 ||
        check.size !== st.size
      )
        throw Error();
      const raw = readFileSync(fd);
      if (raw.length !== st.size) throw Error();
      files.set(key, {
        name,
        bot,
        kind,
        size: raw.length,
        digest: hash(raw),
        ...(reference ? {} : { data: raw.toString("base64") }),
      });
    } finally {
      closeSync(fd);
    }
  }
  for (const bot of d.bots) {
    if (!d.canRead(bot.id)) continue;
    const tasks = new Map((bot.tasks ?? []).map((t) => [t.threadId, t.title]));
    if (!tasks.has(bot.threadId)) tasks.set(bot.threadId, undefined);
    for (const [id, title] of tasks) {
      if (!d.visible(id)) continue;
      const owner = d.privateTo(id);
      if (!owner && !d.shared(id) && d.messages(id).length) {
        problems.push(id + " 缺少会话归属记录");
        continue;
      }
      if (owner !== d.person && !opened.has(id)) continue;
      if (!opened.has(id) || owner !== d.person || seen.has(id)) {
        problems.push(id + " 会话归属不一致");
        continue;
      }
      seen.add(id);
      shells.set(bot.id, bot.name);
      const lines = d.messages(id).map((m) => {
        messages++;
        const attachments: string[] = [];
        for (const [index, a] of (m.attachments ?? []).entries()) {
          const name = basename(a.path);
          try {
            if (
              !/^[\w.-]+$/.test(name) ||
              resolve(a.path) !== resolve(d.root, "attachments", name) ||
              !d.attachment(name)
            )
              throw Error();
            const refs = d.refs(name);
            if (!refs.includes(id)) throw Error();
            const shared =
              d.picture("/api/attachments/" + name) ||
              refs.some((t) => d.shared(t));
            if (refs.some((t) => !d.shared(t) && !d.privateTo(t)))
              throw Error();
            file("attachment", bot.id, name, ["attachments", name], shared);
            attachments.push(name);
          } catch {
            problems.push(
              id +
                " / " +
                m.id +
                " 附件 " +
                (index + 1) +
                " 无法核实归属或读取",
            );
          }
        }
        const text = ["secret", "signin", "connector"].includes(m.kind)
          ? "[" + m.kind + "]"
          : d.redact(m.text ?? "[" + m.kind + "]");
        return { id: m.id, role: m.role, text, attachments, at: m.at };
      });
      chats.push({
        bot: bot.id,
        id,
        title: d.redact(title || "会话"),
        messages: lines,
      });
    }
    const layer = layerId(bot.id, memberAudience(d.person));
    const dir = join(root, "workspaces", layer);
    try {
      if (!/^[\w-]+$/.test(bot.id)) throw Error();
      if (!lstatSync(dir, { throwIfNoEntry: false })) continue;
      if (realpathSync(dir) !== dir || !lstatSync(dir).isDirectory())
        throw Error();
      const allowed = new Set(d.allowedMemory(layer));
      function collect(name: string) {
        const path = join(dir, name),
          st = lstatSync(path, { throwIfNoEntry: false });
        if (!st) return;
        if (st.isDirectory() && (name === "memory" || name === "memory/log")) {
          for (const child of readdirSync(path).sort())
            collect(name + "/" + child);
          return;
        }
        if (!allowed.has(name)) {
          problems.push(bot.id + " 记忆条目 " + name + " 不在可读清单");
          return;
        }
        try {
          file("memory", bot.id, name, [
            "workspaces",
            layer,
            ...name.split("/"),
          ]);
          shells.set(bot.id, bot.name);
        } catch {
          problems.push(bot.id + " 记忆条目 " + name + " 无法安全读取");
        }
      }
      collect("MEMORY.md");
      collect("memory");
    } catch {
      problems.push(bot.id + " 无法核实个人记忆目录");
    }
  }
  if (problems.length) return { problems };
  const bots = Array.from(shells, ([id, name]) => ({ id, name }));
  const counts = {
    bots: bots.length,
    threads: chats.length,
    messages,
    files: files.size,
  };
  if (files.size > 50000) return { problems: ["文件超过归档上限"] };
  let about;
  try {
    const dir = join(root,"people",d.person);
    const path = join(dir,"about.json");
    const st = lstatSync(path,{throwIfNoEntry:false});
    if(st){
      if(!st.isFile() || st.nlink!==1 || realpathSync(path)!==path || st.size>65536) throw Error();
      const doc = JSON.parse(readFileSync(path,"utf8"));
      if(doc.version!==1 || typeof doc.aboutMe!=="string" || doc.aboutMe.length>8000) throw Error();
      const text=doc.aboutMe.slice(0,4000);
      about={text,digest:hash(text)};
    }
  } catch { return {problems:["个人资料无法安全读取"]}; }
  const header = JSON.stringify({
    about,
    format: "eac-member-v1",
    source: hash(JSON.stringify([d.team, d.person])),
    counts,
    bots,
    chats,
  });
  if (Buffer.byteLength(header) > 96 * 1024 ** 2)
    return { problems: ["会话超过归档上限"] };
  async function send(res: ServerResponse) {
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="member-archive.json"',
    );
    function* chunks() {
      yield header.slice(0, -1) + ',"files":[';
      let comma = "";
      for (const f of files.values()) {
        yield comma + JSON.stringify(f);
        comma = ",";
      }
      yield "]}";
    }
    await pipeline(Readable.from(chunks()), res);
  }
  return { send };
}
