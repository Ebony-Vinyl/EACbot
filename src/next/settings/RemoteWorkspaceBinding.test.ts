// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { RemoteWorkspaceBinding } from "./RemoteWorkspaceBinding";
it("unbinds using the observed revision and confirms the returned workspace", async () => {
  const response = (body: unknown) => new Response(JSON.stringify(body));
  const fetcher = vi.fn().mockResolvedValueOnce(response({ hostId: "h", workspaceId: "w", revision: 4, botId: "b", choices: [{ id: "b", name: "Bot" }] }))
    .mockResolvedValueOnce(response({ hostId: "h", workspaceId: "w", workspace: { id: "w", revision: 5 } }))
    .mockResolvedValue(response({ hostId: "h", workspaceId: "w", revision: 5, botId: null, choices: [{ id: "b", name: "Bot" }] }));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), changed = vi.fn();
  try {
    flushSync(() => root.render(createElement(RemoteWorkspaceBinding, { hostId: "h", workspaceId: "w", onChanged: changed })));
    await vi.waitFor(() => expect(host.querySelector("select")?.value).toBe("b"));
    const select = host.querySelector("select")!;
    flushSync(() => { select.value = ""; select.dispatchEvent(new Event("change", { bubbles: true })); });
    flushSync(() => [...host.querySelectorAll("button")].find(button => button.textContent === "保存绑定")!.click());
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ revision: 4, botId: null });
    expect(fetcher.mock.calls[1][0]).toBe("/api/computers/hosts/h/workspaces/w/bind");
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
it("rejects binding choices returned for another workspace", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ hostId: "h", workspaceId: "other", revision: 1, botId: null, choices: [] }))));
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteWorkspaceBinding, { hostId: "h", workspaceId: "w", onChanged: vi.fn() })));
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("不匹配"));
    expect(host.querySelector("select")).toBeNull();
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
