import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentSession, ApprovalDecision, ApprovalOutcome } from "../agents/contracts.ts";
import type { ResolveApprovalCommand } from "../../packages/contracts/commands.ts";
import { CoreAgentBridge } from "./bridge.ts";
import { FakeCoreAdapter } from "./fake-core-adapter.ts";
import { createMission } from "./fixture.ts";
import { MissionRuntime, type MissionChange } from "./runtime.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "eac-response-fixture-"));
  const core = new FakeCoreAdapter("hermes").next({ holdOpen: true });
  const bridge = new CoreAgentBridge({ adapter: core, kind: "hermes" });
  const runtime = new MissionRuntime({ databasePath: join(directory, "missions.db"), adapters: () => bridge });
  cleanups.push(async () => {
    await bridge.dispose();
    runtime.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const missionId = await createMission({ runtime });
  const runId = runtime.store.requireMission(missionId).activeRunId!;
  const native = core.lastSession();
  const session: AgentSession = native;
  const responses: { requestId: string; decision: ApprovalDecision }[] = [];
  session.respondApproval = async (requestId, decision): Promise<ApprovalOutcome> => {
    responses.push({ requestId, decision });
    return decision.behavior === "allow" ? "allowed-once" : decision.behavior === "deny" ? "rejected" : "answered";
  };
  await vi.waitFor(() => expect(runtime.store.requireRun(runId).nativeStartedAt).toBeDefined());
  const request = async (requestId = "original-request", question = false, canDecline = false) => {
    native.emit(question
      ? { type: "question.requested", requestId, title: "Choose a branch", questions: [{ question: "Branch?", ...(canDecline ? { canDecline } : {}), options: [{ label: "main", description: "Default" }, { label: "staging" }] }] }
      : { type: "approval.requested", requestId, title: "Write a file", detail: "Fixture change" });
    const approvalId = `${runId}:${requestId}`;
    await vi.waitFor(() => expect(runtime.records.getApproval(approvalId)).toBeDefined());
    if (question) await vi.waitFor(() => expect(runtime.store.requireMission(missionId).status).toBe("waiting_input"));
    return approvalId;
  };
  const command = (approvalId: string, overrides: Partial<ResolveApprovalCommand> = {}): ResolveApprovalCommand => ({
    type: "approval.resolve", commandId: "resolve-fixture", missionId, approvalId,
    expectedRevision: runtime.store.requireMission(missionId).revision,
    decision: "allow", ...overrides,
  });
  return { runtime, core, bridge, missionId, runId, native, session, responses, request, command };
}

describe("native mission response delivery", () => {
  it.each(["allow", "deny"] as const)("delivers %s to the original native request and settles only afterwards", async (decision) => {
    const fixtureState = await fixture();
    const { runtime, responses } = fixtureState;
    const approvalId = await fixtureState.request();
    expect(responses).toHaveLength(0);
    expect(runtime.records.requireApproval(approvalId).status).toBe("pending");
    const result = await runtime.execute(fixtureState.command(approvalId, { decision }));
    expect(responses).toEqual([{ requestId: "original-request", decision: { behavior: decision } }]);
    expect(result).toMatchObject({ durableAccepted: true, requestId: "original-request", approvalId, runId: fixtureState.runId, nativeDelivery: { status: "delivered" } });
    expect(runtime.records.requireApproval(approvalId).status).toBe(decision === "allow" ? "allowed" : "denied");
  });

  it("only declines questions which explicitly support declining", async () => {
    const f = await fixture();
    const id = await f.request("form", true, true);
    await expect(f.runtime.execute(f.command(id))).rejects.toMatchObject({ code: "invalid_request" });
    const result = await f.runtime.execute(f.command(id, { decision: "deny" }));
    expect(result.nativeDelivery?.status).toBe("delivered");
    expect(f.responses).toEqual([{ requestId: "form", decision: { behavior: "deny" } }]);
    expect(f.runtime.records.requireApproval(id).status).toBe("denied");
    expect(f.runtime.store.requireMission(f.missionId).status).toBe("running");
  });

  it("preserves structured options and submits input to the native question", async () => {
    const fixtureState = await fixture();
    const approvalId = await fixtureState.request("question-1", true);
    const pending = fixtureState.runtime.records.pendingApprovals(new Date().toISOString());
    expect(pending).toEqual([expect.objectContaining({ approvalId, requestId: "question-1", kind: "question", questions: [{ question: "Branch?", options: [{ label: "main", description: "Default" }, { label: "staging" }] }] })]);
    expect(fixtureState.responses).toHaveLength(0);
    const result = await fixtureState.runtime.execute({
      type: "run.submit_input", commandId: "input-1", missionId: fixtureState.missionId, runId: fixtureState.runId,
      requestId: "question-1", expectedRevision: fixtureState.runtime.store.requireMission(fixtureState.missionId).revision, input: "main",
    });
    expect(result.nativeDelivery?.status).toBe("delivered");
    expect(fixtureState.responses).toEqual([{ requestId: "question-1", decision: { behavior: "answer", message: "main" } }]);
    expect(fixtureState.runtime.records.requireApproval(approvalId).status).toBe("answered");
    expect(fixtureState.runtime.store.requireMission(fixtureState.missionId).status).toBe("running");
  });

  it("resolves an answer through the approval command and maps native answered without expiry", async () => {
    const fixtureState = await fixture();
    const approvalId = await fixtureState.request("question-2", true);
    fixtureState.session.respondApproval = async (requestId, decision) => {
      fixtureState.responses.push({ requestId, decision });
      fixtureState.native.emit({ type: "approval.resolved", requestId, behavior: "answer" });
      return "answered";
    };
    await fixtureState.runtime.execute(fixtureState.command(approvalId, { decision: "answer", answer: "staging" }));
    await vi.waitFor(() => expect(fixtureState.runtime.records.requireApproval(approvalId).status).toBe("answered"));
    expect(fixtureState.runtime.store.requireMission(fixtureState.missionId).status).toBe("running");
  });

  it.each(["unavailable", "no-session"])("keeps approval pending when native delivery is %s", async (failure) => {
    const fixtureState = await fixture();
    const approvalId = await fixtureState.request();
    if (failure === "no-session") await fixtureState.bridge.dispose();
    else fixtureState.session.respondApproval = async () => "unavailable";
    const command = fixtureState.command(approvalId);
    const result = await fixtureState.runtime.execute(command);
    expect(result).toMatchObject({ durableAccepted: true, nativeDelivery: { status: "unavailable" }, error: { code: "native_unavailable" } });
    expect(fixtureState.runtime.records.requireApproval(approvalId).status).toBe("pending");
    expect(await fixtureState.runtime.execute(command)).toMatchObject({ replayed: true, nativeDelivery: { status: "unavailable" } });
  });

  it("rejects wrong request, run, revision and decision before native dispatch", async () => {
    const fixtureState = await fixture();
    const approvalId = await fixtureState.request();
    for (const overrides of [{ requestId: "wrong" }, { runId: "another-run" }, { decision: "answer" as const, answer: "x" }]) {
      await expect(fixtureState.runtime.execute(fixtureState.command(approvalId, overrides))).rejects.toMatchObject({ code: "invalid_request" });
    }
    await expect(fixtureState.runtime.execute(fixtureState.command(approvalId, { expectedRevision: 0 }))).rejects.toMatchObject({ code: "revision_conflict" });
    await expect(fixtureState.runtime.execute(fixtureState.command(approvalId, { expectedApprovalRevision: 10 }))).rejects.toMatchObject({ code: "revision_conflict" });
    expect(fixtureState.responses).toHaveLength(0);
  });

  it("never dispatches duplicate command ids or concurrent responses twice", async () => {
    const fixtureState = await fixture();
    const approvalId = await fixtureState.request();
    let release!: (value: ApprovalOutcome) => void;
    fixtureState.session.respondApproval = async (requestId, decision) => {
      fixtureState.responses.push({ requestId, decision });
      return new Promise((resolve) => { release = resolve; });
    };
    const command = fixtureState.command(approvalId);
    const first = fixtureState.runtime.execute(command);
    expect(fixtureState.responses).toHaveLength(1);
    expect(fixtureState.runtime.records.requireApproval(approvalId).status).toBe("pending");
    expect(await fixtureState.runtime.execute(command)).toMatchObject({ replayed: true, nativeDelivery: { status: "indeterminate" } });
    await expect(fixtureState.runtime.execute(fixtureState.command(approvalId, { commandId: "another-command" }))).rejects.toMatchObject({ code: "response_pending" });
    release("allowed-once");
    await first;
    expect(await fixtureState.runtime.execute(command)).toMatchObject({ replayed: true, nativeDelivery: { status: "delivered" } });
    await expect(fixtureState.runtime.execute({ ...command, decision: "deny" })).rejects.toMatchObject({ code: "command_conflict" });
    expect(fixtureState.responses).toHaveLength(1);
  });

  it("reports indeterminate after a delivered response cannot be committed and never redispatches", async () => {
    const fixtureState = await fixture();
    const approvalId = await fixtureState.request();
    const command = fixtureState.command(approvalId);
    vi.spyOn(fixtureState.runtime.records, "saveCommandResult").mockImplementation(() => { throw new Error("fixture database failure"); });
    expect(await fixtureState.runtime.execute(command)).toMatchObject({ nativeDelivery: { status: "indeterminate", nativeReceived: true }, error: { code: "result_unknown" } });
    expect(fixtureState.responses).toHaveLength(1);
    expect(fixtureState.runtime.records.requireApproval(approvalId).status).toBe("pending");
    expect(await fixtureState.runtime.execute(command)).toMatchObject({ replayed: true, nativeDelivery: { status: "indeterminate" } });
    expect(fixtureState.responses).toHaveLength(1);
  });

  it("retains unknown delivery after a native exception and blocks new command ids", async () => {
    const fixtureState = await fixture();
    const approvalId = await fixtureState.request();
    fixtureState.session.respondApproval = async () => { throw new Error("fixture transport disappeared"); };
    expect(await fixtureState.runtime.execute(fixtureState.command(approvalId))).toMatchObject({ nativeDelivery: { status: "indeterminate" }, error: { code: "result_unknown" } });
    await expect(fixtureState.runtime.execute(fixtureState.command(approvalId, { commandId: "retry" }))).rejects.toMatchObject({ code: "response_pending" });
    expect(fixtureState.runtime.records.requireApproval(approvalId).status).toBe("pending");
  });

  it("marks complex questions unsupported and rejects invalid simple answers", async () => {
    const fixtureState = await fixture();
    const approvalId = await fixtureState.request("simple", true);
    await expect(fixtureState.runtime.execute(fixtureState.command(approvalId, { decision: "answer", answer: "unlisted" }))).rejects.toMatchObject({ code: "invalid_request" });
    fixtureState.native.emit({ type: "question.requested", requestId: "complex", title: "Multiple", questions: [{ question: "Choose", multiple: true, options: [{ label: "one" }, { label: "two" }] }] });
    const complexId = `${fixtureState.runId}:complex`;
    await vi.waitFor(() => expect(fixtureState.runtime.records.approvalRequest(complexId)?.kind).toBe("unsupported"));
    await expect(fixtureState.runtime.execute(fixtureState.command(complexId, { decision: "answer", answer: "one" }))).rejects.toMatchObject({ code: "capability_missing" });
    expect(fixtureState.responses).toHaveLength(0);
  });

  it("publishes committed ingest and terminal identities and ignores duplicate ingest", async () => {
    const fixtureState = await fixture();
    const changes: MissionChange[] = [];
    const unsubscribe = fixtureState.runtime.subscribe((change) => {
      expect(fixtureState.runtime.store.requireMission(change.missionId).revision).toBe(change.revision);
      changes.push(change);
    });
    await fixtureState.request();
    expect(changes.some((change) => change.kind === "approval.updated" && change.runId === fixtureState.runId && change.eventId.length > 0)).toBe(true);
    fixtureState.native.emit({ type: "turn.completed", ok: true, stopReason: "end_turn" });
    await vi.waitFor(() => expect(fixtureState.runtime.store.requireMission(fixtureState.missionId).status).toBe("succeeded"));
    expect(changes.at(-1)).toMatchObject({ missionId: fixtureState.missionId, runId: fixtureState.runId, revision: fixtureState.runtime.store.requireMission(fixtureState.missionId).revision });
    const latest = fixtureState.runtime.log.events(fixtureState.missionId).at(-1)!;
    expect(changes.at(-1)?.eventId).toBe(latest.eventId);
    expect(fixtureState.runtime.records.pendingApprovals(new Date().toISOString())).toHaveLength(0);
    unsubscribe();
  });
});
