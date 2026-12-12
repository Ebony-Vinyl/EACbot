import { musicStore } from "@/lib/music/store";
import type { DaozaiActionRequest } from "../../../shared/daozai";
import { actionFailure, actionUnknown, type DaozaiActionOutcome } from "./action-results";

export async function handleMusicControl(action: Extract<DaozaiActionRequest, { operation: "music-control" }>): Promise<DaozaiActionOutcome> {
  const before = musicStore.getSnapshot();
  if (action.source !== "eacbot") return actionFailure();
  if (!before.playback || before.playback.revision !== action.preconditions.expectedRevision) return actionFailure("precondition_mismatch", "Music changed. Refresh before controlling playback.");
  const control = action.control;
  const operation = control.operation === "previous" ? "prev" : control.operation === "toggle" ? before.playback.state === "playing" ? "pause" : "resume" : control.operation === "play" ? "resume" : control.operation;
  await musicStore.control({ action: operation, ...(control.operation === "seek" ? { positionSeconds: control.value } : {}), ...(control.operation === "volume" ? { volume: control.value * 100 } : {}) });
  const after = musicStore.getSnapshot();
  if (after.error?.code === "revision_conflict") return actionFailure("precondition_mismatch", "Music changed. Refresh before controlling playback.");
  if (after.error) return actionUnknown();
  return { status: "accepted", message: "Playback control reached EACbot. Playback confirmation remains in the music state." };
}
