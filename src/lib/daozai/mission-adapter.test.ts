import { describe, expect, it, vi } from "vitest";
import { createMissionStore, missionDraft, setMissionDraft } from "../../../packages/client-runtime/mission-store";
import type { Mission, PendingMissionApproval } from "../../../packages/contracts/mission";
import type { DaozaiActionRequest } from "../../../shared/daozai";
import { handleMissionAction, missionCommandOutcome, projectMissionPending, projectMissionWork } from "./attention-adapter";

vi.mock("@/next/personal/actions", () => ({ missionActions: { interrupt: vi.fn(async () => ({ commandId: "stop", missionRevision: 4 })), submitInput: vi.fn(), resolve: vi.fn(), steer: vi.fn() } }));
const mission = { id: "mission-a", rootMissionId: "mission-a", title: "Task", status: "running", revision: 3, activeRunId: "run-a", updatedAt: "2026-12-11T00:00:00Z", acceptedAt: "2026-12-11T00:00:00Z" } as Mission;
const pending = { missionId: mission.id, runId: "run-a", approvalId: "approval-a", requestId: "request-a", revision: 3, approvalRevision: 0, kind: "question", title: "Question", summary: "secret=value", createdAt: mission.updatedAt } as PendingMissionApproval;

describe("mission adapter", () => {
  it("reads pending approvals from their authority and shares list/tree/history state", async () => {
    const request = vi.fn(async (path: string) => path === "/missions" ? { missions: [mission] } : path.endsWith("pending-approvals") ? { approvals: [pending] } : path.endsWith("/tree") ? { tree: { mission, children: [] } } : { events: [] });
    const store = createMissionStore({ request } as never);
    await store.refresh(); await store.loadTree(mission.id); await store.loadHistory(mission.id);
    expect(request).toHaveBeenCalledWith("/missions/pending-approvals");
    expect(store.get().trees.get(mission.id)?.mission.id).toBe(mission.id);
    expect(projectMissionPending(store.get())[0]).toMatchObject({ target: { missionId: mission.id, runId: "run-a" }, request: { requestId: pending.requestId, revision: 3 }, summary: "" });
    expect(projectMissionWork(store.get())[0]?.execution).toEqual({ runId: "run-a", revision: 3 });
  });

  it("never forwards an answer through a tool decision", async () => {
    const { missionActions } = await import("@/next/personal/actions");
    const snapshot = { ...createMissionStore().get(), state: "ready" as const, missions: [mission], pending: [{ ...pending, kind: "approval" as const }], pendingState: "ready" as const };
    const action = { target: { kind: "mission", missionId: mission.id }, operation: "resolve", decision: "answer", answer: "no",
      approvalId: pending.approvalId, actionId: "bad-kind", preconditions: { expectedRevision: mission.revision } } as DaozaiActionRequest;
    expect((await handleMissionAction(action, snapshot)).error?.code).toBe("precondition_mismatch");
    expect(missionActions.resolve).not.toHaveBeenCalled();
  });

  it("rejects another run and keeps native unavailable or indeterminate delivery explicit", async () => {
    const snapshot = { ...createMissionStore().get(), state: "ready" as const, missions: [mission], pending: [pending], pendingState: "ready" as const };
    const action = { target: { kind: "mission", missionId: mission.id, runId: "run-old" }, operation: "stop", actionId: "a", preconditions: { expectedExecution: { runId: "run-old", revision: 3 } } } as DaozaiActionRequest;
    expect((await handleMissionAction(action, snapshot)).error?.code).toBe("precondition_mismatch");
    expect(missionCommandOutcome({ nativeDelivery: { status: "unavailable" } } as never).status).toBe("failed");
    expect(missionCommandOutcome({ nativeDelivery: { status: "indeterminate" } } as never)).toMatchObject({ status: "unknown", retryable: false });
  });

  it("discards an old in-flight refresh after auth reset", async () => {
    let finish!: (value: unknown) => void;
    const response = new Promise(resolve => { finish = resolve; });
    const store = createMissionStore({ request: () => response } as never);
    const reading = store.refresh(); store.reset(); finish({ missions: [mission], approvals: [pending] }); await reading;
    expect(store.get().missions).toEqual([]);
    expect(store.get().pending).toEqual([]);
  });

  it("retains drafts by exact mission when the target becomes unavailable", () => {
    const store = createMissionStore();
    setMissionDraft("draft-a", "root-a", "Unsent draft A");
    setMissionDraft("draft-b", "root-b", "Unsent draft B");
    store.reset();
    expect(missionDraft("draft-a")).toBe("Unsent draft A");
    expect(missionDraft("draft-b")).toBe("Unsent draft B");
  });
});
