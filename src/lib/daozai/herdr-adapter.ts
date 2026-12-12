import type { HerdrSession } from "../../../packages/agent-protocol/herdr";
import type { DaozaiActionRequest, DaozaiWorkItem } from "../../../shared/daozai";
import { daozaiWorkItemSchema } from "../../../shared/daozai";
import { herdrApi } from "@/next/workbench/herdr-api";
import { herdrStore } from "@/next/workbench/herdr-store";
import { actionFailure, actionUnknown, type DaozaiActionOutcome } from "./action-results";
import { safeDaozaiText } from "./work";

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
