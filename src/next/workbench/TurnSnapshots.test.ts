// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TurnSnapshots } from "./TurnSnapshots.tsx";

const request = vi.hoisted(() => vi.fn());
vi.mock("../../../packages/client-runtime/api.ts", () => ({ apiClient: () => ({ request }) }));

it("requires selection and confirmation, labels concurrent edits and disables conflicts", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  request.mockResolvedValue({state:"ready", confirmation:"abc", files:[
    {name:"manual",current:"new",target:"old"}, {name:"late",conflict:true},
  ]});
  try {
    await act(async () => root.render(createElement(TurnSnapshots, {runs:["run1"]})));
    const select = host.querySelector("select")!;
    await act(async () => { select.value = "run1"; select.dispatchEvent(new Event("change", {bubbles:true})); });
    expect(host.textContent).toContain("你本人和其他任务");
    const inputs = host.querySelectorAll("input");
    expect(inputs[0]!.checked).toBe(false);
    expect(inputs[1]!.disabled).toBe(true);
    const button = host.querySelectorAll("button")[1]!;
    expect(button.disabled).toBe(true);
    await act(async () => inputs[0]!.click());
    expect(button.disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(inputs[2], "abc");
      inputs[2]!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(request).toHaveBeenCalledWith("/snapshots/run1", {method:"POST",body:{confirmation:"abc",paths:["manual"],undo:false}});
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
