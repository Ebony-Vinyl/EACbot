import { DAOZAI_PROTOCOL, truncateText, type DaozaiActionRequest, type DaozaiActionResult, type DaozaiErrorCode } from "../../../shared/daozai";

export type DaozaiActionOutcome = Pick<DaozaiActionResult, "status" | "error" | "message" | "retryable" | "receipt">;
export const actionFailure = (code: DaozaiErrorCode = "unsupported_capability", message = "Open EACbot to complete this action."): DaozaiActionOutcome => ({ status: "failed", error: { code, message } });
export const actionUnknown = (): DaozaiActionOutcome => ({ status: "unknown", retryable: false, error: { code: "result_unknown", message: "Delivery could not be confirmed. Check the original work before retrying." } });

export function actionResultEnvelope(action: DaozaiActionRequest, outcome: DaozaiActionOutcome): DaozaiActionResult {
  return { protocol: DAOZAI_PROTOCOL, type: "action.result", id: truncateText(`result:${action.actionId}`, 200), actionId: action.actionId,
    workspaceId: action.workspaceId, generation: action.generation, sequence: action.sequence, ...outcome };
}

export function sameDaozaiScope(scope: { workspaceId: string; generation: number } | null, candidate: { workspaceId: string; generation: number }): boolean {
  return scope !== null && scope.workspaceId === candidate.workspaceId && scope.generation === candidate.generation;
}
