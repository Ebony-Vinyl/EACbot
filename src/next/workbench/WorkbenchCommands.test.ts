// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { shortcut, shortcuts } from "./workbench-commands";
import { ApprovalQueue } from "./ApprovalQueue";
const request = vi.hoisted(() => vi.fn());
vi.mock("../../../packages/client-runtime/api", () => ({ apiClient: () => ({ request }) }));
it("routes shortcuts without taking key events from the editor or terminal", () => {
  for (const [id, [, letter]] of Object.entries(shortcuts)) {
    const key = { code: "Key" + letter, altKey: true, shiftKey: true };
    expect(shortcut(new KeyboardEvent("keydown", key))).toBe(id);
    expect(shortcut(new KeyboardEvent("keydown", { ...key, repeat: true }))).toBeUndefined();
    expect(shortcut(new KeyboardEvent("keydown", { ...key, ctrlKey: true }))).toBeUndefined();
    const input = document.createElement("textarea");
    input.onkeydown = (e) => {
      expect(shortcut(e)).toBeUndefined();
    };
    input.dispatchEvent(new KeyboardEvent("keydown", key));
  }
});
it.each([
  ["approval", "允许一次", "allow"],
  ["approval", "拒绝", "deny"],
  ["question", "选项一", "answer"],
] as const)("sends %s only after %s with exact request identity", async (kind, label, decision) => {
  const row = {
    missionId: "m",
    approvalId: "a",
    runId: "r",
    requestId: "q",
    revision: 3,
    approvalRevision: 5,
    kind,
    title: "审批",
    summary: "详情",
    choices: ["选项一"],
  };
  request
    .mockReset()
    .mockResolvedValueOnce({ approvals: [row] })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ approvals: [] });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(h(ApprovalQueue, { missions: [], refresh: vi.fn() })));
    expect(request).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain(kind === "question" ? "允许一次" : "选项一");
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
    await act(async () => {
      button.click();
      button.click();
    });
    expect(request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
    expect(request.mock.calls[1]).toEqual([
      "/missions/m/approvals/a/resolve",
      {
        method: "POST",
        body: {
          commandId: expect.any(String),
          expectedRevision: 3,
          runId: "r",
          requestId: "q",
          expectedApprovalRevision: 5,
          decision,
          ...(kind === "question" ? { answer: label } : {}),
        },
      },
    ]);
    expect(host.textContent).toContain("暂无待处理请求");
  } finally {
    await act(() => root.unmount());
  }
});
