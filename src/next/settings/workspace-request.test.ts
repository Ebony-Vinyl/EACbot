import { afterEach, expect, it, vi } from "vitest";
import { workspaceRequest } from "./workspace-request";
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const busy = () => new Response(JSON.stringify({ error: "this bot's cloud computer is being changed — wait for it to finish" }), { status: 409 });
it("waits for terminal teardown without retrying a successful operation", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(busy()).mockResolvedValueOnce(new Response("done"));
  vi.stubGlobal("fetch", fetcher);
  expect(await (await workspaceRequest("/workspace/files", {})).text()).toBe("done");
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("does not retry permission or revision errors", async () => {
  for (const status of [403, 409]) {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "workspace revision changed" }), { status }));
    vi.stubGlobal("fetch", fetcher);
    expect((await workspaceRequest("/workspace/join", {})).status).toBe(status);
    expect(fetcher).toHaveBeenCalledOnce();
  }
});
it("does not issue another request after cancellation", async () => {
  const controller = new AbortController();
  const fetcher = vi.fn(async () => { controller.abort(); return busy(); });
  vi.stubGlobal("fetch", fetcher);
  await expect(workspaceRequest("/workspace/files", { signal: controller.signal })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledOnce();
});
it("bounds waiting when another operation remains active", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(15_001);
  const fetcher = vi.fn().mockResolvedValue(busy());
  vi.stubGlobal("fetch", fetcher);
  try { expect((await workspaceRequest("/workspace/files", {})).status).toBe(409); expect(fetcher).toHaveBeenCalledOnce(); }
  finally { now.mockRestore(); }
});
