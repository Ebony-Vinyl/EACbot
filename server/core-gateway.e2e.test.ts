import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { sessionCookieName } from "./request-auth.ts";
import { fixtureApi } from "../scripts/testing/preview-fixture.ts";
import { allowed, ownsCore, proxyCore } from "../packages/core-gateway/proxy.ts";
import { join } from "node:path";
import { request, createServer, IncomingMessage } from "node:http";
import { Socket } from "node:net";

it("excludes shared principals and service calls even with an admin flag", () => {
  const request = new IncomingMessage(new Socket());
  const admin = { kind: "session" as const, via: "bearer", scopes: ["admin"], session: {} };
  expect(allowed(admin, false, request)).toBe(true);
  expect(allowed(admin, true, request)).toBe(false);
  expect(allowed({ ...admin, session: { teamRole: "member" } }, false, request)).toBe(false);
  expect(allowed({ ...admin, session: { moveIn: "one" } }, false, request)).toBe(false);
  expect(allowed({ ...admin, session: { membershipAuthority: "portal" } }, false, request)).toBe(false);
  expect(allowed({ kind: "loopback", trust: "service" }, false, request)).toBe(false);
  expect(allowed({ kind: "loopback", companionDevice: "phone" }, false, request)).toBe(false);
});

it("serves personal owners and admins through the legacy listener without promoting clients", async () => {
  const fixture = await launchVerificationServer({});
  try {
    const { JsonTerminalRefStore } = await import("../core/terminal/bootstrap.ts");
    new JsonTerminalRefStore(join(fixture.info.dataDir, "task-core", "terminals.json")).save([{
      id: "gateway-test", environmentId: "offline-fixture", nativeId: "fixture", createdMs: 1,
      tool: "hermes", missionId: "m", runId: "r", createdAt: "2026-01-01T00:00:00.000Z",
    }]);
    const url = fixture.info.url;
    const api = fixtureApi(url, { headers: { origin: url } });
    async function pair(...scopes: string[]) {
      const { code } = await api("POST", "/api/auth/pairing", { label: "Fixture", scopes });
      const { token } = await api("POST", "/api/auth/pair", { code, label: "Fixture" });
      expect(token).toBeTruthy();
      return { authorization: "Bearer " + token };
    }
    const client = await pair("client");
    const admin = await pair("admin", "client");
    const adminOnly = await pair("admin");
    expect((await fetch(url + "/api/auth/session", { headers: adminOnly })).status).toBe(403);
    const local = await api("GET", "/api/auth/session");
    expect(local.coreAccess).toBe(true);
    const cookieName = sessionCookieName(Number(new URL(url).port), local.environmentId);
    const browser = { cookie: cookieName + "=" + admin.authorization.slice(7), origin: url };
    const signedIn = await fetch(url + "/api/auth/session", { headers: browser });
    expect(await signedIn.json()).toMatchObject({ via: "cookie", coreAccess: true });
    expect((await fetch(url + "/api/v1/agents", { headers: browser })).status).toBe(200);
    for (const headers of [client, admin]) {
      const session = await fetch(url + "/api/auth/session", { headers });
      expect(await session.json()).toMatchObject({ coreAccess: headers === admin });
    }
    const agents = url + "/api/v1/agents";
    const denied = await fetch(agents, { headers: client });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "core_owner_required" });
    expect((await fetch(agents, { headers: { authorization: "Bearer unknown" } })).status).toBe(403);
    expect((await fetch(agents, { headers: adminOnly })).status).toBe(200);
    const owner = await api("GET", "/api/v1/agents");
    expect(owner.agents).toBeInstanceOf(Array);
    const response = await fetch(agents, { headers: admin });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(owner);
    const terminal = await api("POST", "/api/v1/terminals/gateway-test/ticket", {});
    const upgrade = (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      const req = request(url + terminal.path + "?ticket=" + encodeURIComponent(terminal.ticket), {
        signal: AbortSignal.timeout(5000),
        headers: { ...headers, origin: url, connection: "Upgrade", upgrade: "websocket",
          "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" },
      });
      req.once("error", reject);
      req.once("response", res => { res.resume(); resolve(res.statusCode!); });
      req.once("upgrade", (res, socket) => { socket.destroy(); resolve(res.statusCode!); });
      req.end();
    });
    expect(await upgrade(client)).toBe(403);
    expect(await upgrade({})).toBe(101);
    expect(await upgrade({})).toBe(401);
    const ticket = await api("POST", "/api/v1/events/ticket", {});
    expect(ticket.ticket).toBeTruthy();
    const streamUrl = url + "/api/v1/events?ticket=" + encodeURIComponent(ticket.ticket);
    const stream = await fetch(streamUrl, { headers: admin, signal: AbortSignal.timeout(5000) });
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    await stream.body?.cancel();
    expect((await fetch(streamUrl, { headers: admin })).status).toBe(401);
    expect((await fetch(url + "/api/health")).status).toBe(200);
  } finally {
    await fixture.close();
  }
}, 90000);

it("keeps direct device pairing separate and relays ticket-bound terminal upgrades", async () => {
  const { createHttpFixture } = await import("../core/http/testing/fixture.ts");
  const { createUpgrades } = await import("./routes/upgrades.ts");
  const core = await createHttpFixture();
  const gateway = createServer();
  const upgrades = createUpgrades();
  const owner = core.session("owner");
  upgrades.route(ownsCore);
  upgrades.attach(gateway, (req, res) => proxyCore(req, res, new URL(req.url!, core.base), upgrades.pending(req), async () => ({
    baseUrl: core.base + "/api/v1", token: owner.token, session: { scope: "owner", expiresAt: new Date(owner.session.expiresAt).toISOString() },
  })));
  try {
    const claim = await core.request("/api/v1/pairing/claim", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: core.identity.issuePairingCode().code, label: "Android" }),
    });
    const paired = await claim.json() as { session: { scope: string }; token: string };
    expect(paired.session.scope).toBe("device");
    expect((await core.request("/api/v1/agents", { token: paired.token })).status).toBe(200);
    await new Promise<void>(resolve => gateway.listen(0, "127.0.0.1", resolve));
    const address = gateway.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const { ticket } = core.identity.issueTicket({ sessionId: owner.session.id, scope: "owner" }, "terminal", "term-1");
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/v1/terminals/term-1/stream?ticket=${ticket}`);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onerror = () => reject(new Error("upgrade failed"));
      });
      expect(core.streams.opened[0]).toMatchObject({ terminalId: "term-1", scope: "owner" });
    } finally {
      socket.close();
    }
  } finally {
    upgrades.close();
    gateway.close();
    await core.close();
  }
});

it("does not start a desktop fallback and ignores unrelated IPC replies", async () => {
  const { coreHost } = await import("../packages/core-gateway/host.ts");
  const { EventEmitter } = await import("node:events");
  const port = Object.assign(new EventEmitter(), {
    postMessage({ id }: { id: string }) {
      const connection = { baseUrl: "http://127.0.0.1:1234/api/v1", session: { scope: "owner" }, token: "fixture" };
      port.emit("message", { data: { type: "eac-core-ready", id: "other" } });
      port.emit("message", { data: { type: "eac-core-ready", id, connection } });
    },
  });
  const host = coreHost("unused", true, port);
  expect((await host.connect()).token).toBe("fixture");
  expect(port.listenerCount("message")).toBe(0);
  host.stop();
  await expect(host.connect()).rejects.toThrow("stopped");
});
