import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { EnvironmentRecord } from "../../core/environments/types.ts";
import { NodeEnrollmentStore } from "../remote-hosts/node-enrollment.ts";
import { stableRemoteId } from "../remote-hosts/identity.ts";
import { environmentSshAlias } from "../remote-hosts/ssh-config.ts";
import { createOwnedNodeRoutes } from "./owned-nodes.ts";
import type { RouteContext } from "./table.ts";
it("enrolls once, observes heartbeats and rejects the node immediately after revocation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-node-routes-"));
  try {
    const record = { id: "fixture", host: "fixture.invalid", user: "deploy", port: 22, hostKeyFingerprint: "pin" } as EnvironmentRecord;
    const hostId = stableRemoteId("vps", environmentSshAlias(record.id));
    let now = 1000;
    let refusal: string | undefined;
    const routes = createOwnedNodeRoutes(new NodeEnrollmentStore(join(dir, "nodes.json"), () => now), () => [record], () => now, undefined, () => refusal);
    const context = (path: string, body = {}, token?: string, method = "POST") => {
      const json = vi.fn();
      return { json, value: { path, method, auth: { kind: "loopback", scopes: ["admin"] }, req: { headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, socket: { remoteAddress: "127.0.0.1" } }, res: { setHeader: vi.fn() }, readBody: async () => body, json } as unknown as RouteContext };
    };
    const issue = context(`/api/computers/hosts/${hostId}/node/pair`); await routes.admin(issue.value);
    const code = issue.json.mock.calls[0][2].code;
    const enrollment = context("/api/owned-nodes/enroll", { code }); await routes.publicRoute(enrollment.value);
    const node = enrollment.json.mock.calls[0][2];
    const heartbeat = () => context(`/api/owned-nodes/${node.nodeId}/heartbeat`, { os: "Linux", architecture: "x86_64", dockerAccessible: true }, node.token);
    refusal = "Remote access disabled";
    const blocked = heartbeat(); await routes.publicRoute(blocked.value);
    expect(blocked.json).toHaveBeenCalledWith(expect.anything(), 403, { error: refusal, code: "managed_policy" });
    expect(await routes.publicRoute(context("/api/health").value)).toBe(false);
    refusal = undefined;
    const first = heartbeat(); await routes.publicRoute(first.value);
    expect(first.json).toHaveBeenCalledWith(expect.anything(), 200, { accepted: true });
    const state = context(`/api/computers/hosts/${hostId}/node`, {}, undefined, "GET"); await routes.admin(state.value);
    expect(state.json.mock.calls[0][2].online).toBe(true);
    now += 90_000;
    const offline = context(`/api/computers/hosts/${hostId}/node`, {}, undefined, "GET"); await routes.admin(offline.value);
    expect(offline.json.mock.calls[0][2].online).toBe(false);
    const revoke = context(`/api/computers/hosts/${hostId}/node/revoke`); await routes.admin(revoke.value);
    const denied = heartbeat(); await routes.publicRoute(denied.value);
    expect(denied.json).toHaveBeenCalledWith(expect.anything(), 401, expect.anything());
    const reused = context("/api/owned-nodes/enroll", { code }); await routes.publicRoute(reused.value);
    expect(reused.json).toHaveBeenCalledWith(expect.anything(), 401, expect.anything());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
