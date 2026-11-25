// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { RemoteHostSetup } from "./RemoteHostSetup";
it("loads a read-only plan and requires confirmation before posting installation", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ hostId: "h", busy: false, plan: { digest: "a".repeat(64), user: "deploy", changes: ["Install Docker"], requiresPasswordlessSudo: true } })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ hostId: "h", report: { dockerInstalled: true, dockerAccessible: false, architecture: "x86_64", freeBytes: 1000000000 } })));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(RemoteHostSetup, { hostId: "h" })));
    expect(fetcher).not.toHaveBeenCalled();
    flushSync(() => host.querySelector("button")!.click());
    await vi.waitFor(() => expect(host.querySelector('input[type="checkbox"]')).not.toBeNull());
    const install = [...host.querySelectorAll("button")].find(button => button.textContent === "安装并检查")!;
    expect(install.disabled).toBe(true);
    expect(fetcher.mock.calls[0][1].method).toBeUndefined();
    flushSync(() => (host.querySelector("input") as HTMLInputElement).click());
    flushSync(() => install.click());
    await vi.waitFor(() => expect(host.textContent).toContain("当前账号尚不可用"));
    expect(fetcher.mock.calls[1][0]).toBe("/api/computers/hosts/h/setup/install");
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ digest: "a".repeat(64) });
    expect(host.textContent).not.toContain("Docker 已可用");
  } finally { flushSync(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
