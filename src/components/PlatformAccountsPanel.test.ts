// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/store", () => ({ api, useStore: () => ({ state: { bots: [] } }) }));
const { PlatformAccountsPanel } = await import("./PlatformAccountsPanel");

it("changes only the selected QQ account and keeps the last confirmed value after a failed save", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const qq = { accountId: "qq-a", displayName: "QQ A", platform: "qq" };
  const accounts = [qq, { ...qq, accountId: "qq-b", displayName: "QQ B", registeredSendersOnly: false }, { accountId: "shop", platform: "xianyu" }];
  api.mockImplementation(async (path: string) => {
    if (path === "/api/platforms/accounts") return { accounts };
    if (path === "/api/memory-spaces") return { spaces: [] };
    if (path === "/api/platforms/accounts/qq-a/sender-policy") {
      const account = { ...qq, registeredSendersOnly: false };
      accounts[0] = account;
      return { account };
    }
    throw new Error("unexpected request");
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(h(PlatformAccountsPanel, { onClose: vi.fn(), embedded: true })));
    const switches = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="switch"]'));
    expect(switches.map((item) => item.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    expect(switches[0]!.getAttribute("aria-label")).toContain("QQ A");
    await act(async () => switches[0]!.click());
    expect(api).toHaveBeenCalledWith("/api/platforms/accounts/qq-a/sender-policy", {
      method: "POST", body: JSON.stringify({ registeredSendersOnly: false }),
    });
    expect(switches[0]!.getAttribute("aria-checked")).toBe("false");
    api.mockRejectedValueOnce(new Error("save failed"));
    await act(async () => switches[1]!.click());
    expect(api).toHaveBeenCalledWith("/api/platforms/accounts/qq-b/sender-policy", {
      method: "POST", body: JSON.stringify({ registeredSendersOnly: true }),
    });
    expect(host.textContent).toContain("save failed");
    expect(switches[1]!.getAttribute("aria-checked")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
