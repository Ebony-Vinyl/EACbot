// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { RemoteWorkspaceDesktop } from "./RemoteWorkspaceDesktop";

it("opens inline and releases its session when leaving", async () => {
  const sessionId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const fetcher = vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify(url.endsWith("/join") ? { sessionId, hostId: "h", workspaceId: "w", viewerUrl: "/desktop-viewer#target=vps/b&botId=b&controlLeaseId=aaaaaaaaaaaaaaaa" } : { closed: true })));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteWorkspaceDesktop, { hostId: "h", workspaceId: "w" })));
    expect(fetcher).not.toHaveBeenCalled();
    flushSync(() => host.querySelector("button")!.click());
    await vi.waitFor(() => expect(host.querySelector("iframe")).not.toBeNull());
    expect(host.querySelector("iframe")?.getAttribute("src")).toBe("/desktop-viewer#target=vps/b&botId=b&controlLeaseId=aaaaaaaaaaaaaaaa");
    flushSync(() => host.querySelector("button")!.click());
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledWith(`/api/computers/desktop-sessions/${sessionId}/close`, expect.anything()));
    expect(host.querySelector("iframe")).toBeNull();
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
