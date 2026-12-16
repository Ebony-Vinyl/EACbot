import type { InboxView } from "../../../shared/inbox";
import type { Dispatch } from "react";
import type { Action, AppState } from "@/state/store";
import { api } from "@/state/api";
import { sendStop } from "@/lib/stop-turn";
import { turnLive } from "@/state/turn-status";
import { roomThreadWorking } from "@/lib/room-threads";
import type { HerdrSession } from "../../../packages/contracts/herdr";
import { herdrApi } from "@/next/workbench/herdr-api";
import { herdrStore } from "@/next/workbench/herdr-store";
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
    if (mission.privateCheck) return [];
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

export function projectInboxPending(view: InboxView | null): DaozaiNeedsYouItem[] {
  return (view?.rows ?? []).filter(row => row.tab === "needs-you").flatMap(row => {
    const card = row.card;
    if (card && (card.answered || card.dismissed || card.expired || card.stopped)) return [];
    const kind = row.secret ? "secret" : row.signIn || row.connector ? "sign-in" : card?.requestType === "question" ? "question" : "complex-review";
    const requestId = card?.requestId ?? row.id;
    const parsed = daozaiNeedsYouItemSchema.safeParse({ id: `inbox:${row.id}`, source: "inbox", target: { kind: "inbox", rowId: row.id },
      kind, title: kind === "secret" ? "Private information requested" : kind === "sign-in" ? "Sign-in required" : "EACbot needs your decision",
      summary: "", createdAt: new Date(row.at).toISOString(), request: { requestId, state: "pending", authoritative: true }, actions: ["open"] });
    return parsed.success ? [parsed.data] : [];
  });
}

export function projectMissionPending(snapshot: MissionStoreSnapshot): DaozaiNeedsYouItem[] {
  const facts = snapshot.attention ?? [];
  const approvals = new Set(facts.filter(f => f.reason === "approval").map(f => f.id));
  const reminders = facts.flatMap(f => {
    if (f.reason === "approval") return [];
    const mission = snapshot.missions.find(m => m.id === f.id);
    if (!mission) return [];
    const requestId = f.dispatchId ?? f.id;
    const parsed = daozaiNeedsYouItemSchema.safeParse({
      id: f.reason + ":" + requestId, source: "mission", target: { kind: "mission", missionId: f.id },
      title: mission.privateCheck ? "有新的私人提醒" : safeDaozaiText(mission.title, 160), createdAt: mission.updatedAt, kind: "complex-review",
      summary: mission.privateCheck ? "" : f.reason === "dispatch" ? "派发待确认" : f.reason === "interrupted" ? "运行已中断" : "等待输入",
      request: { requestId, state: "pending", authoritative: true }, actions: ["open"],
    });
    return parsed.success ? [parsed.data] : [];
  });
  return reminders.concat(snapshot.pending.flatMap(pending => {
    if (!approvals.has(pending.missionId)) return [];
    const supported = pending.kind !== "unsupported" && (!pending.questions?.length || (pending.questions.length === 1 && pending.questions[0]?.freeText !== false && !pending.questions[0]?.multiple));
    const parsed = daozaiNeedsYouItemSchema.safeParse({ id: `mission:${pending.missionId}:${pending.approvalId}`, source: "mission",
      target: { kind: "mission", missionId: pending.missionId, runId: pending.runId }, kind: supported ? pending.kind : "complex-review",
      title: safeDaozaiText(pending.title || "Mission request", 160), summary: "", createdAt: pending.createdAt,
      ...(pending.expiresAt ? { expiresAt: pending.expiresAt } : {}),
      request: { requestId: pending.requestId, approvalId: pending.approvalId, revision: pending.revision, state: "pending", authoritative: true },
      actions: supported ? ["open", "resolve"] : ["open"],
      ...(pending.kind === "question" ? { answer: { format: "text", maxCharacters: 8000 } } : {}) });
    return parsed.success ? [parsed.data] : [];
  }));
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
      if (snapshot.pendingState !== "ready" || !pending || pending.runId !== mission.activeRunId ||
          !(pending.kind === "approval" ? action.decision === "allow-once" || action.decision === "deny" :
            pending.kind === "question" && (action.decision === "answer" || action.decision === "deny"))) return actionFailure("precondition_mismatch", "This approval is no longer pending.");
      result = await missionActions.resolve({ ...command, missionId: mission.id, approvalId: pending.approvalId, decision: action.decision === "allow-once" ? "allow" : action.decision, ...(action.decision === "answer" ? {answer: action.answer} : {}) });
      break;
    }
    case "quick-ask":
      return actionFailure("unsupported_capability", "Open the mission to add work with its current revision.");
    default: return actionFailure();
  }
  void missionStore.refresh();
  return missionCommandOutcome(result);
}

export function herdrExecutionToken(session: HerdrSession): string | undefined {
  return session.executionIdentity === "herdr" && Number.isSafeInteger(session.executionId) && session.executionId > 0 ? `herdr:${session.executionId}` : undefined;
}

export function projectHerdrWork(sessions: readonly HerdrSession[]): DaozaiWorkItem[] {
  return sessions.flatMap(session => {
    const token = herdrExecutionToken(session);
    const supported = session.approvalsSupported === true && token !== undefined;
    const parsed = daozaiWorkItemSchema.safeParse({ target: { kind: "herdr", sessionId: session.id, ...(token ? { executionId: String(session.executionId) } : {}) }, source: "herdr",
      title: safeDaozaiText(session.title || "Agent session", 160), rawStatus: session.status, displayStatus: session.endedAt ? "completed" : session.needsInput ? "waiting" : session.running ? "running" : session.status === "idle" ? "idle" : "unknown",
      summary: "", startedAt: session.createdAt, updatedAt: session.lastActivityAt, execution: token ? { executionToken: token } : {},
      capabilities: supported ? ["open", ...(!session.running ? ["quick-ask"] : []), ...(session.running ? ["stop"] : [])] : ["open"] });
    return parsed.success ? [parsed.data] : [];
  });
}

export async function handleHerdrAction(action: DaozaiActionRequest, sessions = herdrStore.get().sessions): Promise<DaozaiActionOutcome> {
  if (action.target.kind !== "herdr") return actionFailure();
  const target = action.target;
  const session = sessions.find(candidate => candidate.id === target.sessionId);
  if (!session || session.approvalsSupported !== true) return actionFailure("unsupported_capability", "Open the original Herdr terminal to continue.");
  const token = herdrExecutionToken(session);
  if (!token || action.preconditions.expectedExecution?.executionToken !== token
    || (action.target.executionId !== undefined && action.target.executionId !== String(session.executionId))) return actionFailure("precondition_mismatch", "The Herdr execution changed.");
  let response;
  if (action.operation === "stop") response = await herdrApi.interrupt(session.id, session.executionId, action.actionId);
  else if (action.operation === "quick-ask" && action.mode === "new" && !session.running && !action.attachments?.length) response = await herdrApi.send(session.id, action.text, action.actionId);
  else return actionFailure();
  void herdrStore.refresh();
  return response.receipt.outcome === "unknown" ? actionUnknown() : { status: action.operation === "quick-ask" || response.receipt.outcome === "still_working" ? "accepted" : "completed" };
}

export async function handleBotAction(action: DaozaiActionRequest, state: AppState, dispatch: Dispatch<Action>): Promise<DaozaiActionOutcome> {
  const target = action.target;
  if (target.kind !== "bot-thread" && target.kind !== "group-thread") return actionFailure();
  const bot = target.kind === "bot-thread" ? state.bots.find(candidate => candidate.id === target.botId && !candidate.hidden) : undefined;
  const group = target.kind === "group-thread" ? state.groups.find(candidate => candidate.id === target.groupId) : undefined;
  if ((!bot && !group) || (bot && target.threadId !== bot.threadId && !bot.tasks?.some(task => task.threadId === target.threadId))
    || (group && target.threadId !== group.threadId && !group.tasks?.some(task => task.threadId === target.threadId))) return actionFailure("precondition_mismatch", "This conversation is no longer available.");
  const live = turnLive(target.threadId);
  const expected = action.preconditions.expectedExecution?.turnId;
  if (expected && (expected !== live.turnId || live.ended)) return actionFailure("precondition_mismatch", "This turn has ended or changed.");
  if (action.operation === "stop") {
    if (target.kind === "group-thread") return actionFailure("unsupported_capability", "Open the group conversation to stop its current speaker.");
    if (!expected || !live.turnId || live.ended) return actionFailure("precondition_mismatch", "An exact running turn is required.");
    const speaker = bot?.id;
    if (!speaker) return actionFailure("precondition_mismatch", "The speaking agent changed.");
    return new Promise(resolve => {
      const sent = sendStop(async (path, init) => {
        const response = await api<{ outcome?: string }>(path, init);
        resolve(response?.outcome === "already-stopped" ? actionFailure("precondition_mismatch", "This turn already ended.") : { status: "accepted" });
        return response;
      }, { type: "interrupt", botId: speaker, threadId: target.threadId, turnId: expected }, () => resolve(actionFailure("desktop_unavailable", "The stop request failed.")));
      if (!sent) resolve(actionFailure("duplicate_action", "A stop request was already sent."));
    });
  }
  if (action.operation === "quick-ask") {
    if (action.attachments?.length || action.mode !== "new") return actionFailure("unsupported_capability", "Only a new ask is available. Open the conversation to queue or continue work.");
    const task = bot?.tasks?.find(candidate => candidate.threadId === target.threadId);
    const busy = (bot && (task?.busy || task?.activity === "working" || (bot.threadId === target.threadId && bot.busy))) || (group && roomThreadWorking(group, target.threadId));
    if (busy || (!live.ended && live.turnId)) return actionFailure("precondition_mismatch", "The conversation is already running. Open it to add more work.");
    if (bot) dispatch({ type: "send", botId: bot.id, threadId: target.threadId, text: action.text, sendId: action.actionId });
    else if (group) dispatch({ type: "sendGroup", groupId: group.id, threadId: target.threadId, text: action.text, sendId: action.actionId });
    return { status: "accepted", message: "The new ask was submitted in EACbot. Check its conversation for delivery." };
  }
  return actionFailure();
}
