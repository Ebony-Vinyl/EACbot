// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://desktop.test","settings":{"disableIframePageLoading":true}}
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { DESKTOP_VIEWER_CONNECTION } from "../../../shared/desktop-viewer";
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
    expect(host.querySelector("iframe")?.getAttribute("src")).toBe("/desktop-viewer#target=vps%2Fb&botId=b&controlLeaseId=aaaaaaaaaaaaaaaa&managed=1");
    flushSync(() => host.querySelector("button")!.click());
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledWith(`/api/computers/desktop-sessions/${sessionId}/close`, expect.anything()));
    expect(host.querySelector("iframe")).toBeNull();
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

function managedFixture(handler: (url: string) => Response | Promise<Response>) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const calls = vi.fn(async (url: string) => await handler(url));
  vi.stubGlobal("fetch", calls);
  flushSync(() => root.render(createElement(RemoteWorkspaceDesktop, { hostId: "h", workspaceId: "w", presentation: "screen" })));
  const frame = () => host.querySelector("iframe");
  const message = (status: string, origin = window.location.origin, source = frame()?.contentWindow ?? null) => window.dispatchEvent(new MessageEvent("message", {
    data: { type: DESKTOP_VIEWER_CONNECTION, status }, origin, source,
  }));
  return { calls, frame, message, cleanup: () => { flushSync(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); } };
}

const id = (n: number) => `aaaaaaaa-aaaa-aaaa-aaaa-${String(n).padStart(12, "0")}`;
const joined = (n: number) => Response.json({
  sessionId: id(n), hostId: "h", workspaceId: "w",
  viewerUrl: `/desktop-viewer#target=vps/b&botId=b&controlLeaseId=leaseaaaaaaaaaa${n}`,
});

it("releases the old session before joining again after a mobile outage", async () => {
  let online = true;
  let joins = 0;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  const fixture = managedFixture(url => {
    if (url.endsWith("/join")) return joined(++joins);
    if (!online) throw new TypeError("offline");
    return Response.json({ closed: true });
  });
  try {
    await vi.waitFor(() => expect(fixture.frame()).not.toBeNull());
    await act(async () => {
      online = false;
      window.dispatchEvent(new Event("offline"));
    });
    expect(fixture.frame()).toBeNull();
    expect(fixture.calls.mock.calls.map(([url]) => url).slice(-1)[0]).toBe(`/api/computers/desktop-sessions/${id(1)}/close`);
    await act(async () => {
      online = true;
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await vi.waitFor(() => expect(fixture.frame()?.src).toContain("leaseaaaaaaaaaa2"));
    expect(joins).toBe(2);
    expect(fixture.calls.mock.calls.map(([url]) => url.split("/").at(-1))).toEqual(["join", "close", "close", "join"]);
  } finally { fixture.cleanup(); }
});

it("only renews after the active viewer connects and replaces an expired session", async () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockReturnValue(window);
  let joins = 0;
  const fixture = managedFixture(url => url.endsWith("/join") ? joined(++joins)
    : Response.json({}, { status: url.endsWith("/renew") ? 409 : 200 }));
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fixture.frame()).not.toBeNull();
    await act(async () => {
      fixture.message("connected", "https://elsewhere.example");
      fixture.message("connected", window.location.origin, null);
      await vi.advanceTimersByTimeAsync(21_000);
    });
    expect(fixture.calls).toHaveBeenCalledTimes(1);
    await act(async () => {
      fixture.message("connected");
      await vi.advanceTimersByTimeAsync(21_001);
    });
    expect(fixture.calls.mock.calls.map(([url]) => url.split("/").at(-1))).toEqual(["join", "renew", "close", "join"]);
    expect(fixture.frame()?.src).toContain("leaseaaaaaaaaaa2");
    await act(async () => {
      fixture.message("disconnected");
      await vi.advanceTimersByTimeAsync(2_001);
    });
    expect(fixture.frame()?.src).toContain("leaseaaaaaaaaaa3");
  } finally { fixture.cleanup(); vi.useRealTimers(); }
});
