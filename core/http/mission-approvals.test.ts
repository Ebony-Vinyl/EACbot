import { EventEmitter } from "node:events";
import { IncomingMessage, type ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommandResult } from "../../packages/contracts/commands.ts";
import type { PendingMissionApproval } from "../../packages/contracts/mission.ts";
import { missionPort } from "../bootstrap/missions.ts";
import { composeServer } from "../bootstrap/server.ts";
import { IdentityService } from "../identity/service.ts";
import type { PermissionScope } from "../identity/scopes.ts";
import { createFixture, createMission } from "../missions/fixture.ts";
import { FakeAgentCatalog, FakeEnvironments, FakeTerminalStreams, FakeTerminals } from "./testing/fakes.ts";

class FixtureResponse extends EventEmitter {
  readonly chunks: string[] = [];
  readonly headers = new Map<string, string>();
  statusCode = 200;
  headersSent = false;

  setHeader(name: string, value: string): void {
    this.headers.set(name, value);
  }

  writeHead(status: number, headers: Record<string, string>): void {
    this.statusCode = status;
    this.headersSent = true;
    for (const [name, value] of Object.entries(headers)) this.headers.set(name, value);
  }

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }

  end(chunk?: string): void {
    if (chunk !== undefined) this.chunks.push(chunk);
    this.emit("close");
  }

  destroy(): void {
    this.emit("close");
  }

  body<T>(): T {
    return JSON.parse(this.chunks.join("")) as T;
  }
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(options: { defaultDeny?: boolean; replayLimit?: number } = {}) {
  const missions = createFixture();
  const identity = new IdentityService();
  const pair = (scope: PermissionScope) => {
    const code = identity.issuePairingCode(scope);
    return identity.pair({ code: code.code, label: "isolated fixture", loopback: true, requestedScope: scope });
  };
  const device = pair("device");
  const readonly = pair("readonly");
  const otherPerson = pair("device");
  const permitted = new Set<string>();
  const port = missionPort(missions.runtime, options.defaultDeny ? undefined : (caller, mission) => caller.sessionId === device.session.id && permitted.has(mission.id));
  const unsubscribe = vi.spyOn(missions.runtime, "subscribe");
  const server = composeServer({
    missions: port,
    identity,
    agents: new FakeAgentCatalog(),
    environments: new FakeEnvironments(),
    terminals: new FakeTerminals(),
    terminalStreams: new FakeTerminalStreams(),
    ...(options.replayLimit !== undefined ? { replayLimit: options.replayLimit } : {}),
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await server.shutdown();
    missions.close();
  };
  cleanups.push(close);
  const request = async (path: string, options: { token?: string; body?: unknown; lastEventId?: string; origin?: string } = {}) => {
    const socket = new Socket();
    Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
    const req = new IncomingMessage(socket);
    req.url = path;
    req.method = options.body !== undefined ? "POST" : "GET";
    req.headers = {
      host: "127.0.0.1",
      ...(options.token !== undefined ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options.lastEventId !== undefined ? { "last-event-id": options.lastEventId } : {}),
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
    };
    if (options.body !== undefined) req.push(JSON.stringify(options.body));
    req.push(null);
    const response = new FixtureResponse();
    await server.layer.handleRequest(req, response as unknown as ServerResponse);
    socket.destroy();
    return response;
  };
  const approval = async (title: string, settings: { permitted?: boolean; expired?: boolean } = {}) => {
    const missionId = await createMission(missions, { title });
    if (settings.permitted !== false) permitted.add(missionId);
    const runId = missions.runtime.store.requireMission(missionId).activeRunId!;
    const adapter = missions.adapters.adapter("hermes");
    const approvalId = `approval-${missionId}`;
    adapter.emitRaw(runId, 2, "run.approval_requested", {
      approvalId, requestId: `native-${missionId}`, action: title, detail: "Synthetic request",
      ...(settings.expired ? { expiresAt: "2000-01-01T00:00:00.000Z" } : {}),
    });
    return { missionId, runId, adapter, approvalId };
  };
  return { missions, server, port, identity, device, readonly, otherPerson, permitted, request, approval, unsubscribe, close };
}

describe("authoritative mission pending approvals", () => {
  it("lists only pending, unexpired, active requests authorized for this person and workspace", async () => {
    const state = await fixture();
    const visible = await state.approval("Visible");
    await state.approval("Different workspace", { permitted: false });
    await state.approval("Expired", { expired: true });
    const answered = await state.approval("Answered");
    state.missions.runtime.records.resolveApproval(answered.approvalId, "answered", new Date().toISOString());
    const terminal = await state.approval("Completed");
    terminal.adapter.emitRaw(terminal.runId, 3, "run.completed", { outcome: "succeeded" });
    const response = await state.request("/api/v1/missions/pending-approvals", { token: state.device.token });
    expect(response.statusCode).toBe(200);
    const body = response.body<{ approvals: PendingMissionApproval[]; totalCount: number }>();
    expect(body.totalCount).toBe(1);
    expect(body.approvals).toEqual([expect.objectContaining({
      missionId: visible.missionId, runId: visible.runId, approvalId: visible.approvalId,
      requestId: `native-${visible.missionId}`, revision: state.missions.runtime.store.requireMission(visible.missionId).revision,
      approvalRevision: 1, title: "Visible", summary: "Synthetic request", kind: "approval", createdAt: expect.any(String),
    })]);
    expect(state.missions.runtime.records.countPendingApprovals(visible.missionId)).toBe(1);
    expect(state.missions.runtime.records.countPendingApprovals(terminal.missionId)).toBe(0);
    expect((await state.request("/api/v1/missions/pending-approvals", { token: state.otherPerson.token })).body<{ approvals: unknown[] }>()).toMatchObject({ approvals: [] });
  });

  it("filters readonly and refuses anonymous, untrusted-origin and unconfigured access", async () => {
    const state = await fixture();
    await state.approval("Private");
    expect((await state.request("/api/v1/missions/pending-approvals")).statusCode).toBe(401);
    expect((await state.request("/api/v1/missions/pending-approvals", { token: state.readonly.token })).body()).toMatchObject({approvals:[],totalCount:0});
    expect((await state.request("/api/v1/missions/pending-approvals", { token: state.device.token, origin: "https://untrusted.example" })).statusCode).toBe(403);
    const denied = await fixture({ defaultDeny: true });
    await denied.approval("Private");
    expect((await denied.request("/api/v1/missions/pending-approvals", { token: denied.device.token })).statusCode).toBe(403);
  });

  it("rechecks mission permission before responding to a known request id", async () => {
    const state = await fixture();
    const approval = await state.approval("Private", { permitted: false });
    const dispatch = vi.fn(async () => ({ status: "delivered" as const }));
    Object.assign(approval.adapter, { respondApproval: dispatch });
    const response = await state.request(`/api/v1/missions/${approval.missionId}/approvals/${approval.approvalId}/resolve`, {
      token: state.device.token,
      body: { commandId: "unauthorized", expectedRevision: state.missions.runtime.store.requireMission(approval.missionId).revision, decision: "allow" },
    });
    expect(response.statusCode).toBe(403);
    expect(dispatch).not.toHaveBeenCalled();
    expect(state.missions.runtime.records.requireApproval(approval.approvalId).status).toBe("pending");
  });

  it("derives the answerer from HTTP identity and rejects caller supplied by", async () => {
    const state = await fixture();
    const approval = await state.approval("Write");
    Object.assign(approval.adapter, { respondApproval: async () => ({ status: "delivered" as const }) });
    const path = `/api/v1/missions/${approval.missionId}/approvals/${approval.approvalId}/resolve`;
    const body = { commandId: "resolve-http", expectedRevision: state.missions.runtime.store.requireMission(approval.missionId).revision, decision: "allow" };
    const rejected = await state.request(path, { token: state.device.token, body: { ...body, by: "forged-person" } });
    expect(rejected.statusCode).toBe(400);
    const delivered = await state.request(path, { token: state.device.token, body });
    expect(delivered.statusCode).toBe(200);
    expect(delivered.body<CommandResult>().nativeDelivery?.status).toBe("delivered");
    expect(state.missions.runtime.records.requireApproval(approval.approvalId).decidedBy).toBe(state.device.session.id);
    const replay = await state.request(path, { token: state.device.token, body });
    expect(replay.body<CommandResult>()).toMatchObject({ replayed: true, nativeDelivery: { status: "delivered" } });
  });

  it("returns 409 for durable acceptance without native delivery and preserves the pending request", async () => {
    const state = await fixture();
    const approval = await state.approval("Unavailable");
    const response = await state.request(`/api/v1/missions/${approval.missionId}/approvals/${approval.approvalId}/resolve`, {
      token: state.device.token,
      body: { commandId: "unavailable", expectedRevision: state.missions.runtime.store.requireMission(approval.missionId).revision, decision: "deny" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.body<CommandResult>()).toMatchObject({ durableAccepted: true, nativeDelivery: { status: "unavailable" }, error: { code: "native_unavailable", retryable: false } });
    expect(state.missions.runtime.records.requireApproval(approval.approvalId).status).toBe("pending");
  });

  it("streams asynchronous authority changes with source identity and resyncs after replay loss", async () => {
    const state = await fixture({ replayLimit: 2 });
    const initialCursor = state.server.events.cursor;
    const stream = await state.request("/api/v1/events", { token: state.device.token });
    const approval = await state.approval("Background");
    await Promise.resolve();
    approval.adapter.emitRaw(approval.runId, 3, "run.completed", { outcome: "succeeded" });
    const text = stream.chunks.join("");
    const terminalEvent = state.missions.runtime.log.events(approval.missionId).at(-1)!;
    expect(text).toContain('event: approval.updated');
    expect(text).toContain(`"eventId":"${terminalEvent.eventId}"`);
    expect(text).toContain(`"missionId":"${approval.missionId}"`);
    const resync = await state.request("/api/v1/events", { token: state.device.token, lastEventId: String(initialCursor) });
    expect(resync.chunks.join("")).toContain("event: stream.resync");
    const pending = await state.request("/api/v1/missions/pending-approvals", { token: state.device.token });
    expect(pending.body<{ approvals: unknown[] }>().approvals).toHaveLength(0);
    stream.destroy();
    resync.destroy();
  });

  it("unsubscribes the runtime before shutdown closes the hub", async () => {
    const state = await fixture();
    const approval = await state.approval("Shutdown");
    const before = state.server.events.cursor;
    await state.server.shutdown();
    expect(state.server.events.cursor).toBe(before + 1);
    approval.adapter.emitRaw(approval.runId, 3, "run.completed", { outcome: "succeeded" });
    expect(state.missions.runtime.store.requireMission(approval.missionId).status).toBe("succeeded");
    expect(state.server.events.cursor).toBe(before + 1);
    expect(state.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
