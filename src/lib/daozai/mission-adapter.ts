import type { MissionStoreSnapshot } from "../../../packages/client-runtime/mission-store";
import { missionStore } from "../../../packages/client-runtime/mission-store";
import { missionActions } from "@/next/personal/actions";
import type { DaozaiActionRequest, DaozaiNeedsYouItem, DaozaiWorkItem } from "../../../shared/daozai";
import { daozaiNeedsYouItemSchema, daozaiWorkItemSchema } from "../../../shared/daozai";
import type { CommandResult } from "../../../packages/contracts/commands";
import { actionFailure, actionUnknown, type DaozaiActionOutcome } from "./action-results";
import { safeDaozaiText } from "./work";

export function projectMissionWork(snapshot: MissionStoreSnapshot): DaozaiWorkItem[] {
  return snapshot.missions.flatMap(mission => {
    const status = mission.status;
    const terminal = ["succeeded", "failed", "cancelled"].includes(status);
    const displayStatus = status === "succeeded" ? "completed" : status === "running" ? "running" : ["queued", "provisioning", "resuming"].includes(status) ? "queued"
      : terminal ? status : status.startsWith("waiting") || status === "interrupted" ? "waiting" : "unknown";
    const parsed = daozaiWorkItemSchema.safeParse({ target: { kind: "mission", missionId: mission.id, ...(mission.activeRunId ? { runId: mission.activeRunId } : {}) },
      source: "mission", title: safeDaozaiText(mission.title, 160), summary: "", rawStatus: status, displayStatus,
      startedAt: mission.acceptedAt, updatedAt: mission.updatedAt, execution: { revision: mission.revision, ...(mission.activeRunId ? { runId: mission.activeRunId } : {}) },
      capabilities: ["open", ...(!terminal && mission.activeRunId ? ["stop", "cancel"] : []), ...(status === "interrupted" ? ["continue"] : [])] });
    return parsed.success ? [parsed.data] : [];
  });
}

export function projectMissionPending(snapshot: MissionStoreSnapshot): DaozaiNeedsYouItem[] {
  return snapshot.pending.flatMap(pending => {
    const supported = pending.kind !== "unsupported" && (!pending.questions?.length || (pending.questions.length === 1 && pending.questions[0]?.freeText !== false && !pending.questions[0]?.multiple));
    const parsed = daozaiNeedsYouItemSchema.safeParse({ id: `mission:${pending.missionId}:${pending.approvalId}`, source: "mission",
      target: { kind: "mission", missionId: pending.missionId, runId: pending.runId }, kind: supported ? pending.kind : "complex-review",
      title: safeDaozaiText(pending.title || "Mission request", 160), summary: "", createdAt: pending.createdAt,
      ...(pending.expiresAt ? { expiresAt: pending.expiresAt } : {}),
      request: { requestId: pending.requestId, approvalId: pending.approvalId, revision: pending.revision, state: "pending", authoritative: true },
      actions: supported ? ["open", ...(pending.kind === "question" ? ["submit-input"] : ["resolve"])] : ["open"],
      ...(pending.kind === "question" ? { answer: { format: "text", maxCharacters: 8000 } } : {}) });
    return parsed.success ? [parsed.data] : [];
  });
}

export function missionCommandOutcome(result: CommandResult): DaozaiActionOutcome {
  if (result.nativeDelivery?.status === "indeterminate" || result.error?.code === "result_unknown") return actionUnknown();
  if (result.nativeDelivery?.status === "unavailable" || result.error?.code === "native_unavailable") return actionFailure("desktop_unavailable", "The native agent did not accept the response. Open the mission to review it.");
  return { status: result.nativeDelivery?.status === "pending" ? "queued" : "accepted" };
}

export async function handleMissionAction(action: DaozaiActionRequest, snapshot = missionStore.get()): Promise<DaozaiActionOutcome> {
  if (action.target.kind !== "mission") return actionFailure();
  const target = action.target;
  if (snapshot.state !== "ready") return actionFailure("desktop_unavailable", "Refresh the mission before acting.");
  const mission = snapshot.missions.find(candidate => candidate.id === target.missionId);
  const revision = action.preconditions.expectedRevision ?? action.preconditions.expectedExecution?.revision;
  if (!mission || revision === undefined || revision !== mission.revision
    || (action.preconditions.expectedExecution?.runId && action.preconditions.expectedExecution.runId !== mission.activeRunId)
    || (target.runId && target.runId !== mission.activeRunId)) return actionFailure("precondition_mismatch", "The mission changed. Refresh it before acting.");
  const command = { commandId: action.actionId, expectedRevision: revision };
  let result: CommandResult;
  switch (action.operation) {
    case "stop": result = await missionActions.interrupt(mission.id, command); break;
    case "cancel": result = await missionActions.cancel(mission.id, command); break;
    case "continue": result = await missionActions.resume(mission.id, command); break;
    case "resolve": {
      const pending = snapshot.pending.find(candidate => candidate.missionId === mission.id && candidate.approvalId === action.approvalId && candidate.revision === revision);
      if (snapshot.pendingState !== "ready" || !pending || pending.kind !== "approval" || action.decision === "answer" || action.answer !== undefined) return actionFailure("precondition_mismatch", "This approval is no longer pending.");
      result = await missionActions.resolve({ ...command, missionId: mission.id, approvalId: pending.approvalId, decision: action.decision === "allow-once" ? "allow" : action.decision });
      break;
    }
    case "submit-input": {
      const pending = snapshot.pending.find(candidate => candidate.missionId === mission.id && candidate.requestId === action.requestId && candidate.revision === revision && candidate.kind === "question");
      if (snapshot.pendingState !== "ready" || !pending) return actionFailure("precondition_mismatch", "This question is no longer pending.");
      result = await missionActions.submitInput(mission.id, action.text, command); break;
    }
    case "quick-ask":
      return actionFailure("unsupported_capability", "Open the mission to add work with its current revision.");
    default: return actionFailure();
  }
  void missionStore.refresh();
  return missionCommandOutcome(result);
}
