import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, openSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { assertMigrationState, assertMigrationTransition, type WorkspaceMigrationState } from "./migration-state.ts";

export interface WorkspaceRecord {
  id: string;
  hostId: string;
  name: string;
  createdAt: string;
  revision: number;
  requestId?: string;
  migration?: WorkspaceMigrationState;
  botId?: string;
}
interface Document { version: 1; workspaces: WorkspaceRecord[] }

function validBotIdentity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 200 && Array.from(value).every(character => character.charCodeAt(0) >= 32);
}

function nextRevision(revision: number): number {
  if (!Number.isSafeInteger(revision) || revision < 1 || revision === Number.MAX_SAFE_INTEGER) throw new Error("Workspace revision cannot advance");
  return revision + 1;
}

export class WorkspaceRegistry {
  readonly #file: string;
  #document: Document;
  #saved: string | null;
  constructor(file: string) {
    this.#file = file;
    this.#saved = existsSync(file) ? readFileSync(file, "utf8") : null;
    this.#document = this.#saved === null ? { version: 1, workspaces: [] } : this.#parse(this.#saved);
  }
  #parse(text: string): Document {
    const value = JSON.parse(text);
    if (value?.version !== 1 || !Array.isArray(value.workspaces)) throw new Error("Unsupported workspace registry");
    const ids = new Set<string>();
    const bots = new Set<string>();
    for (const record of value.workspaces) {
      if (typeof record?.id !== "string" || !/^ws-[a-f0-9-]{36}$/.test(record.id) || ids.has(record.id) || typeof record.hostId !== "string" || !/^vps-[a-f0-9]{64}$/.test(record.hostId) || typeof record.name !== "string" || !record.name.trim() || record.name.length > 200 || typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt)) || !Number.isSafeInteger(record.revision) || record.revision < 1) throw new Error("Invalid workspace registry record");
      if (record.requestId !== undefined && (typeof record.requestId !== "string" || !/^[a-f0-9-]{36}$/.test(record.requestId))) throw new Error("Invalid workspace request id");
      if (record.migration !== undefined) assertMigrationState(record.migration);
      if (record.botId !== undefined) {
        if (!validBotIdentity(record.botId) || bots.has(record.botId)) throw new Error("Invalid or duplicate workspace bot binding");
        bots.add(record.botId);
      }
      ids.add(record.id);
    }
    return value;
  }
  list(hostId?: string): WorkspaceRecord[] {
    return this.#document.workspaces.filter(record => hostId === undefined || record.hostId === hostId).map(record => structuredClone(record));
  }
  get(id: string): WorkspaceRecord | undefined { return this.list().find(record => record.id === id); }
  forBot(botId: string): WorkspaceRecord | undefined { return this.list().find(record => record.botId === botId); }
  detachMissingBots(existingBotIds: ReadonlySet<string>): number {
    let changed = 0;
    const workspaces = this.#document.workspaces.map(record => {
      if (record.botId === undefined || existingBotIds.has(record.botId)) return record;
      const updated = { ...record, revision: nextRevision(record.revision) };
      delete updated.botId;
      changed++;
      return updated;
    });
    if (changed) this.#save({ version: 1, workspaces });
    return changed;
  }
  bindBot(id: string, revision: number, botId: string | null): WorkspaceRecord {
    const record = this.get(id);
    if (!record || record.revision !== revision) throw new Error("Workspace revision conflict");
    if (record.migration && !["complete", "rolled-back"].includes(record.migration.phase)) throw new Error("Recover migration before changing the bot binding");
    if (botId !== null && !validBotIdentity(botId)) throw new Error("Invalid bot identity");
    const existing = botId === null ? undefined : this.forBot(botId);
    if (existing && existing.id !== id) throw new Error("Bot is already bound to another workspace");
    const updated = { ...record, revision: nextRevision(revision) };
    if (botId === null) delete updated.botId;
    else updated.botId = botId;
    this.#save({ version: 1, workspaces: this.#document.workspaces.map(entry => entry.id === id ? updated : entry) });
    return structuredClone(updated);
  }
  create(hostId: string, name: string, requestId?: string): WorkspaceRecord {
    if (requestId !== undefined && !/^[a-f0-9-]{36}$/.test(requestId)) throw new Error("Invalid workspace request id");
    const existing = requestId ? this.#document.workspaces.find(record => record.requestId === requestId) : undefined;
    if (existing) {
      if (existing.hostId !== hostId || existing.name !== name.trim()) throw new Error("Workspace request id conflict");
      return structuredClone(existing);
    }
    if (!/^vps-[a-f0-9]{64}$/.test(hostId) || !name.trim() || name.trim().length > 200) throw new Error("Invalid workspace name or host");
    const record = { id: `ws-${randomUUID()}`, hostId, name: name.trim(), createdAt: new Date().toISOString(), revision: 1, ...(requestId ? { requestId } : {}) };
    this.#save({ version: 1, workspaces: [...this.#document.workspaces, record] });
    return { ...record };
  }
  remove(id: string, revision: number): void {
    const record = this.get(id);
    if (!record) return;
    if (record.revision !== revision) throw new Error("Workspace revision conflict");
    if (record.migration && !["complete", "rolled-back"].includes(record.migration.phase)) throw new Error("Recover the workspace migration before removing its record");
    this.#save({ version: 1, workspaces: this.#document.workspaces.filter(entry => entry.id !== id) });
  }
  saveMigration(id: string, revision: number, migration: WorkspaceMigrationState): WorkspaceRecord {
    const record = this.get(id);
    if (!record || record.revision !== revision) throw new Error("Workspace revision conflict");
    assertMigrationTransition(record.migration, migration);
    const updated = { ...record, revision: nextRevision(revision), migration: structuredClone(migration) };
    this.#save({ version: 1, workspaces: this.#document.workspaces.map(entry => entry.id === id ? updated : entry) });
    return structuredClone(updated);
  }
  finishMigration(id: string, revision: number): WorkspaceRecord {
    const record = this.get(id);
    if (!record || record.revision !== revision) throw new Error("Workspace revision conflict");
    if (!record.migration || !["complete", "rolled-back"].includes(record.migration.phase)) throw new Error("Migration is not ready for finalization");
    const updated = { ...record, revision: nextRevision(revision) };
    delete updated.migration;
    this.#save({ version: 1, workspaces: this.#document.workspaces.map(entry => entry.id === id ? updated : entry) });
    return structuredClone(updated);
  }
  advanceRevision(id: string, revision: number): WorkspaceRecord {
    const record = this.get(id);
    if (!record || record.revision !== revision) throw new Error("Workspace revision conflict");
    const updated = { ...record, revision: nextRevision(revision) };
    this.#save({ version: 1, workspaces: this.#document.workspaces.map(entry => entry.id === id ? updated : entry) });
    return structuredClone(updated);
  }
  #save(document: Document): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    const lock = `${this.#file}.lock`;
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("Workspace registry is locked by another writer");
      throw error;
    }
    const temporary = `${this.#file}.${randomUUID()}.tmp`;
    try {
      const actual = existsSync(this.#file) ? readFileSync(this.#file, "utf8") : null;
      if (actual !== this.#saved) throw new Error("Workspace registry changed externally; reload before writing");
      const serialized = JSON.stringify(document);
      const fd = openSync(temporary, "wx", 0o600);
      try { writeFileSync(fd, serialized); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, this.#file);
      this.#document = document;
      this.#saved = serialized;
    } finally {
      rmSync(temporary, { force: true });
      rmSync(lock, { recursive: true });
    }
  }
}
