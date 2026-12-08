import { createHash } from "node:crypto";
import type { EnvironmentRecord } from "../../core/environments/types.ts";
import { NodeEnrollmentStore } from "../remote-hosts/node-enrollment.ts";
import { stableRemoteId } from "../remote-hosts/identity.ts";
import { environmentSshAlias } from "../remote-hosts/ssh-config.ts";
import { ownedHostAsset } from "../remote-hosts/assets.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

export function createOwnedNodeRoutes(
  store: NodeEnrollmentStore,
  environments: () => EnvironmentRecord[],
  now = Date.now,
  publicUrl: () => string | null = () => null,
  remoteAccessRefusal: () => string | undefined = () => undefined,
) {
  const heartbeats = new Map<string, { at: number; architecture: string; dockerAccessible: boolean }>();
  const attempts = new Map<string, { expires: number; count: number }>();
  const identity = (hostId: string) => {
    const record = environments().find(entry => stableRemoteId("vps", environmentSshAlias(entry.id)) === hostId);
    return record ? createHash("sha256").update(JSON.stringify([record.id, record.host, record.port, record.user, record.hostKeyFingerprint])).digest("hex") : undefined;
  };
  const admin: RouteHandler = async ({ path, method, auth, req, res, json }) => {
    if (path === "/api/computers/node-client" && method === "GET") {
      if (!auth.scopes.includes("admin")) return json(res, 403, { error: "forbidden" });
      res.setHeader("content-type", "text/x-python; charset=utf-8");
      res.setHeader("content-disposition", 'attachment; filename="eacbot-node.py"');
      res.setHeader("cache-control", "no-store");
      res.end(ownedHostAsset("node.py")); return;
    }
    const match = path.match(/^\/api\/computers\/hosts\/(vps-[a-f0-9]{64})\/node(?:\/(pair|revoke))?$/);
    if (!match) return PASS;
    res.setHeader("cache-control", "private, no-store");
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "forbidden" });
    if (method === "POST" && !/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) return json(res, 415, { error: "JSON required" });
    const hostId = match[1], current = identity(hostId);
    if (!current) return json(res, 404, { error: "host not registered" });
    const node = store.nodeForHost(hostId);
    if (method === "GET" && !match[2]) {
      const heartbeat = node && node.identity === current ? heartbeats.get(node.id) : undefined;
      return json(res, 200, { hostId, publicUrl: publicUrl(), paired: !!node && node.identity === current, online: !!heartbeat && now() - heartbeat.at < 90_000, lastSeen: heartbeat?.at ?? null, ...(heartbeat ? { architecture: heartbeat.architecture, dockerAccessible: heartbeat.dockerAccessible } : {}) });
    }
    if (method === "POST" && match[2] === "pair") return json(res, 201, { hostId, ...store.issue(hostId, current) });
    if (method === "POST" && match[2] === "revoke") {
      store.revoke(hostId); if (node) heartbeats.delete(node.id);
      return json(res, 200, { hostId, revoked: true });
    }
    return json(res, 405, { error: "method not allowed" });
  };
  const publicRoute = async ({ path, method, req, res, readBody, json }: Omit<RouteContext, "auth" | "url">): Promise<boolean> => {
    if (!path.startsWith("/api/owned-nodes/")) return false;
    const refusal = remoteAccessRefusal();
    if (refusal) {
      json(res, 403, { error: refusal, code: "managed_policy" });
      return true;
    }
    const heartbeatPath = path.match(/^\/api\/owned-nodes\/([a-f0-9-]{36})\/heartbeat$/);
    if (path !== "/api/owned-nodes/enroll" && !heartbeatPath) return false;
    res.setHeader("cache-control", "no-store");
    if (method !== "POST") { json(res, 405, { error: "method not allowed" }); return true; }
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) { json(res, 415, { error: "JSON required" }); return true; }
    for (const [key, value] of attempts) if (value.expires <= now()) attempts.delete(key);
    const key = req.socket.remoteAddress ?? "unknown";
    let attempt = attempts.get(key);
    if (!attempt) {
      if (attempts.size >= 2000) { json(res, 429, { error: "try later" }); return true; }
      attempt = { expires: now() + 60_000, count: 0 }; attempts.set(key, attempt);
    }
    if (++attempt.count > 300) { json(res, 429, { error: "try later" }); return true; }
    const body = await readBody(req, 4096);
    if (!heartbeatPath) {
      try {
        if (typeof body?.code !== "string") throw new Error("invalid code");
        json(res, 201, store.redeem(body.code, identity));
      } catch { json(res, 401, { error: "invalid or expired node enrollment" }); }
      return true;
    }
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(String(req.headers.authorization ?? ""))?.[1] ?? "";
    const hostId = store.authenticate(heartbeatPath[1], token, identity);
    if (!hostId) { json(res, 401, { error: "node authentication failed" }); return true; }
    if (body?.os !== "Linux" || typeof body.architecture !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(body.architecture) || typeof body.dockerAccessible !== "boolean") { json(res, 400, { error: "invalid node observation" }); return true; }
    for (const [id, heartbeat] of heartbeats) if (now() - heartbeat.at > 24 * 60 * 60_000) heartbeats.delete(id);
    heartbeats.set(heartbeatPath[1], { at: now(), architecture: body.architecture, dockerAccessible: body.dockerAccessible });
    json(res, 200, { accepted: true }); return true;
  };
  return { admin, publicRoute };
}
