// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { diffLines } from "./diff-lines";
import { InlineComment, type Destination } from "./InlineComment";
const { steer, request } = vi.hoisted(() => ({ steer: vi.fn(), request: vi.fn() }));
vi.mock("../../../packages/client-runtime/api", () => ({ steerMission: steer, apiClient: () => ({ request }) }));
const patch =
  "--- a/file\n+++ b/file\n@@ -7,2 +12,2 @@\n context\n-secret\n+new\n\\ No newline at end of file\n@@ -20,0 +33 @@\n+end";
it("tracks both sides across hunks, skipping metadata, binary and incomplete rows", () => {
  expect(diffLines(patch, false).map((r) => [r.side, r.number])).toEqual([
    ["新", 12],
    ["旧", 8],
    ["新", 13],
    ["新", 33],
  ]);
  expect(diffLines(patch, true)).toHaveLength(3);
  expect(diffLines("Binary files differ", false)).toEqual([]);
});
async function fixture(overrides: object = {}) {
  const host = document.createElement("div");
  const root = createRoot(host);
  const mission = {
    id: "m",
    revision: 7,
    title: "demo",
    status: "running",
    activeRunId: "r",
    ...overrides,
  } as Destination["mission"];
  const refresh = vi.fn();
  await act(async () =>
    root.render(
      h(InlineComment, {
        destination: { mission, enabled: true, refresh },
        file: "a.ts",
        version: "回合 r",
        patch,
        truncated: false,
      }),
    ),
  );
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!;
  await act(async () => button("旧 8").click());
  const input = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "检查边界");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { button, refresh, host, close: () => act(() => root.unmount()) };
}
it("keeps text after failure, retries with the same command id and never sends source text", async () => {
  const ui = await fixture();
  try {
    steer.mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce({});
    await act(async () => ui.button("发回").click());
    expect(ui.host.querySelector("textarea")?.value).toBe("检查边界");
    await act(async () => {
      ui.button("发回").click();
      ui.button("发回").click();
    });
    expect(steer).toHaveBeenCalledTimes(2);
    expect(steer.mock.calls[0]).toEqual(steer.mock.calls[1]);
    expect(steer.mock.calls[0]?.slice(0, 3)).toEqual(["m", 7, '差异批注 "a.ts" · 旧第 8 行 · 回合 r\n检查边界']);
    expect(ui.refresh).toHaveBeenCalledTimes(1);
  } finally {
    await ui.close();
  }
});
it.each([false, true])("requires confirmation and preserves the recovery permission mode %s", async (normal) => {
  request.mockClear();
  const confirm = () => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(b => b.textContent === "确认发送")!;
  const ui = await fixture({ status: "interrupted", recovery: { runId: "r", normal } });
  try {
    await act(async () => ui.button("发回").click());
    expect(document.activeElement?.textContent).toBe("取消");
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"})); });
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(request).not.toHaveBeenCalled();
    await act(async () => ui.button("发回").click());
    await act(async () => confirm().click());
    expect(request).toHaveBeenCalledWith(
      "/missions/m/resume",
      expect.objectContaining({
        body: expect.objectContaining({
          expectedRevision: 7,
          confirmed: true,
          normalPermissions: normal,
          message: expect.stringContaining("检查边界"),
        }),
      }),
    );
  } finally {
    await ui.close();
  }
});

it("blocks sending to an interrupted mission with an unresolved control",async()=>{
  request.mockClear();
  const ui = await fixture({status:"interrupted", recovery:{blocked:"等待控制结果",runId:"r"}});
  try {
    expect(ui.button("发回").disabled).toBe(true);
    expect(ui.host.textContent).toContain("等待控制结果");
    expect(request).not.toHaveBeenCalled();
  } finally { await ui.close(); }
});
