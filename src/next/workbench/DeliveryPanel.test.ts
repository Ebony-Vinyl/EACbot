// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DeliveryPanel } from "./DeliveryPanel.tsx";

const request = vi.hoisted(() => vi.fn());
vi.mock("../../../packages/client-runtime/api.ts", () => ({apiClient:() => ({request})}));

it("shows destination and changes before a separate owner confirmation and clears cancelled previews",async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const click = (label:string) => act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === label)!.click());
  request.mockImplementation(async (url:string) => url.endsWith("/preview") ?
    {confirmation:"one-use",target:"fixture",branch:"topic",head:"abc",base:"primary",summary:"1 file changed"} : {result:"abc"});
  try {
    await act(async () => root.render(h(DeliveryPanel,{workspace:"ws"})));
    const select = host.querySelector("select")!;
    await act(async () => {select.value="push";select.dispatchEvent(new Event("change",{bubbles:true}));});
    expect(request).not.toHaveBeenCalled();
    await click("预览推送分支");
    expect(host.textContent).toContain("fixture");
    expect(host.textContent).toContain("topic");
    expect(host.textContent).toContain("1 file changed");
    await click("取消");
    expect(request).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("确认推送分支");
    await click("预览推送分支");
    await click("确认推送分支");
    expect(request).toHaveBeenLastCalledWith("/workspaces/ws/delivery/confirm",{method:"POST",body:{confirmation:"one-use"}});
    expect(host.textContent).toContain("推送分支成功");
  } finally {await act(async () => root.unmount()); host.remove();}
});
