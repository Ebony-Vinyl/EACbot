import { recentChangedFiles, sharedFileReferences } from "@/components/ComputerFilesPane";
import type { Bot } from "@/state/store";
import type { DaozaiSnapshot } from "../../../shared/daozai";

export const FILE_REFERENCE_GAP = "Visible message grants provide paths and names, without opaque handoff refs, size, expiry or revocation status.";

export function projectFileReferences(bots: readonly Bot[], now: number): DaozaiSnapshot["files"] {
  if (!Number.isFinite(now)) return { state: "error", items: [], error: { code: "invalid_schema", message: "File observation time is unavailable." } };
  const visible = bots.filter((bot) => !bot.hidden);
  if (bots.length && !visible.length) return { state: "forbidden", items: [], message: "No visible file sources are permitted." };
  for (const bot of visible) {
    if (sharedFileReferences(bot).size || recentChangedFiles(bot).length) {
      return { state: "unsupported", items: [], message: "Authorized opaque file references are not available." };
    }
  }
  return { state: "empty", items: [] };
}
