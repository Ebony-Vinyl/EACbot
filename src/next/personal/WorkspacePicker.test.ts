// @vitest-environment happy-dom
import { createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { WorkspacePicker } from "./WorkspacePicker";

const request = vi.hoisted(() => vi.fn());
vi.mock("../../../packages/client-runtime/http", () => ({ apiClient: () => ({ request }) }));

it("shows ignored-file loss before requesting removal and filters other environments", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function View() {
    const [selected, set] = useState("a");
    return createElement(WorkspacePicker, { environmentId: "local", selected, change: set });
  }
  const workspaces = [
    { workspaceId: "a", environmentId: "local", branch: "feature", kind: "worktree" },
    { workspaceId: "b", environmentId: "remote", branch: "other", kind: "worktree" },
  ];
  request.mockResolvedValueOnce({ workspaces }).mockResolvedValueOnce({ changed: [" M file"], unpushed: 2, atRisk: [".env"], confirmation: "reviewed" })
    .mockResolvedValueOnce({ removed: true }).mockResolvedValueOnce({ workspaces: [] });
  const click = (label: string) => flushSync(() => Array.from(host.querySelectorAll("button")).find(button => button.textContent === label)!.click());
  try {
    flushSync(() => root.render(createElement(View)));
    host.querySelector("details")!.open = true;
    await vi.waitFor(() => expect(host.textContent).toContain("feature"));
    expect(host.textContent).not.toContain("other");
    click("预览删除影响");
    await vi.waitFor(() => expect(host.textContent).toContain(".env"));
    expect(host.textContent).toContain("未推送提交 2");
    expect(request).toHaveBeenCalledTimes(2);
    click("确认删除工作区");
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("/workspaces/a/remove", { method: "POST", body: { confirmation: "reviewed" } }));
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});
