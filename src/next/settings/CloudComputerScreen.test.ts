// @vitest-environment happy-dom
import { act, StrictMode, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { CloudComputerScreen } from "./CloudComputerScreen";

const settings = vi.hoisted(() => ({ state: { appSettingsOpen: false }, dispatch: vi.fn() }));
vi.mock("@/state/store", () => ({ useStore: () => settings }));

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
beforeEach(() => { settings.state.appSettingsOpen = false; settings.dispatch.mockReset(); });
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
  expect(settings.dispatch).not.toHaveBeenCalled();
  flushSync(() => root!.unmount()); root = null;
  expect(fetcher).toHaveBeenCalledWith(`/api/computers/desktop-sessions/${sessionId}/close`, expect.objectContaining({ method: "POST" }));
});

it("opens connection settings once and retries after settings close without trapping the user", async () => {
  let running = false;
  const fetcher = vi.fn().mockImplementation(async (url: string) => json(url.endsWith("/join") ? joined : inventory(running ? "running" : "exited")));
  vi.stubGlobal("fetch", fetcher);
  mount();
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("cloudComputer.unavailable")));
  expect(settings.dispatch).toHaveBeenCalledExactlyOnceWith({ type: "toggleAppSettings", open: true, section: "resources", computerConnection: true });
  expect(fetcher.mock.calls.every(([url]) => url === "/api/computers/vps")).toBe(true);
  settings.state.appSettingsOpen = true;
  flushSync(() => root!.render(createElement(StrictMode, null, createElement(CloudComputerScreen))));
  settings.state.appSettingsOpen = false;
  flushSync(() => root!.render(createElement(StrictMode, null, createElement(CloudComputerScreen))));
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("cloudComputer.unavailable")));
  expect(settings.dispatch).toHaveBeenCalledTimes(1);
  flushSync(() => [...host.querySelectorAll("button")].find(button => button.textContent === t("cloudComputer.configure"))!.click());
  expect(settings.dispatch).toHaveBeenCalledTimes(2);
  expect(settings.dispatch).toHaveBeenLastCalledWith({ type: "toggleAppSettings", open: true, section: "resources", computerConnection: true });
  running = true;
  flushSync(() => [...host.querySelectorAll("button")].find(button => button.textContent === t("desktopViewer.reconnect"))!.click());
  await vi.waitFor(() => expect(host.querySelector("iframe")).not.toBeNull());
});

it("keeps settings closed after a manual visit while the initial inventory was loading", async () => {
  let resolveInventory!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { resolveInventory = resolve; })));
  mount();
  settings.state.appSettingsOpen = true;
  flushSync(() => root!.render(createElement(StrictMode, null, createElement(CloudComputerScreen))));
  settings.state.appSettingsOpen = false;
  flushSync(() => root!.render(createElement(StrictMode, null, createElement(CloudComputerScreen))));
  await act(async () => { resolveInventory(json({ hosts: [] })); });
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("cloudComputer.unavailable")));
  expect(settings.dispatch).not.toHaveBeenCalled();
});

it("reports access denial without trying to join", async () => {
  const fetcher = vi.fn().mockImplementation(async () => json({}, 403));
  vi.stubGlobal("fetch", fetcher);
  mount();
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("cloudComputer.forbidden")));
  expect(fetcher.mock.calls.every(([url]) => url === "/api/computers/vps")).toBe(true);
  expect(settings.dispatch).not.toHaveBeenCalled();
});

it("does not redirect after an inventory request finishes on an abandoned screen", async () => {
  let resolveInventory!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { resolveInventory = resolve; })));
  mount();
  flushSync(() => root!.unmount()); root = null;
  await act(async () => { resolveInventory(json({ hosts: [] })); });
  expect(settings.dispatch).not.toHaveBeenCalled();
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

it("recovers an interrupted inventory request without opening connection settings", async () => {
  let reachable = false;
  const fetcher = vi.fn(async (url: string) => {
    if (!reachable) throw new TypeError("network interrupted");
    return json(url.endsWith("/join") ? joined : inventory());
  });
  vi.stubGlobal("fetch", fetcher);
  mount();
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("desktopViewer.disconnected")));
  expect(settings.dispatch).not.toHaveBeenCalled();
  await act(async () => {
    reachable = true;
    window.dispatchEvent(new Event("online"));
  });
  await vi.waitFor(() => expect(host.querySelector("iframe")).not.toBeNull());
  expect(settings.dispatch).not.toHaveBeenCalled();
});
