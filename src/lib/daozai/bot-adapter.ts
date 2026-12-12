import type { Dispatch } from "react";
import type { Action, AppState } from "@/state/store";
import type { InboxView } from "../../../shared/inbox";
import { api } from "@/state/api";
import { sendStop } from "@/lib/stop-turn";
import { turnLive } from "@/state/turn-status";
import { roomThreadWorking } from "@/lib/room-threads";
import { daozaiNeedsYouItemSchema, type DaozaiActionRequest, type DaozaiNeedsYouItem } from "../../../shared/daozai";
import { actionFailure, type DaozaiActionOutcome } from "./action-results";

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
