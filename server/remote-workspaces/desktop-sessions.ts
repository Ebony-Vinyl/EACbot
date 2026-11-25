import { randomUUID } from "node:crypto";

interface Session {
  readonly id: string;
  readonly ownerId: string;
  readonly hostId: string;
  readonly workspaceId: string;
  readonly release: () => void;
  readonly valid?: () => boolean;
  expiresAt: number;
}

export class DesktopSessions {
  readonly #sessions = new Map<string, Session>();
  readonly #now: () => number;
  readonly #ttl: number;
  readonly #timer: ReturnType<typeof setInterval>;
  constructor(options: { now?: () => number; ttlMs?: number } = {}) {
    this.#now = options.now ?? Date.now;
    this.#ttl = options.ttlMs ?? 60_000;
    if (!Number.isFinite(this.#ttl) || this.#ttl < 1) throw new Error("Invalid desktop session timeout");
    this.#timer = setInterval(() => this.sweep(), Math.min(this.#ttl, 10_000));
    this.#timer.unref();
  }
  create(input: Omit<Session, "id" | "expiresAt">): string {
    const id = randomUUID();
    this.#sessions.set(id, { ...input, id, expiresAt: this.#now() + this.#ttl });
    return id;
  }
  renew(id: string, ownerId: string, hostId: string, workspaceId: string): boolean {
    this.sweep();
    const session = this.#sessions.get(id);
    if (!session || session.ownerId !== ownerId || session.hostId !== hostId || session.workspaceId !== workspaceId) return false;
    session.expiresAt = this.#now() + this.#ttl;
    return true;
  }
  close(id: string, ownerId: string): boolean {
    const session = this.#sessions.get(id);
    if (!session || session.ownerId !== ownerId) return false;
    this.#sessions.delete(id);
    session.release();
    return true;
  }
  closeOwner(ownerId: string): void {
    for (const session of this.#sessions.values()) {
      if (session.ownerId === ownerId) this.close(session.id, ownerId);
    }
  }
  sweep(): void {
    const now = this.#now();
    for (const session of this.#sessions.values()) {
      if (session.expiresAt <= now || session.valid?.() === false) this.close(session.id, session.ownerId);
    }
  }
  dispose(): void {
    clearInterval(this.#timer);
    for (const session of this.#sessions.values()) this.close(session.id, session.ownerId);
  }
}
