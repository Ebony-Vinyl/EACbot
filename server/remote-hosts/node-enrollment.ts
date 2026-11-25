import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

interface NodeRecord { id: string; hostId: string; identity: string; tokenHash: string; enrolledAt: number }
interface Pending { hostId: string; identity: string; expiresAt: number }
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const sameHash = (left: string, right: string) => /^[a-f0-9]{64}$/.test(left) && /^[a-f0-9]{64}$/.test(right) && timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));

export class NodeEnrollmentStore {
  readonly #file: string;
  readonly #now: () => number;
  readonly #pending = new Map<string, Pending>();
  #nodes: NodeRecord[];
  #saved: string | null;
  constructor(file: string, now = Date.now) {
    this.#file = file; this.#now = now;
    this.#saved = existsSync(file) ? readFileSync(file, "utf8") : null;
    const document = this.#saved === null ? { version: 1, nodes: [] } : JSON.parse(this.#saved);
    if (document?.version !== 1 || !Array.isArray(document.nodes)) throw new Error("Invalid node enrollment store");
    const ids = new Set<string>(), hosts = new Set<string>();
    for (const node of document.nodes) {
      if (typeof node?.id !== "string" || !/^[a-f0-9-]{36}$/.test(node.id) || !/^vps-[a-f0-9]{64}$/.test(node.hostId) || !/^[a-f0-9]{64}$/.test(node.identity) || !/^[a-f0-9]{64}$/.test(node.tokenHash) || !Number.isSafeInteger(node.enrolledAt) || ids.has(node.id) || hosts.has(node.hostId)) throw new Error("Invalid node enrollment record");
      ids.add(node.id); hosts.add(node.hostId);
    }
    this.#nodes = document.nodes;
  }
  issue(hostId: string, identity: string) {
    if (!/^vps-[a-f0-9]{64}$/.test(hostId) || !/^[a-f0-9]{64}$/.test(identity)) throw new Error("Invalid host enrollment identity");
    for (const [key, pending] of this.#pending) if (pending.expiresAt <= this.#now() || pending.hostId === hostId) this.#pending.delete(key);
    if (this.#pending.size >= 100) throw new Error("Too many pending node enrollments");
    const code = randomBytes(32).toString("base64url"), expiresAt = this.#now() + 10 * 60_000;
    this.#pending.set(digest(code), { hostId, identity, expiresAt });
    return { code, expiresAt };
  }
  redeem(code: string, identityForHost: (hostId: string) => string | undefined) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw new Error("Invalid or expired enrollment code");
    const hash = digest(code), pending = this.#pending.get(hash);
    if (!pending || pending.expiresAt <= this.#now()) { this.#pending.delete(hash); throw new Error("Invalid or expired enrollment code"); }
    if (identityForHost(pending.hostId) !== pending.identity) throw new Error("Host identity changed; issue a new enrollment code");
    const token = randomBytes(32).toString("base64url");
    const node = { id: randomUUID(), hostId: pending.hostId, identity: pending.identity, tokenHash: digest(token), enrolledAt: this.#now() };
    this.#save([...this.#nodes.filter(entry => entry.hostId !== node.hostId), node]);
    this.#pending.delete(hash);
    return { nodeId: node.id, hostId: node.hostId, token };
  }
  authenticate(nodeId: string, token: string, identityForHost: (hostId: string) => string | undefined): string | undefined {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    const node = this.#nodes.find(entry => entry.id === nodeId);
    if (!node || !sameHash(node.tokenHash, digest(token)) || identityForHost(node.hostId) !== node.identity) return;
    return node.hostId;
  }
  nodeForHost(hostId: string): { id: string; identity: string; enrolledAt: number } | undefined {
    const node = this.#nodes.find(entry => entry.hostId === hostId);
    return node ? { id: node.id, identity: node.identity, enrolledAt: node.enrolledAt } : undefined;
  }
  revoke(hostId: string): void {
    for (const [key, pending] of this.#pending) if (pending.hostId === hostId) this.#pending.delete(key);
    this.#save(this.#nodes.filter(node => node.hostId !== hostId));
  }
  #save(nodes: NodeRecord[]) {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    const lock = `${this.#file}.lock`;
    mkdirSync(lock, { mode: 0o700 });
    const temporary = `${this.#file}.${randomUUID()}.tmp`;
    try {
      const actual = existsSync(this.#file) ? readFileSync(this.#file, "utf8") : null;
      if (actual !== this.#saved) throw new Error("Node enrollment store changed; reload before writing");
      const serialized = JSON.stringify({ version: 1, nodes });
      const fd = openSync(temporary, "wx", 0o600);
      try { writeFileSync(fd, serialized); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, this.#file);
      this.#nodes = nodes;
      this.#saved = serialized;
    } finally { rmSync(temporary, { force: true }); rmSync(lock, { recursive: true }); }
  }
}
