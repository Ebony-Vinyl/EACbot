// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { RemoteWorkspacePreview } from "./RemoteWorkspacePreview";

it("captures only on demand and rejects another workspace's image", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ hostId: "other", workspaceId: "w", format: "png", png: "YWJj" })));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteWorkspacePreview, { hostId: "h", workspaceId: "w" })));
    expect(fetcher).not.toHaveBeenCalled();
    flushSync(() => host.querySelector("button")!.click());
    await vi.waitFor(() => expect(host.textContent).toContain("工作区不匹配"));
    expect(host.querySelector("img")).toBeNull();
    expect(fetcher.mock.calls[0][0]).toBe("/api/computers/hosts/h/workspaces/w/screenshot");
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
