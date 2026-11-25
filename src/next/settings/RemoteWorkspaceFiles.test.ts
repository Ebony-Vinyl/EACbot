// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { RemoteWorkspaceFiles } from "./RemoteWorkspaceFiles";
it("navigates directories while leaving symlinks non-interactive", async () => {
  const fetcher = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
    const { path } = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ hostId: "h", workspaceId: "w", path, entries: path ? [] : [{ name: "目录", kind: "directory", bytes: 0 }, { name: "outside", kind: "link", bytes: 4 }] }));
  });
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteWorkspaceFiles, { hostId: "h", workspaceId: "w" })));
    await vi.waitFor(() => expect(host.textContent).toContain("outside"));
    expect([...host.querySelectorAll("button")].some(button => button.textContent === "outside")).toBe(false);
    flushSync(() => [...host.querySelectorAll("button")].find(button => button.textContent === "目录")!.click());
    await vi.waitFor(() => expect(host.textContent).toContain("此目录为空"));
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ path: "目录" });
    flushSync(() => [...host.querySelectorAll("button")].find(button => button.textContent === "上级目录")!.click());
    await vi.waitFor(() => expect(host.textContent).toContain("outside"));
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
