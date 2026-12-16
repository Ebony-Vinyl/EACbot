import { createHash } from "node:crypto";
const TOPIC_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,199}\.md$/u;
export function isMemoryTopicName(name: string): boolean {
  return TOPIC_NAME.test(name);
}
export const MEMORY_INDEX = "MEMORY.md";

export type MemoryDocKind = "index" | "topic" | "log";

export interface MemoryDocRef {
  path: string;
  kind: MemoryDocKind;
  name: string;
}

export type MemoryStoreErrorCode = "path" | "conflict" | "too-large" | "forbidden";

export class MemoryStoreError extends Error {
  readonly status: number;
  readonly code: MemoryStoreErrorCode;
  readonly currentHash?: string;
  readonly current?: string;
  constructor(code: MemoryStoreErrorCode, status: number, message: string, conflict?: { currentHash: string; current: string }) {
    super(message);
    this.name = "MemoryStoreError";
    this.code = code;
    this.status = status;
    if (conflict) {
      this.currentHash = conflict.currentHash;
      this.current = conflict.current;
    }
  }
}


function pathError(path: string): MemoryStoreError {
  return new MemoryStoreError("path", 400, `not a memory file: ${JSON.stringify(path)} — use MEMORY.md, memory/<topic>.md or memory/log/<day>.md`);
}

/** An allowlist of three shapes, not a sanitiser: anything else would be an arbitrary file read. */
export function parseMemoryPath(path: string): MemoryDocRef {
  if (typeof path !== "string" || !path) throw pathError(path);
  if (path === MEMORY_INDEX) return { path, kind: "index", name: MEMORY_INDEX };
  const parts = path.split("/");
  if (parts.length === 2 && parts[0] === "memory" && isMemoryTopicName(parts[1])) {
    return { path, kind: "topic", name: parts[1] };
  }
  if (parts.length === 3 && parts[0] === "memory" && parts[1] === "log" && isMemoryTopicName(parts[2])) {
    return { path, kind: "log", name: parts[2] };
  }
  throw pathError(path);
}


export function hashMemoryText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
