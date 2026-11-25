// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { RemoteHostNode } from "./RemoteHostNode";
it("requires a usable HTTPS origin before exposing pairing generation", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ hostId: "h", paired: false, online: false, lastSeen: null, publicUrl: "http://fixture.invalid" })));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteHostNode, { hostId: "h" })));
    expect(fetcher).not.toHaveBeenCalled();
    flushSync(() => host.querySelector("button")!.click());
    await vi.waitFor(() => expect(host.textContent).toContain("请先配置"));
    expect([...host.querySelectorAll("button")].find(button => button.textContent === "生成一次性配对码")?.disabled).toBe(true);
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
it("clears the displayed enrollment secret after confirmed revocation", async () => {
  const state = { hostId: "h", paired: false, online: false, lastSeen: null, publicUrl: "https://fixture.invalid" };
  const code = "a".repeat(43);
  const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/pair') ? { hostId: "h", code, expiresAt: Date.now() + 600000 } : url.endsWith('/revoke') ? { hostId: "h", revoked: true } : state)));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteHostNode, { hostId: "h" })));
    flushSync(() => host.querySelector("button")!.click());
    await vi.waitFor(() => expect(host.textContent).toContain("生成一次性配对码"));
    flushSync(() => [...host.querySelectorAll("button")].find(button => button.textContent === "生成一次性配对码")!.click());
    await vi.waitFor(() => expect(host.textContent).toContain(code));
    await vi.waitFor(() => expect([...host.querySelectorAll("button")].find(button => button.textContent === "撤销节点连接与配对码")?.disabled).toBe(false));
    flushSync(() => [...host.querySelectorAll("button")].find(button => button.textContent === "撤销节点连接与配对码")!.click());
    await vi.waitFor(() => expect(host.textContent).not.toContain(code));
    expect(fetcher.mock.calls.some(call => call[0].endsWith('/revoke'))).toBe(true);
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
