// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteHostInventory } from "./RemoteHostInventory";
vi.mock("./RemoteWorkspaceStatus", () => ({ RemoteWorkspaceStatus: () => null }));
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => { roots.forEach(root => flushSync(() => root.unmount())); roots.length = 0; document.body.innerHTML = ""; vi.unstubAllGlobals(); });
async function mount(body: unknown, status = 200) {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); roots.push(root);
  flushSync(() => root.render(createElement(RemoteHostInventory)));
  await vi.waitFor(() => expect(host.textContent).not.toContain("读取中…"));
  return { host, fetcher };
}
it("renders the host and workspace observed by the API without starting it", async () => {
  const { host, fetcher } = await mount({ hosts: [{ id: "h", label: "My server", source: "vps", connection: "online", workspaces: [{ id: "w", name: "Work", state: "exited", botId: null }] }] });
  expect(host.textContent).toContain("My server"); expect(host.textContent).toContain("已停止");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][0]).toBe("/api/computers/vps");
  expect(fetcher.mock.calls[0][1].method).toBeUndefined();
});
it("reports old servers instead of pretending the inventory is empty", async () => {
  const { host } = await mount({ instances: [] });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("更新服务端");
});
it("reports permissions without claiming a connection failure", async () => {
  const { host } = await mount({}, 403);
  expect(host.textContent).toContain("没有查看云电脑的权限");
});
it("opens the selected workspace inline and returns without provisioning", async () => {
  const { host, fetcher } = await mount({ hosts: [{ id: "h", label: "Server A", source: "vps", connection: "online", workspaces: [{ id: "w", name: "Workspace A", state: "running", botId: "bot-a" }] }] });
  const open = [...host.querySelectorAll("button")].find(button => button.textContent === "Workspace A")!;
  flushSync(() => open.click());
  expect(host.querySelector('[aria-label="工作区详情"]')).not.toBeNull();
  expect(host.textContent).toContain("Server A");
  expect(host.textContent).toContain("已绑定助手");
  const back = [...host.querySelectorAll("button")].find(button => button.textContent === "返回服务器列表")!;
  flushSync(() => back.click());
  expect(host.querySelector('[aria-label="云电脑工作区"]')).not.toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.every(call => call[1].method === undefined)).toBe(true);
});
