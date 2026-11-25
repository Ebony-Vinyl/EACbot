import { afterEach, expect, it, vi } from "vitest";
import { uploadWorkspaceFile } from "./remote-file-upload";
afterEach(() => vi.unstubAllGlobals());
const input = (file: Blob, signal = new AbortController().signal) => ({ hostId: "h", workspaceId: "w", path: "file", file, signal, progress: vi.fn() });
it("sends ordered chunks with a single final publication", async () => {
  const requests: Array<{ offset: number; done: boolean; data: string; uploadId: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); requests.push(body);
    return new Response(JSON.stringify({ hostId: "h", workspaceId: "w", path: "file", uploadId: body.uploadId, nextOffset: body.offset + atob(body.data).length, done: body.done }));
  }));
  await uploadWorkspaceFile(input(new Blob([new Uint8Array(300000)])));
  expect(requests.map(body => [body.offset, body.done])).toEqual([[0, false], [262144, true]]);
  expect(requests[0].uploadId).toBe(requests[1].uploadId);
});
it("publishes an empty file with one final chunk", async () => {
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ hostId: "h", workspaceId: "w", ...body, nextOffset: 0 }));
  });
  vi.stubGlobal("fetch", fetcher);
  await uploadWorkspaceFile(input(new Blob([])));
  expect(fetcher).toHaveBeenCalledOnce();
});
it("requests temporary cleanup after a cancelled transfer", async () => {
  const controller = new AbortController();
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); requests.push(body);
    if (body.abort) return new Response("{}");
    controller.abort();
    throw new DOMException("cancelled", "AbortError");
  }));
  await expect(uploadWorkspaceFile(input(new Blob(["abc"]), controller.signal))).rejects.toThrow();
  expect(requests[1].abort).toBe(true);
  expect(requests[1].uploadId).toBe(requests[0].uploadId);
});

it("waits for an in-flight write before cleaning a cancelled upload", async () => {
  const controller = new AbortController();
  let cleanups = 0;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (!body.abort) { controller.abort(); throw new DOMException("cancelled", "AbortError"); }
    cleanups++;
    return cleanups === 1 ? new Response(JSON.stringify({ error: "this bot's cloud computer is being changed — wait for it to finish" }), { status: 409 }) : new Response("{}");
  }));
  await expect(uploadWorkspaceFile(input(new Blob(["abc"]), controller.signal))).rejects.toThrow("cancelled");
  expect(cleanups).toBe(2);
});
