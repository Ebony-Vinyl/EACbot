import { afterEach, expect, it, vi } from "vitest";
import { downloadWorkspaceFile } from "./remote-file-download";
afterEach(() => vi.unstubAllGlobals());
const input = () => ({ hostId: "h", workspaceId: "w", path: "file", signal: new AbortController().signal, progress: vi.fn() });
const chunk = (offset: number, data: string, done: boolean, version = "v1") => ({ hostId: "h", workspaceId: "w", path: "file", offset, data: btoa(data), nextOffset: offset + data.length, done, version, size: 6 });
it("assembles chunks and pins the version on later requests", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(chunk(0, "abc", false)))).mockResolvedValueOnce(new Response(JSON.stringify(chunk(3, "def", true))));
  vi.stubGlobal("fetch", fetcher);
  expect(await (await downloadWorkspaceFile(input())).text()).toBe("abcdef");
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ path: "file", offset: 3, version: "v1", chunkBytes: 256 * 1024 });
});
it("rejects a changed file rather than saving mixed content", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(chunk(0, "abc", false)))).mockResolvedValueOnce(new Response(JSON.stringify(chunk(3, "def", true, "v2")))));
  await expect(downloadWorkspaceFile(input())).rejects.toThrow("文件已变化");
});
it("does not loop on a zero-length incomplete chunk", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(chunk(0, "", false))));
  vi.stubGlobal("fetch", fetcher);
  await expect(downloadWorkspaceFile(input())).rejects.toThrow("文件分块不完整");
  expect(fetcher).toHaveBeenCalledOnce();
});
it("waits for the destination before requesting another chunk", async () => {
  const { streamWorkspaceFile } = await import("./remote-file-download");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(chunk(0, "abc", false)))).mockResolvedValueOnce(new Response(JSON.stringify(chunk(3, "def", true))));
  vi.stubGlobal("fetch", fetcher);
  const received: string[] = [];
  const done = streamWorkspaceFile({ ...input(), write: async bytes => { received.push(new TextDecoder().decode(bytes)); if (received.length === 1) await held; } });
  await vi.waitFor(() => expect(received).toEqual(["abc"]));
  expect(fetcher).toHaveBeenCalledOnce();
  release(); await done;
  expect(received).toEqual(["abc", "def"]);
});
it("stops requesting chunks when the destination fails", async () => {
  const { streamWorkspaceFile } = await import("./remote-file-download");
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(chunk(0, "abc", false))));
  vi.stubGlobal("fetch", fetcher);
  await expect(streamWorkspaceFile({ ...input(), write: async () => { throw new Error("disk full"); } })).rejects.toThrow("disk full");
  expect(fetcher).toHaveBeenCalledOnce();
});
