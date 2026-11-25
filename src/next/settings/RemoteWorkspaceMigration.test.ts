// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteWorkspaceMigration } from "./RemoteWorkspaceMigration";
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => { roots.forEach(root => flushSync(() => root.unmount())); roots.length = 0; document.body.innerHTML = ""; vi.unstubAllGlobals(); });
function mount(phase?: string) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); roots.push(root);
  const callbacks = { onBusy: vi.fn(), onRefresh: vi.fn(), onError: vi.fn() };
  flushSync(() => root.render(createElement(RemoteWorkspaceMigration, { hostId: "host", workspaceId: "workspace", name: "Work", revision: 7, phase, ...callbacks })));
  const confirm = () => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Work");
    flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
  };
  return { host, root, confirm, ...callbacks };
}
it.each(["replaced", "complete"])("requires confirmation and revision for recovery from %s", async phase => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ hostId: "host", workspaceId: "workspace", revision: 8, migration: { phase: "rolled-back" } })));
  vi.stubGlobal("fetch", fetcher);
  const ui = mount(phase);
  const button = Array.from(ui.host.querySelectorAll("button")).find(button => /恢复原工作区|回退到迁移前/.test(button.textContent ?? ""))!;
  expect(button.disabled).toBe(true);
  ui.confirm(); flushSync(() => button.click());
  await vi.waitFor(() => expect(ui.onRefresh).toHaveBeenCalledOnce());
  expect(fetcher.mock.calls[0][0]).toBe("/api/computers/hosts/host/workspaces/workspace/recover");
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ confirmName: "Work", revision: 7 });
  expect(ui.onError).toHaveBeenCalledTimes(1);
  expect(ui.onError).toHaveBeenCalledWith(null);
});
it("rejects a successful response for a different workspace and refreshes observed state", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ hostId: "host", workspaceId: "other", revision: 8, migration: { phase: "complete" } }))));
  const ui = mount(); ui.confirm();
  flushSync(() => ui.host.querySelector("button")!.click());
  await vi.waitFor(() => expect(ui.onError).toHaveBeenCalledWith(expect.stringContaining("未确认操作完成")));
  expect(ui.onRefresh).toHaveBeenCalledOnce();
  expect(ui.host.querySelector('[role="alert"]')?.textContent).toContain("未确认操作完成");
});
it("does not publish an old operation result after leaving the workspace", async () => {
  let resolve!: (value: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>(done => { resolve = done; }));
  vi.stubGlobal("fetch", fetcher);
  const ui = mount(); ui.confirm();
  flushSync(() => ui.host.querySelector("button")!.click());
  const signal = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].signal!;
  flushSync(() => ui.root.unmount()); roots.splice(roots.indexOf(ui.root), 1);
  expect(signal.aborted).toBe(true);
  resolve(new Response(JSON.stringify({ hostId: "host", workspaceId: "workspace", revision: 8, migration: { phase: "complete" } })));
  await new Promise(done => setTimeout(done, 0));
  expect(ui.onRefresh).not.toHaveBeenCalled();
});

it.each(["complete", "rolled-back"])("finalizes %s only after typed confirmation and server readback", async phase => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ hostId: "host", workspaceId: "workspace", revision: 8, migration: null })));
  vi.stubGlobal("fetch", fetcher);
  const ui = mount(phase);
  const button = Array.from(ui.host.querySelectorAll("button")).find(button => button.textContent === "清理迁移副本")!;
  expect(button.disabled).toBe(true);
  ui.confirm(); flushSync(() => button.click());
  await vi.waitFor(() => expect(ui.onRefresh).toHaveBeenCalledOnce());
  expect(fetcher.mock.calls[0][0]).toBe("/api/computers/hosts/host/workspaces/workspace/finish-migration");
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ confirmName: "Work", revision: 7 });
  expect(ui.onError).toHaveBeenCalledTimes(1);
});
