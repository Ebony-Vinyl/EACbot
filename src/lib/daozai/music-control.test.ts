import { beforeEach, expect, it, vi } from "vitest";
import type { DaozaiActionRequest } from "../../../shared/daozai";
import { musicStore } from "@/lib/music/store";
import { handleMusicControl } from "./music-control";
vi.mock("@/lib/music/store", () => ({ musicStore: { getSnapshot: vi.fn(), control: vi.fn(async () => {}) } }));
const action = { operation: "music-control", source: "eacbot", control: { operation: "volume", value: 0.4 }, preconditions: { expectedRevision: 3 } } as Extract<DaozaiActionRequest, { operation: "music-control" }>;
beforeEach(() => { vi.clearAllMocks(); vi.mocked(musicStore.getSnapshot).mockReturnValue({ playback: { revision: 3, state: "playing" }, error: null } as never); });
it("rejects a stale revision without sending a control", async () => {
  expect((await handleMusicControl({ ...action, preconditions: { expectedRevision: 2 } })).error?.code).toBe("precondition_mismatch");
  expect(musicStore.control).not.toHaveBeenCalled();
});
it("returns acceptance without claiming playback receipt", async () => {
  expect((await handleMusicControl(action)).status).toBe("accepted");
  expect(musicStore.control).toHaveBeenCalledWith({ action: "volume", volume: 40 });
});
