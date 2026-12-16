import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommandResult } from "../../packages/contracts/commands.ts";
import type { PendingMissionApproval } from "../../packages/contracts/mission.ts";
import type { AgentSession, ApprovalDecision } from "../agents/contracts.ts";
import type { Caller } from "../http/context.ts";
import { FakeAgentCatalog, FakeEnvironments, FakeTerminalStreams, FakeTerminals } from "../http/testing/fakes.ts";
import { IdentityService } from "../identity/service.ts";
import type { PermissionScope } from "../identity/scopes.ts";
import { CoreAgentBridge } from "../missions/bridge.ts";
import { FakeCoreAdapter } from "../missions/fake-core-adapter.ts";
import { createMission } from "../missions/fixture.ts";
import { MissionRuntime } from "../missions/runtime.ts";
import { workspaceOwnerMissionAccess } from "./missions.ts";
import { startServer } from "./start.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(explicitMainPolicy = false) {
  const directory = mkdtempSync(join(tmpdir(), "eac-core-mission-owner-"));
  let timestamp = Date.parse("2026-12-11T00:00:00.000Z");
  let nextCommand = 0;
  const now = () => new Date(timestamp).toISOString();
  const core = new FakeCoreAdapter("hermes").next({ holdOpen: true });
  const bridge = new CoreAgentBridge({ adapter: core, kind: "hermes" });
  const runtime = new MissionRuntime({ databasePath: join(directory, "missions.db"), adapters: () => bridge, now });
  const identity = new IdentityService({ clock: { now: () => timestamp } });
  const policy = workspaceOwnerMissionAccess(runtime, identity, () => timestamp);
  const started = await startServer({
    pairingScope:"owner",
    runtime,
    identity,
    ...(explicitMainPolicy ? policy : {}),
    agents: new FakeAgentCatalog(),
    environments: new FakeEnvironments(),
    terminals: new FakeTerminals(),
    terminalStreams: new FakeTerminalStreams(),
    now,
    listen: { host: "127.0.0.1", port: 0 },
    printPairingCode: () => {},
  });
  cleanups.push(async () => {
    await started.shutdown();
    await bridge.dispose();
    runtime.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const owner = identity.pair({ code: started.pairing.code, label: "fixture desktop", loopback: true, requestedScope: "owner" });
  const pair = (scope: PermissionScope) => identity.pair({
    code: identity.issuePairingCode().code, label: "fixture device", loopback: true, requestedScope: scope,
  });
  const request = (path: string, token = owner.token, body?: unknown) => fetch(`${started.url}/api/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const deliveries: { runId: string; requestId: string; decision: ApprovalDecision }[] = [];
  const create = async (token = owner.token, parentMissionId?: string) => {
    const response = await request("/missions", token, {
      commandId: `http-create-${++nextCommand}`, title: "Isolated mission", prompt: "Synthetic fixture work", agent: "hermes",
      environment: { id: "local", label: "Fixture", kind: "local", authMode: "subscription" },
      ...(parentMissionId === undefined ? {} : { parentMissionId }),
    });
    expect(response.status).toBe(201);
    const { missionId } = await response.json() as CommandResult;
    const runId = runtime.store.requireMission(missionId).activeRunId!;
    const native = core.lastSession();
    const session: AgentSession = native;
    session.respondApproval = async (requestId, decision) => {
      deliveries.push({ runId, requestId, decision });
      return decision.behavior === "allow" ? "allowed-once" : decision.behavior === "deny" ? "rejected" : "answered";
    };
    await vi.waitFor(() => expect(runtime.store.requireRun(runId).nativeStartedAt).toBeDefined());
    const approval = async (requestId: string, question = false) => {
      native.emit(question
        ? { type: "question.requested", requestId, title: "Choose branch", questions: [{ question: "Branch?", options: [{ label: "main" }, { label: "staging" }] }] }
        : { type: "approval.requested", requestId, title: "Write fixture file", detail: "Synthetic request" });
      const approvalId = `${runId}:${requestId}`;
      await vi.waitFor(() => expect(runtime.records.getApproval(approvalId)).toBeDefined());
      if (question) await vi.waitFor(() => expect(runtime.store.requireMission(missionId).status).toBe("waiting_input"));
      return approvalId;
    };
    const resolve = (approvalId: string, token = owner.token, extras: Record<string, unknown> = {}) => request(
      `/missions/${missionId}/approvals/${encodeURIComponent(approvalId)}/resolve`, token,
      { commandId: `resolve-${++nextCommand}`, expectedRevision: runtime.store.requireMission(missionId).revision, decision: "allow", ...extras },
    );
    const input = (token = owner.token, extras: Record<string, unknown> = {}) => request(`/missions/${missionId}/input`, token, {
      commandId: `input-${++nextCommand}`, expectedRevision: runtime.store.requireMission(missionId).revision, runId, input: "main", ...extras,
    });
    return { missionId, runId, native, approval, resolve, input };
  };
  const pending = async (token = owner.token) => {
    const response = await request("/missions/pending-approvals", token);
    expect(response.status).toBe(200);
    return await response.json() as { approvals: PendingMissionApproval[]; totalCount: number };
  };
  return {
    runtime, started, identity, owner, pair, core, policy, request, create, pending, deliveries,
    advance: (milliseconds: number) => { timestamp += milliseconds; },
  };
}

describe("production workspace mission authorization", () => {
  it.each([false, true])("delivers owner approvals and question input through startServer (explicit main policy: %s)", async (explicit) => {
    const state = await fixture(explicit);
    const mission = await state.create();
    const approvalId = await mission.approval("owner-approval");
    expect(await state.pending()).toMatchObject({ totalCount: 1, approvals: [{ missionId: mission.missionId, approvalId, requestId: "owner-approval" }] });
    const response = await mission.resolve(approvalId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ nativeDelivery: { status: "delivered" } });
    expect(state.deliveries).toEqual([{ runId: mission.runId, requestId: "owner-approval", decision: { behavior: "allow" } }]);
    expect(state.runtime.records.requireApproval(approvalId).decidedBy).toBe(state.owner.session.id);
    expect((await state.pending()).approvals).toEqual([]);

    const questionId = await mission.approval("owner-question", true);
    expect((await state.pending()).approvals).toEqual([expect.objectContaining({ approvalId: questionId, kind: "question" })]);
    const input = await mission.input(state.owner.token, { requestId: "owner-question" });
    expect(input.status).toBe(200);
    expect(await input.json()).toMatchObject({ nativeDelivery: { status: "delivered" }, requestId: "owner-question" });
    expect(state.deliveries.at(-1)).toEqual({ runId: mission.runId, requestId: "owner-question", decision: { behavior: "answer", message: "main" } });
    expect(state.runtime.records.requireApproval(questionId).status).toBe("answered");
    expect(await state.pending()).toEqual({ approvals: [], totalCount: 0 });
  });

  it("permits owner access to existing local roots and children without inventing mission ownership", async () => {
    const state = await fixture();
    const rootId = await createMission({ runtime: state.runtime });
    const child = await state.create(state.owner.token, rootId);
    const approvalId = await child.approval("child-request");
    expect((await state.pending()).approvals).toEqual([expect.objectContaining({ missionId: child.missionId, approvalId })]);
    expect(state.policy.canReadMission({ sessionId: state.owner.session.id, scope: "owner" }, state.runtime.store.requireMission(rootId))).toBe(true);
    expect((await child.resolve(approvalId)).status).toBe(200);
  });

  it.each(["device", "readonly"] as const)("filters pending reads and refuses responses for ungranted %s", async (scope) => {
    const state = await fixture();
    const caller = state.pair(scope);
    expect((await state.request("/missions",caller.token,{
      commandId:"denied-create",title:"Device",prompt:"No write",agent:"hermes",
      environment:{id:"local",label:"Fixture",kind:"local",authMode:"subscription"},
    })).status).toBe(403);
    const mission = await state.create();
    const approvalId = await mission.approval("private-approval");
    expect(await (await state.request("/missions/pending-approvals", caller.token)).json()).toMatchObject({approvals:[],totalCount:0});
    expect((await mission.resolve(approvalId, caller.token)).status).toBe(403);
    await mission.approval("private-question", true);
    expect((await mission.input(caller.token)).status).toBe(403);
    expect(state.deliveries).toEqual([]);
    expect(state.runtime.records.requireApproval(approvalId).status).toBe("pending");
    expect(state.policy.canReadMission({ sessionId: caller.session.id, scope: "owner" }, state.runtime.store.requireMission(mission.missionId))).toBe(false);
  });

  it("rejects foreign sessions, foreign runtime missions and unknown caller identity", async () => {
    const state = await fixture();
    const other = await fixture();
    const local = await state.create();
    const approvalId = await local.approval("workspace-one");
    const foreign = await other.create();
    await foreign.approval("workspace-two");
    expect((await state.pending()).approvals).toEqual([expect.objectContaining({ missionId: local.missionId })]);
    expect((await state.request("/missions/pending-approvals", other.owner.token)).status).toBe(401);
    expect((await local.resolve(approvalId, other.owner.token)).status).toBe(401);
    const caller: Caller = { sessionId: state.owner.session.id, scope: "owner" };
    expect(state.policy.canReadMission(caller, other.runtime.store.requireMission(foreign.missionId))).toBe(false);
    expect(state.policy.canReadMission({ sessionId: other.owner.session.id, scope: "owner" }, state.runtime.store.requireMission(local.missionId))).toBe(false);
    expect(state.policy.canRespond?.({ sessionId: "external-runtime-or-peer", scope: "owner" }, local.missionId)).toBe(false);
    expect(state.deliveries).toEqual([]);
  });

  it("leaves missing, settled and absent native requests to the mission authority", async () => {
    const state = await fixture();
    const missing = await state.request("/missions/missing/approvals/missing/resolve", state.owner.token, {
      commandId: "missing-mission", expectedRevision: 1, decision: "allow",
    });
    expect(missing.status).toBe(403);
    expect(await missing.json()).toMatchObject({ error: { code: "forbidden" } });
    const missingInput = await state.request("/missions/missing/input", state.owner.token, {
      commandId: "missing-input-mission", expectedRevision: 1, input: "main",
    });
    expect(missingInput.status).toBe(403);
    const mission = await state.create();
    expect(await state.pending()).toEqual({ approvals: [], totalCount: 0 });
    expect((await mission.resolve("missing-approval")).status).toBe(404);
    const noInput = await mission.input();
    expect(noInput.status).toBe(409);
    expect(await noInput.json()).toMatchObject({ error: { code: "illegal_transition" } });
    const approvalId = await mission.approval("settled-request");
    mission.native.settle({ complete: true });
    await vi.waitFor(() => expect(state.runtime.store.requireMission(mission.missionId).status).toBe("succeeded"));
    expect(await state.pending()).toEqual({ approvals: [], totalCount: 0 });
    const settled = await mission.resolve(approvalId);
    expect(settled.status).toBe(409);
    expect(await settled.json()).toMatchObject({ error: { code: "already_settled" } });
    expect(state.deliveries).toEqual([]);
  });

  it("keeps expired and resolved approval records out of the owner pending response", async () => {
    const state = await fixture();
    const expired = await state.create();
    const expiredId = await expired.approval("expired-request");
    state.runtime.contextValue.db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", expiredId);
    const answered = await state.create();
    const answeredId = await answered.approval("answered-request");
    expect((await answered.resolve(answeredId)).status).toBe(200);
    expect(await state.pending()).toEqual({ approvals: [], totalCount: 0 });
    const expiredResponse = await expired.resolve(expiredId);
    expect(expiredResponse.status).toBe(409);
    expect(await expiredResponse.json()).toMatchObject({ error: { code: "already_settled" } });
    expect(state.deliveries).toHaveLength(1);
  });

  it("rejects self-reported person and workspace instead of using them as authorization", async () => {
    const state = await fixture();
    const mission = await state.create();
    const approvalId = await mission.approval("no-body-authority");
    for (const forged of [{ by: "someone-else" }, { workspaceId: "another-workspace" }, { personId: "another-person" }]) {
      expect((await mission.resolve(approvalId, state.owner.token, forged)).status).toBe(400);
      expect((await mission.input(state.owner.token, forged)).status).toBe(400);
    }
    expect(state.deliveries).toEqual([]);
    expect((await state.pending()).totalCount).toBe(1);
  });

  it.each(["revoked", "expired"] as const)("refuses %s owner sessions in both transport and policy", async (condition) => {
    const state = await fixture();
    const mission = await state.create();
    const approvalId = await mission.approval("inactive-owner");
    if (condition === "revoked") state.identity.revokeSession(state.owner.session.id);
    else state.advance(31 * 24 * 60 * 60_000);
    expect((await state.request("/missions/pending-approvals")).status).toBe(401);
    expect((await mission.resolve(approvalId)).status).toBe(401);
    expect(state.policy.canReadMission({ sessionId: state.owner.session.id, scope: "owner" }, state.runtime.store.requireMission(mission.missionId))).toBe(false);
    expect(state.deliveries).toEqual([]);
  });
});
