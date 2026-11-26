// @vitest-environment happy-dom
import { StrictMode, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { CloudComputerScreen } from "./CloudComputerScreen";

const sessionId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const joined = {
  sessionId, hostId: "h", workspaceId: "running",
  viewerUrl: "/desktop-viewer#target=vps%2Frunning&botId=running&controlLeaseId=aaaaaaaaaaaaaaaa",
};
const inventory = (state = "running") => ({ hosts: [{
  id: "h", label: "Server", source: "vps", connection: "online",
  workspaces: [{ id: "stopped", name: "Stopped", state: "exited", botId: null }, { id: "running", name: "Desktop", state, botId: null }],
}] });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let root: Root | null = null;
let host: HTMLDivElement;
function mount() {
  host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  flushSync(() => root!.render(createElement(StrictMode, null, createElement(CloudComputerScreen))));
}
afterEach(() => {
  if (root) flushSync(() => root!.unmount());
  root = null; host?.remove(); vi.unstubAllGlobals();
});

it("opens one running desktop automatically, without management controls or provisioning", async () => {
  const fetcher = vi.fn().mockImplementation(async (url: string) => json(url.endsWith("/join") ? joined : inventory()));
  vi.stubGlobal("fetch", fetcher);
  mount();
  await vi.waitFor(() => expect(host.querySelector("iframe")).not.toBeNull());
  const viewer = new URL(host.querySelector("iframe")!.src);
  const params = new URLSearchParams(viewer.hash.slice(1));
  expect(params.get("presentation")).toBe("screen");
  expect(params.get("target")).toBe("vps/running");
  expect(params.get("controlLeaseId")).toBe("aaaaaaaaaaaaaaaa");
  expect(host.querySelector("button, details, input, aside")).toBeNull();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/join"))).toHaveLength(1);
  expect(fetcher.mock.calls.every(([url]) => url === "/api/computers/vps" || url === "/api/computers/hosts/h/workspaces/running/join")).toBe(true);
  flushSync(() => root!.unmount()); root = null;
  expect(fetcher).toHaveBeenCalledWith(`/api/computers/desktop-sessions/${sessionId}/close`, expect.objectContaining({ method: "POST" }));
});

it("leaves stopped computers alone and can reconnect after one becomes available", async () => {
  let running = false;
  const fetcher = vi.fn().mockImplementation(async (url: string) => json(url.endsWith("/join") ? joined : inventory(running ? "running" : "exited")));
  vi.stubGlobal("fetch", fetcher);
  mount();
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("cloudComputer.unavailable")));
  expect(fetcher.mock.calls.every(([url]) => url === "/api/computers/vps")).toBe(true);
  running = true;
  flushSync(() => host.querySelector("button")!.click());
  await vi.waitFor(() => expect(host.querySelector("iframe")).not.toBeNull());
});

it("reports access denial without trying to join", async () => {
  const fetcher = vi.fn().mockImplementation(async () => json({}, 403));
  vi.stubGlobal("fetch", fetcher);
  mount();
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("cloudComputer.forbidden")));
  expect(fetcher.mock.calls.every(([url]) => url === "/api/computers/vps")).toBe(true);
});

it("releases a session that finishes opening after the screen has been left", async () => {
  let resolveJoin!: (response: Response) => void;
  const fetcher = vi.fn().mockImplementation((url: string) => url.endsWith("/join")
    ? new Promise<Response>(resolve => { resolveJoin = resolve; })
    : Promise.resolve(json(inventory())));
  vi.stubGlobal("fetch", fetcher);
  mount();
  await vi.waitFor(() => expect(resolveJoin).toBeTypeOf("function"));
  flushSync(() => root!.unmount()); root = null;
  resolveJoin(json(joined));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledWith(`/api/computers/desktop-sessions/${sessionId}/close`, expect.anything()));
  expect(host.querySelector("iframe")).toBeNull();
});

it("rejects a viewer outside the app and releases the returned session", async () => {
  const fetcher = vi.fn().mockImplementation(async (url: string) => json(url.endsWith("/join")
    ? { ...joined, viewerUrl: "https://example.com/desktop-viewer" }
    : inventory()));
  vi.stubGlobal("fetch", fetcher);
  mount();
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("desktopViewer.disconnected")));
  expect(host.querySelector("iframe")).toBeNull();
  expect(fetcher).toHaveBeenCalledWith(`/api/computers/desktop-sessions/${sessionId}/close`, expect.anything());
});
