import { soulSystemPrompt } from "./soul.ts";
import { BOT_PROFILE_LIMITS } from "../../shared/bot-profile.ts";
import { inTransaction } from "../missions/db.ts";
import { randomUUID } from "node:crypto";
import {trialDatabase} from "../bootstrap/trial.ts";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdirSync, realpathSync, lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import type { AgentKind } from "../../packages/contracts/agents.ts";
import { hashMemoryText, parseMemoryPath } from "./memory.ts";
import { ApiError } from "../http/errors.ts";

export type Profile = { name: string; agent: AgentKind; instanceId: string; skills: string[] };
type Bot = Profile & { id: string; revision: number };

function directory(path: string) {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  if (!lstatSync(path).isDirectory() || realpathSync(path) !== path)
    throw new ApiError("unsafe_home", "Bot 目录不可用", 409);
  return path;
}

function read(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 262144)
    throw new ApiError("unsafe_document", "只支持不超过 256 KiB 的普通文件", 409);
  return readFileSync(path, "utf8");
}

export class BotHomes {
  readonly db: DatabaseSync;
  readonly dataRoot: string;
  private root: string;
  private mirrors: string;
  private readonly resolve: (kind: AgentKind, id: string) => string | undefined;
  constructor(dataDir: string, resolve: (kind: AgentKind, id: string) => string | undefined) {
    this.resolve = resolve;
    const base = realpathSync(dataDir);
    this.dataRoot=base;
    this.mirrors = directory(join(base, "soul-mirrors"));
    this.root = directory(join(base, "bot-homes"));
    const file = join(base, "eac.db");
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error("invalid eac.db");
    this.db = trialDatabase(file);
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS bot_souls(id TEXT PRIMARY KEY, soul TEXT NOT NULL, soulHash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS manual_reads(bot TEXT,tool TEXT,PRIMARY KEY(bot,tool));
      CREATE TABLE IF NOT EXISTS archive_active(bot TEXT PRIMARY KEY,mode TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS archive_audit(bot TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL,decision TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bot_profiles(id TEXT PRIMARY KEY, profile TEXT NOT NULL, revision INTEGER NOT NULL);`);
  }
  activation(id:string) {
    return this.db.prepare("SELECT mode,payload FROM archive_active WHERE bot=?").get(id);
  }
  list(): Bot[] {
    return this.db
      .prepare("SELECT * FROM bot_profiles ORDER BY rowid")
      .all()
      .map((row) => ({ ...JSON.parse(String(row.profile)), id: String(row.id), revision: Number(row.revision) }));
  }
  get(id: string): Bot {
    const bot = this.list().find((item) => item.id === id);
    if (!bot || !/^[a-f0-9-]{36}$/.test(id)) throw new ApiError("not_found", "找不到 Bot", 404);
    return bot;
  }
  requireAvailable(profile: Profile) {
    let available;
    try {
      available = this.resolve(profile.agent, profile.instanceId);
    } catch {
      available = undefined;
    }
    if (!available || available !== profile.instanceId)
      throw new ApiError("invalid_request", "默认 Agent 实例不可用", 400);
  }
  save(profile: Profile, existing?: { id: string; revision: number }) {
    this.requireAvailable(profile);
    if (existing && this.activation(existing.id) && profile.agent !== "claudeCode")
      throw new ApiError("readonly","导入的 Bot 暂时只能使用已核实的 Claude 实例",409);
    const id = existing?.id ?? randomUUID();
    if (existing) {
      this.get(id);
      if (
        !this.db
          .prepare("UPDATE bot_profiles SET profile=?,revision=revision+1 WHERE id=? AND revision=?")
          .run(JSON.stringify(profile), id, existing.revision).changes
      )
        throw new ApiError("revision_conflict", "Bot 已更新，请重新读取", 409);
    } else {
      const home = join(directory(this.root), id);
      mkdirSync(home, { mode: 0o700 });
      for (const name of ["MEMORY.md"]) writeFileSync(join(home, name), "", { flag: "wx", mode: 0o600 });
      directory(join(home, "skills"));
      directory(join(home, "memory"));
      inTransaction(this.db, () => {
        this.db.prepare("INSERT INTO bot_profiles VALUES(?,?,1)").run(id, JSON.stringify(profile));
        this.db.prepare("INSERT INTO bot_souls VALUES(?,?,?)").run(id, "", hashMemoryText(""));
      });
      this.soul(id);
    }
    return this.get(id);
  }
  private trusted(id: string) {
    const row = this.db.prepare("SELECT soul,soulHash FROM bot_souls WHERE id=?").get(id);
    if (
      !row ||
      typeof row.soul !== "string" ||
      Buffer.byteLength(row.soul) > BOT_PROFILE_LIMITS.soul ||
      hashMemoryText(row.soul) !== row.soulHash
    )
      throw new ApiError("invalid_soul", "可信人格记录无效", 409);
    return row.soul;
  }
  workingDirectory(id: string) {
    this.get(id);
    return directory(join(directory(this.root), id));
  }
  prompt(id: string) {
    return soulSystemPrompt(this.trusted(id));
  }
  private mirror(id: string) {
    return join(directory(join(directory(this.mirrors), id)), "SOUL.md");
  }
  soul(id: string) {
    const { revision } = this.get(id);
    const soul = this.trusted(id);
    const path = this.mirror(id);
    if (!lstatSync(path, { throwIfNoEntry: false })) writeFileSync(path, soul, { flag: "wx", mode: 0o600 });
    const fileText = read(path);
    if (
      fileText === null ||
      Buffer.byteLength(fileText) > BOT_PROFILE_LIMITS.soul ||
      !Buffer.from(fileText).equals(readFileSync(path))
    )
      throw new ApiError("invalid_soul", "人格镜像必须是有效 UTF-8 且不超过 24000 字节", 409);
    return { revision, soul, soulHash: hashMemoryText(soul), fileText, drift: fileText !== soul };
  }
  decide(id: string, revision: number, fileText: string, action: string, edited?: string) {
    return inTransaction(this.db, () => {
      const current = this.soul(id);
      if (current.revision !== revision || current.fileText !== fileText || (action === "save" && current.drift))
        throw new ApiError("revision_conflict", "人格或镜像已变化，请重新读取", 409);
      const soul = action === "save" ? edited! : action === "apply-file" ? fileText : current.soul;
      if (Buffer.byteLength(soul) > BOT_PROFILE_LIMITS.soul)
        throw new ApiError("invalid_soul", "人格不能超过 24000 字节", 400);
      this.db.prepare("UPDATE bot_souls SET soul=?,soulHash=? WHERE id=?").run(soul, hashMemoryText(soul), id);
      this.db.prepare("UPDATE bot_profiles SET revision=revision+1 WHERE id=?").run(id);
      if (action !== "apply-file") {
        const path = this.mirror(id),
          tmp = path + "." + randomUUID();
        writeFileSync(tmp, soul, { flag: "wx", mode: 0o600 });
        try {
          if (read(path) !== fileText) throw new ApiError("revision_conflict", "镜像已变化", 409);
          renameSync(tmp, path);
        } catch (error) {
          unlinkSync(tmp);
          throw error;
        }
      }
      return this.soul(id);
    });
  }
  document(id: string, name: string, change?: { hash: string | null; text: string }) {
    this.get(id);
    {
      try {
        parseMemoryPath(name);
      } catch {
        throw new ApiError("invalid_request", "无效的记忆路径", 400);
      }
    }
    const parts = name.split("/");
    const file = parts.pop()!;
    let home = directory(join(directory(this.root), id));
    for (const part of parts) home = directory(join(home, part));
    const path = join(home, file);
    const text = read(path);
    const hash = text === null ? null : hashMemoryText(text);
    if (!change) return { name, text, hash };
    if (hash !== change.hash) throw new ApiError("revision_conflict", "文件已变化，请重新读取", 409);
    if (Buffer.byteLength(change.text) > 262144) throw new ApiError("invalid_request", "文件过大", 400);
    const tmp = join(home, "." + randomUUID());
    writeFileSync(tmp, change.text, { flag: "wx", mode: 0o600 });
    try {
      if (read(path) !== text) throw new ApiError("revision_conflict", "文件已变化，请重新读取", 409);
      renameSync(tmp, path);
    } catch (e) {
      unlinkSync(tmp);
      throw e;
    }
    return { name, text: change.text, hash: hashMemoryText(change.text) };
  }
}
