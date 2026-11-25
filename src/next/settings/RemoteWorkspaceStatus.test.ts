// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { RemoteWorkspaceStatus } from "./RemoteWorkspaceStatus";

it("does not accept a ready response for a different workspace", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ hostId: "other", workspaceId: "w", status: { ready: true, desktopReady: true } }))));
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteWorkspaceStatus, { hostId: "h", workspaceId: "w" })));
    await vi.waitFor(() => expect(host.textContent).toContain("状态不匹配"));
    expect(host.textContent).not.toContain("桌面已就绪");
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
it("requires overall readiness as well as a desktop process", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ hostId: "h", workspaceId: "w", status: { ready: false, desktopReady: true, problem: "unsafe network" } }))));
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteWorkspaceStatus, { hostId: "h", workspaceId: "w" })));
    await vi.waitFor(() => expect(host.textContent).toContain("桌面尚未就绪"));
    expect(host.textContent).toContain("unsafe network");
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
it("refreshes observed state after a failed start and keeps the error visible", async () => {
  const observation = { hostId: "h", workspaceId: "w", revision: 3, status: { container: "stopped", ready: false, desktopReady: false } };
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(observation)))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: "workspace busy" }), { status: 409 }))
    .mockResolvedValueOnce(new Response(JSON.stringify(observation)));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteWorkspaceStatus, { hostId: "h", workspaceId: "w" })));
    const start = () => [...host.querySelectorAll("button")].find(button => button.textContent === "启动工作区")!;
    await vi.waitFor(() => expect(start()?.disabled).toBe(false));
    flushSync(() => { start().click(); start()?.click(); });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(start()?.disabled).toBe(false));
    expect(host.textContent).toContain("workspace busy");
    expect(fetcher.mock.calls[1][0]).toBe("/api/computers/hosts/h/workspaces/w/start");
    expect(fetcher.mock.calls[1][1].method).toBe("POST");
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ revision: 3 });
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it("shares the observed container state without another request on parent rerender", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ hostId: "h", workspaceId: "w", status: { container: "stopped", ready: false, desktopReady: false } })));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const observed = vi.fn();
  try {
    flushSync(() => root.render(createElement(RemoteWorkspaceStatus, { hostId: "h", workspaceId: "w", onContainerObserved: observed })));
    await vi.waitFor(() => expect(observed).toHaveBeenCalledWith("stopped"));
    flushSync(() => root.render(createElement(RemoteWorkspaceStatus, { hostId: "h", workspaceId: "w", onContainerObserved: state => observed(state) })));
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
