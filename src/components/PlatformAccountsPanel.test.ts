// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ApiError } from "@/state/api";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/store", async () => ({ api, ApiError: (await import("@/state/api")).ApiError, useStore: () => ({ state: { bots: [] } }) }));
const { PlatformAccountsPanel } = await import("./PlatformAccountsPanel");

it("shows only QQ member controls, keeps rejected input and removes a registered member by number", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const qq = { accountId: "first", displayName: "QQ A", platform: "qq", members: [{ externalPersonId: "441", displayName: "Lee" }] };
  const endpoint = "/api/platforms/accounts/first/members";
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/platforms/accounts?members=1") return { accounts: [structuredClone(qq), { accountId: "shop", platform: "xianyu" }] };
    if (path === "/api/memory-spaces") return { spaces: [] };
    if (path === endpoint && init?.method === "POST") {
      const member = JSON.parse(String(init.body));
      if (member.externalPersonId === "441") throw new ApiError("duplicate", 409, { code: "duplicate" });
      qq.members.push(member);
      return { member };
    }
    if (path === endpoint + "/442" && init?.method === "DELETE") {
      qq.members.pop();
      return { removed: true };
    }
    throw new Error("unexpected request");
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(h(PlatformAccountsPanel, { embedded: true, onClose: vi.fn() })));
    expect(host.querySelectorAll("form")).toHaveLength(1);
    const form = host.querySelector("form")!;
    const id = form.querySelector<HTMLInputElement>('[name="externalPersonId"]')!;
    const name = form.querySelector<HTMLInputElement>('[name="displayName"]')!;
    id.value = "441";
    name.value = "  Lee  ";
    await act(async () => form.requestSubmit());
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(id.value).toBe("441");
    id.value = "442";
    await act(async () => form.requestSubmit());
    expect(api).toHaveBeenCalledWith(endpoint, { method: "POST", body: JSON.stringify({ externalPersonId: "442", displayName: "Lee" }) });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(id.value).toBe("");
    expect(host.textContent).toContain("442");
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label$="442"]')!.click());
    expect(host.textContent).not.toContain("442");
    expect(host.textContent).toContain("441");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("changes only the selected QQ account and keeps the last confirmed value after a failed save", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const qq = { accountId: "qq-a", displayName: "QQ A", platform: "qq" };
  const accounts = [qq, { ...qq, accountId: "qq-b", displayName: "QQ B", registeredSendersOnly: false }, { accountId: "shop", platform: "xianyu" }];
  api.mockImplementation(async (path: string) => {
    if (path === "/api/platforms/accounts?members=1") return { accounts };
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
