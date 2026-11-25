import { afterEach, expect, it, vi } from "vitest";
import { saveWorkspaceFileToDisk, WorkspaceDownloadCleanupError } from "./remote-file-save";
afterEach(() => vi.unstubAllGlobals());
const input = () => ({ hostId: "h", workspaceId: "w", path: "file", signal: new AbortController().signal, progress: vi.fn() });
const response = () => new Response(JSON.stringify({ hostId: "h", workspaceId: "w", path: "file", offset: 0, nextOffset: 3, size: 3, data: btoa("abc"), version: "v1", done: true }));
it("opens the destination before fetching and commits only after writing", async () => {
  const order: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async () => { order.push("fetch"); return response(); }));
  const abort = vi.fn();
  await saveWorkspaceFileToDisk(input(), "file", async () => { order.push("pick"); return { createWritable: async () => ({ write: async data => { expect(new TextDecoder().decode(data)).toBe("abc"); order.push("write"); }, close: async () => { order.push("close"); }, abort }) }; });
  expect(order).toEqual(["pick", "fetch", "write", "close"]); expect(abort).not.toHaveBeenCalled();
});
it("aborts a failed write instead of committing a partial file", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
  const abort = vi.fn(), close = vi.fn();
  await expect(saveWorkspaceFileToDisk(input(), "file", async () => ({ createWritable: async () => ({ write: async () => { throw new Error("disk full"); }, close, abort }) }))).rejects.toThrow("disk full");
  expect(close).not.toHaveBeenCalled(); expect(abort).toHaveBeenCalledOnce();
});
it("reports failed cleanup even after cancellation", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
  const controller = new AbortController();
  await expect(saveWorkspaceFileToDisk({ ...input(), signal: controller.signal }, "file", async () => ({ createWritable: async () => ({ write: async () => { controller.abort(); }, close: vi.fn(), abort: async () => { throw new Error("cleanup failure"); } }) }))).rejects.toBeInstanceOf(WorkspaceDownloadCleanupError);
});
