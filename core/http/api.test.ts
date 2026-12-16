import type { MissionResumePage } from "../../packages/contracts/events.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createHttpFixture, type HttpFixture } from "./testing/fixture.ts";
import { CommandError } from "../../packages/contracts/commands.ts";
import { HostKeyConfirmationRequiredError } from "../environments/errors.ts";

const open: HttpFixture[] = [];

async function fixture(): Promise<HttpFixture> {
  const created = await createHttpFixture();
  open.push(created);
  return created;
}

afterEach(async () => {
  while (open.length > 0) await open.pop()!.close();
});

describe("authentication", () => {
  let f: HttpFixture;

  beforeEach(async () => {
    f = await fixture();
  });

  it("answers health without a session", async () => {
    const response = await f.request("/api/v1/health");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { status: string; version: string; cursor: number };
    expect(body.status).toBe("ok");
    expect(body.version).toBe("test");
    expect(body.cursor).toBe(0);
  });

  it("refuses a route with no Authorization header", async () => {
    const response = await f.request("/api/v1/agents");
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string; details: { requestId: string } } };
    expect(body.error.code).toBe("unauthenticated");
    expect(body.error.details.requestId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it("refuses a token in the query string, because a URL is logged", async () => {
    const session = f.session();
    const response = await f.request(`/api/v1/agents?access_token=${session.token}`);
    expect(response.status).toBe(401);
  });

  it("refuses a bearer with the wrong scheme or an empty token", async () => {
    const session = f.session();
    expect((await f.request("/api/v1/agents", { headers: { authorization: `Basic ${session.token}` } })).status).toBe(401);
    expect((await f.request("/api/v1/agents", { headers: { authorization: "Bearer " } })).status).toBe(401);
  });

  it("refuses an unknown route with the same envelope", async () => {
    const session = f.session();
    const response = await f.request("/api/v1/nope", { token: session.token });
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("not_found");
  });

  it("names the method when the path exists but the method does not", async () => {
    const session = f.session();
    const response = await f.request("/api/v1/health", { method: "POST", token: session.token });
    expect(response.status).toBe(405);
  });

  it("does not leak which part of a token failed", async () => {
    const session = f.session();
    const tampered = `${session.token.slice(0, -4)}AAAA`;
    const response = await f.request("/api/v1/agents", { token: tampered });
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("unauthenticated");
    expect(body.error.message).not.toContain(tampered);
  });

  it("refuses a revoked device immediately", async () => {
    const session = f.session();
    expect((await f.request("/api/v1/missions", { token: session.token })).status).toBe(200);
    f.identity.revokeSession(session.session.id);
    expect((await f.request("/api/v1/missions", { token: session.token })).status).toBe(401);
  });

  it("echoes a well-formed request id and replaces a hostile one", async () => {
    const session = f.session();
    const echoed = await f.request("/api/v1/health", { headers: { "x-request-id": "abc-12345678" } });
    expect(echoed.headers.get("x-request-id")).toBe("abc-12345678");

    const replaced = await f.request("/api/v1/health", { headers: { "x-request-id": "bad id with spaces" } });
    expect(replaced.headers.get("x-request-id")).not.toBe("bad id with spaces");
    expect(replaced.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/u);
    expect(session.token.length).toBeGreaterThan(0);
  });
});

describe("scopes", () => {
  let f: HttpFixture;

  beforeEach(async () => {
    f = await fixture();
  });

  it("lets readonly read and refuses it a mutation", async () => {
    const reader = f.session("readonly");
    expect((await f.request("/api/v1/missions", { token: reader.token })).status).toBe(200);
    const response = await f.request("/api/v1/missions/m1/steer", {
      method: "POST",
      token: reader.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commandId: "c1", expectedRevision: 1, input: "go" }),
    });
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("forbidden");
    expect(f.missions.state.commands).toHaveLength(0);
  });

  it("refuses device the owner-only environment mutation", async () => {
    const device = f.session("device");
    const response = await f.request("/api/v1/environments", {
      method: "POST",
      token: device.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "box", host: "127.0.0.1", user: "me", hostKeyFingerprint: "SHA256:abc" }),
    });
    expect(response.status).toBe(403);
    expect(f.environments.created).toHaveLength(0);
  });

  it("lets owner create an environment and runs the port's check", async () => {
    const owner = f.session("owner");
    const created = await f.request("/api/v1/environments", {
      method: "POST",
      token: owner.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "box", host: "127.0.0.1", user: "me", hostKeyFingerprint: "SHA256:abc" }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { environment: { id: string; status: string } };
    expect(body.environment.status).toBe("unknown");

    f.environments.checkResult = { reachable: false, detail: "connection refused" };
    const tested = await f.request(`/api/v1/environments/${body.environment.id}/test`, {
      method: "POST",
      token: owner.token,
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(tested.status).toBe(200);
    const checked = (await tested.json()) as { reachable: boolean; detail: string };
    expect(checked.reachable).toBe(false);
    expect(checked.detail).toBe("connection refused");

    const list = await f.request("/api/v1/environments", { token: owner.token });
    const listed = (await list.json()) as { environments: { lastTest?: { reachable: boolean } }[] };
    expect(listed.environments[0]?.lastTest?.reachable).toBe(false);
  });

  it("answers a failed create with the environment layer's own kind", async () => {
    const owner = f.session("owner");
    f.environments.createFailure = new HostKeyConfirmationRequiredError("box.example", ["SHA256:scanned"]);
    const response = await f.request("/api/v1/environments", {
      method: "POST",
      token: owner.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "box", host: "box.example", user: "me", hostKeyFingerprint: "SHA256:abc" }),
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("hostKeyConfirmationRequired");
    expect(f.environments.list()).toHaveLength(0);
  });

  it("refuses a test of an environment that does not exist", async () => {
    const owner = f.session("owner");
    const response = await f.request("/api/v1/environments/env-9/test", {
      method: "POST",
      token: owner.token,
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(404);
  });

  it("removes the record and answers 204", async () => {
    const owner = f.session("owner");
    const created = await f.request("/api/v1/environments", {
      method: "POST",
      token: owner.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "box", host: "box.example", user: "me", hostKeyFingerprint: "SHA256:abc" }),
    });
    const body = (await created.json()) as { environment: { id: string } };
    const removed = await f.request(`/api/v1/environments/${body.environment.id}`, { method: "DELETE", token: owner.token });
    expect(removed.status).toBe(204);
    expect(f.environments.removed).toEqual([body.environment.id]);
    expect((await f.request("/api/v1/environments", { token: owner.token })).status).toBe(200);
  });

  it("refuses a secret field in an environment", async () => {
    const owner = f.session("owner");
    const response = await f.request("/api/v1/environments", {
      method: "POST",
      token: owner.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "box", host: "box.example", user: "me", hostKeyFingerprint: "SHA256:abc", privateKey: "-----BEGIN" }),
    });
    expect(response.status).toBe(400);
    expect(f.environments.created).toHaveLength(0);
  });

  it("refuses a create field the route does not read", async () => {
    const owner = f.session("owner");
    const response = await f.request("/api/v1/environments", {
      method: "POST",
      token: owner.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "box", host: "box.example", user: "me", hostKeyFingerprint: "SHA256:abc", password: "hunter2" }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { details: { fields: string[] } } };
    expect(body.error.details.fields).toEqual(["password"]);
    expect(f.environments.created).toHaveLength(0);
  });

  it("never echoes a secret a create carried", async () => {
    const owner = f.session("owner");
    const response = await f.request("/api/v1/environments", {
      method: "POST",
      token: owner.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "box", host: "box.example", user: "me", hostKeyFingerprint: "SHA256:abc", passphrase: "hunter2" }),
    });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("hunter2");
  });
});

describe("pairing", () => {
  it("issues a session once and never again for the same code", async () => {
    const f = await fixture();
    const code = f.identity.issuePairingCode();
    const body = { code: code.code, label: "my phone" };

    const first = await f.request("/api/v1/pairing/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(first.status).toBe(201);
    const issued = (await first.json()) as { token: string; session: { scope: string } };
    expect(issued.session.scope).toBe("device");
    expect((await f.request("/api/v1/missions", { token: issued.token })).status).toBe(200);

    const second = await f.request("/api/v1/pairing/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(second.status).toBe(401);
  });

  it("refuses an expired pairing code", async () => {
    const f = await fixture();
    const code = f.identity.issuePairingCode();
    f.clock.advance(11 * 60_000);
    const response = await f.request("/api/v1/pairing/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: code.code, label: "late" }),
    });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("pairing_expired");
  });

  it("clamps a non-loopback pairing to the device scope", async () => {
    const f = await fixture();
    const code = f.identity.issuePairingCode();
    const issued = f.identity.pair({ code: code.code, label: "remote", loopback: false, requestedScope: "device" });
    expect(issued.session.scope).toBe("device");
  });

  it("refuses owner to a non-loopback pairing", async () => {
    const f = await fixture();
    const code = f.identity.issuePairingCode();
    expect(() => f.identity.pair({ code: code.code, label: "remote", loopback: false, requestedScope: "owner" })).toThrow(
      /loopback/u,
    );
  });

  it("requires a content-type before reading a pairing body", async () => {
    const f = await fixture();
    const response = await f.request("/api/v1/pairing/claim", { method: "POST", body: "code=x" });
    expect(response.status).toBe(415);
  });
});

describe("body limits and content type", () => {
  let f: HttpFixture;

  beforeEach(async () => {
    f = await fixture();
  });

  it("refuses a body over the limit before buffering it", async () => {
    const session = f.session("owner");
    const response = await f.request("/api/v1/missions", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commandId: "c1", title: "t", prompt: "x".repeat(70_000), agent: "hermes", environment: env() }),
    });
    expect(response.status).toBe(413);
    const body = (await response.json()) as { error: { code: string; details: { maxBytes: number } } };
    expect(body.error.code).toBe("payload_too_large");
    expect(body.error.details.maxBytes).toBe(64 * 1024);
    expect(f.missions.state.commands).toHaveLength(0);
  });

  it("refuses a form-encoded body", async () => {
    const session = f.session("owner");
    const response = await f.request("/api/v1/missions", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "commandId=c1",
    });
    expect(response.status).toBe(415);
  });

  it("refuses invalid JSON and an unknown field", async () => {
    const session = f.session("owner");
    const invalid = await f.request("/api/v1/missions", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(invalid.status).toBe(400);

    const unknown = await f.request("/api/v1/missions", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commandId: "c1", title: "t", prompt: "p", agent: "hermes", environment: env(), extra: 1 }),
    });
    expect(unknown.status).toBe(400);
    const body = (await unknown.json()) as { error: { details: { fields: string[] } } };
    expect(body.error.details.fields).toEqual(["extra"]);
  });
});

describe("missions delegate to the authority", () => {
  let f: HttpFixture;

  beforeEach(async () => {
    f = await fixture();
  });

  it("creates a mission through execute and answers 201 once", async () => {
    const session = f.session("owner");
    const payload = { commandId: "create-1", title: "t", prompt: "p", agent: "hermes", environment: env() };

    const first = await f.request("/api/v1/missions", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(201);

    const replay = await f.request("/api/v1/missions", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(replay.status).toBe(200);
    expect(f.missions.attempts).toHaveLength(2);
    expect(f.missions.state.commands).toHaveLength(1);
    const body = (await replay.json()) as { replayed: boolean };
    expect(body.replayed).toBe(true);
  });

  it("takes the mission id from the path, not from the body", async () => {
    const session = f.session("owner");
    const response = await f.request("/api/v1/missions/from-path/interrupt", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commandId: "c1", expectedRevision: 1, missionId: "from-body" }),
    });
    expect(response.status).toBe(400);
    expect(f.missions.state.commands).toHaveLength(0);
  });

  it("maps a revision conflict to 409 with the current revision", async () => {
    const session = f.session("owner");
    f.missions.failWith = new CommandError("revision_conflict", "mission moved on", 7);
    const response = await f.request("/api/v1/missions/m1/interrupt", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commandId: "c1", expectedRevision: 3 }),
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { code: string; details: { currentRevision: number } } };
    expect(body.error.code).toBe("revision_conflict");
    expect(body.error.details.currentRevision).toBe(7);
  });

  it("maps an unknown mission to 404 and hides an internal failure", async () => {
    const session = f.session("owner");
    f.missions.failWith = new CommandError("not_found", "no mission m1");
    expect(
      (
        await f.request("/api/v1/missions/m1/steer", {
          method: "POST",
          token: session.token,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ commandId: "c1", expectedRevision: 1, input: "x" }),
        })
      ).status,
    ).toBe(404);

    f.missions.failWith = new Error("a path leaked: /home/me/.ssh/id_ed25519");
    const internal = await f.request("/api/v1/missions/m1/steer", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commandId: "c1", expectedRevision: 1, input: "x" }),
    });
    expect(internal.status).toBe(500);
    const text = await internal.text();
    expect(text).not.toContain("id_ed25519");
    expect(JSON.parse(text).error.code).toBe("internal_error");
  });

  it("resolves an approval with the path's approval id", async () => {
    Object.assign(f.missions, { canRespond: () => true });
    const session = f.session("owner");
    const response = await f.request("/api/v1/missions/m1/approvals/a1/resolve", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commandId: "c1", expectedRevision: 1, decision: "allow" }),
    });
    expect(response.status).toBe(200);
    const command = f.missions.state.commands[0] as { approvalId: string; decision: string };
    expect(command.approvalId).toBe("a1");
    expect(command.decision).toBe("allow");
  });

  it("refuses an agent the protocol does not name", async () => {
    const session = f.session("owner");
    const response = await f.request("/api/v1/missions", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commandId: "c1", title: "t", prompt: "p", agent: "notAnAgent", environment: env() }),
    });
    expect(response.status).toBe(400);
  });

  it("lists agents and reports a missing catalog as unreported", async () => {
    const session = f.session("owner");
    const hermes = await f.request("/api/v1/agents/hermes/models", { token: session.token });
    const hermesBody = (await hermes.json()) as { reported: boolean; models: unknown[] };
    expect(hermesBody.reported).toBe(true);
    expect(hermesBody.models).toHaveLength(1);

    const custom = await f.request("/api/v1/agents/custom/models", { token: session.token });
    const customBody = (await custom.json()) as { reported: boolean };
    expect(customBody.reported).toBe(false);

    const missing = await f.request("/api/v1/agents/codex", { token: session.token });
    expect(missing.status).toBe(404);
  });

  it("answers a mission tree and history from the store", async () => {
    const session = f.session("owner");
    expect((await f.request("/api/v1/missions/m1/tree", { token: session.token })).status).toBe(404);

    f.missions.state.missions.set("m1", mission("m1"));
    f.missions.state.events.set("m1", [
      { seq: 1, eventId: "e1", missionId: "m1", at: "2026-01-01T00:00:00.000Z", source: "authority", type: "mission.accepted", payload: {} },
    ]);
    const history = await f.request("/api/v1/missions/m1/history", { token: session.token });
    expect(history.status).toBe(200);
    const body = (await history.json()) as { events: unknown[]; nextSeq: number };
    expect(body.events).toHaveLength(1);
    expect(body.nextSeq).toBe(1);
  });
});

describe("security headers and CORS", () => {
  it("sets no-store and the hardening headers on a success and an error", async () => {
    const f = await fixture();
    for (const path of ["/api/v1/health", "/api/v1/nope"]) {
      const response = await f.request(path);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("refuses a cross-origin request when CORS is off", async () => {
    const f = await fixture();
    const response = await f.request("/api/v1/health", { headers: { origin: "https://evil.example" } });
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("forbidden_origin");
  });

  it("accepts the same Host with an Origin header, as a module script sends", async () => {
    const f = await fixture();
    const response = await f.request("/api/v1/health", { headers: { origin: f.base } });
    expect(response.status).toBe(200);
  });

  it("answers a preflight and grants only a listed origin when CORS is on", async () => {
    const f = await createHttpFixture({ cors: { enabled: true, allowedOrigins: ["http://localhost:5173"] } });
    try {
      const preflight = await fetch(`${f.base}/api/v1/agents`, {
        method: "OPTIONS",
        headers: { origin: "http://localhost:5173", "access-control-request-method": "GET" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-methods")).toContain("GET");

      const allowed = await f.request("/api/v1/health", { headers: { origin: "http://localhost:5173" } });
      expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");

      const refused = await f.request("/api/v1/health", { headers: { origin: "https://evil.example" } });
      expect(refused.status).toBe(403);
    } finally {
      await f.close();
    }
  });
});

describe("starting an agent terminal", () => {
  it("starts the native TUI on a named computer and returns a separate terminal id", async () => {
    const f = await fixture();
    const session = f.session("owner");
    const response = await f.request("/api/v1/terminals", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ environmentId: "env-1", tool: "hermes", missionId: "m1", runId: "r1", cols: 120, rows: 30 }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { terminal: { id: string; kind: string; missionId: string } };
    expect(body.terminal.kind).toBe("nativeTui");
    expect(body.terminal.missionId).toBe("m1");
    expect(body.terminal.id).not.toBe("r1");
  });

  it("binds only owner terminals to the registered mission directory", async () => {
    const f = await fixture();
    const base = mission("m1");
    f.missions.state.missions.set("m1", { ...base, agent: "codex", environment: { ...base.environment, kind: "local" }, workspaceId: "ws" });
    const start = vi.spyOn(f.terminals, "start");
    const openTerminal = (scope: "device" | "owner", extra = {}) => f.request("/api/v1/terminals", {
      method: "POST", token: f.session(scope).token, headers: { "content-type": "application/json" },
      body: JSON.stringify({ environmentId: "local", tool: "codex", missionId: "m1", ...extra }),
    });
    expect((await openTerminal("device")).status).toBe(403);
    expect((await openTerminal("owner", { environmentId: "other" })).status).toBe(400);
    expect((await openTerminal("owner", { cwd: "/other" })).status).toBe(400);
    expect(start).not.toHaveBeenCalled();
    expect((await openTerminal("owner")).status).toBe(201);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/fixture/workspace", missionId: "m1" }));
  });

  it("refuses an unknown tool before a terminal exists", async () => {
    const f = await fixture();
    const session = f.session("owner");
    const response = await f.request("/api/v1/terminals", {
      method: "POST",
      token: session.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ environmentId: "env-1", tool: "not-an-agent" }),
    });
    expect(response.status).toBe(400);
  });
});

function env(): Record<string, unknown> {
  return { id: "local", label: "box", kind: "local", authMode: "subscription" };
}

function mission(id: string) {
  return {
    protocolVersion: 1 as const,
    id,
    rootMissionId: id,
    depth: 0,
    title: "t",
    prompt: "p",
    agent: "hermes" as const,
    environment: { id: "local", label: "box", kind: "local" as const, authMode: "subscription" as const },
    status: "running" as const,
    revision: 2,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    acceptedAt: "2026-01-01T00:00:00.000Z",
    runIds: [],
    childIds: [],
    artifactIds: [],
    approvalIds: [],
    wakeGeneration: 0,
  };
}

describe("mission output resume", () => {
  const output = (seq: number, text = String(seq)) => ({
    seq, eventId: "event-" + seq, missionId: "m1", at: "2026-01-01T00:00:00.000Z",
    source: "adapter" as const, type: "run.output", payload: { stream: "assistant", text },
  });

  it("bounds replay by count and UTF-8 bytes and rejects a mismatched checkpoint", async () => {
    const f = await fixture();
    const { token } = f.session("owner");
    f.missions.state.missions.set("m1", mission("m1"));
    const entries = Array.from({ length: 129 }, (_, i) => output(i + 1));
    f.missions.state.events.set("m1", entries);
    const read = async (anchor = "event-1") => (await f.request("/api/v1/missions/m1/history?resume=1&since=1&anchor=" + anchor, { token })).json();
    expect(await read()).toMatchObject({ mode: "delta", nextSeq: 129 });
    expect(await read("other")).toMatchObject({ mode: "snapshot" });
    entries.push(output(130));
    expect(await read()).toMatchObject({ mode: "snapshot", nextSeq: 130 });
    f.missions.state.events.set("m1", [output(1), output(3, "文".repeat(350000))]);
    expect(await read()).toMatchObject({ mode: "snapshot", nextSeq: 3 });
    f.missions.state.events.set("m1", Array.from({ length: 501 }, (_, i) => output(i + 1)));
    expect(await read()).toMatchObject({ mode: "snapshot", nextSeq: 500, hasMore: true });
  });

  it("resumes the selected mission after losing the event connection", async () => {
    const f = await fixture();
    const { token } = f.session("owner");
    f.missions.state.missions.set("m1", mission("m1"));
    const entries = [output(1, "一")];
    f.missions.state.events.set("m1", entries);
    const path = "/api/v1/missions/m1/history?resume=1";
    const before = await (await f.request(path, { token })).json() as MissionResumePage;
    f.composed.publish({ kind: "mission.updated", missionId: "m1" });
    const initial = await f.readEvents("/api/v1/events?mission=m1&lastEventId=0", token, { until: body => body.includes("event: mission.history") });
    expect(initial).toContain("id: 1");
    expect(initial).toContain('"text":"一"');
    entries.push(output(3, "二"), output(7, "三"));
    for (const missionId of ["m2", "m1", "m1"]) f.composed.publish({ kind: "mission.updated", missionId });
    if (process.env.EAC_TEST_OFFLINE_30S === "1") await new Promise(resolve => setTimeout(resolve, 30_000));
    const resumed = await f.readEvents("/api/v1/events?mission=m1&since=1&anchor=event-1&lastEventId=1", token, { until: body => body.includes("event: mission.history") });
    expect(resumed).not.toContain("id: 1");
    expect(resumed).toContain("id: 4");
    const after = await (await f.request(path + "&since=1&anchor=event-1", { token })).json() as MissionResumePage;
    expect(after.mode).toBe("delta");
    expect(resumed).toContain(JSON.stringify(after));
    expect(resumed).not.toContain('"text":"一"');
    expect([...before.events, ...after.events].map(entry => entry.payload.text).join("")).toBe("一二三");
    expect(await (await f.request(path + "&since=7&anchor=event-7", { token })).json()).toMatchObject({ mode: "delta", events: [] });
  }, 40_000);
});

it("coalesces a burst into one live frame without broadcasting the other mission's text", async () => {
  const f = await fixture();
  const { token } = f.session("owner");
  const entry = (missionId: string, seq: number, text: string) => ({
    missionId, seq, eventId: "event-" + seq, at: "2026-01-01T00:00:00.000Z",
    source: "adapter" as const, type: "run.output", payload: { stream: "assistant", text },
  });
  f.missions.state.missions.set("m1", mission("m1"));
  f.missions.state.missions.set("m2", mission("m2"));
  f.missions.state.events.set("m2", [entry("m2", 2, "unrelated")]);
  const entries = [entry("m1", 1, "first")];
  f.missions.state.events.set("m1", entries);
  let sent = false;
  const text = await f.readEvents("/api/v1/events?mission=m1", token, {
    until(body) {
      if (!sent && body.includes('"text":"first"')) {
        sent = true;
        f.composed.publish({ kind: "mission.updated", missionId: "m2" });
        for (const seq of [3, 4, 5]) {
          entries.push(entry("m1", seq, "part" + seq));
          f.composed.publish({ kind: "mission.updated", missionId: "m1" });
        }
      }
      return body.includes('"text":"part5"');
    },
  });
  expect(text.match(/event: mission.history/g)).toHaveLength(2);
  expect(text).not.toContain("unrelated");
  expect(text).toContain('"mode":"delta"');
  expect(text).toContain('"text":"part5"');
});

it("accepts registered target identifiers only from owners and never accepts a raw working path", async () => {
  const f = await fixture();
  const create = (token: string, extra: Record<string, string>) => f.request("/api/v1/missions", {
    method: "POST", token, headers: { "content-type": "application/json" },
    body: JSON.stringify({ commandId: "select", title: "demo", prompt: "go", agent: "pi", environment: env(), ...extra }),
  });
  const target = { workspaceId: "w", agentInstanceId: "pi-b" };
  const owner = f.session("owner");
  expect((await create(f.session("device").token, target)).status).toBe(403);
  expect((await create(owner.token, { cwd: "/tmp" })).status).toBe(400);
  expect((await create(owner.token, target)).status).toBe(201);
  expect(f.missions.attempts).toMatchObject([target]);
});

it("requires explicit owner confirmation to continue or restart", async () => {
  const f = await fixture();
  const submit = (scope:"owner"|"device", extra:object) => f.request("/api/v1/missions/m1/resume", {
    method:"POST",token:f.session(scope).token,headers:{"content-type":"application/json"},
    body:JSON.stringify({commandId:"resume",expectedRevision:2,...extra}),
  });
  expect((await submit("device",{confirmed:true})).status).toBe(403);
  expect((await submit("owner",{restart:true})).status).toBe(400);
  expect(f.missions.attempts).toHaveLength(0);
  expect((await submit("owner",{confirmed:true,message:"check"})).status).toBe(200);
  expect(f.missions.attempts[0]).toMatchObject({message:"check",restart:false});
});
