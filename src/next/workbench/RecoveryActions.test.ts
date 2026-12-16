// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect,it,vi } from "vitest";
import { type Mission, RESUME_MESSAGE } from "../../../packages/contracts/mission.ts";
import { RecoveryActions } from "./RecoveryActions.tsx";

const request = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("../../../packages/client-runtime/http.ts",()=>({apiClient:()=>({request}),useAuth:()=>({session:{scope:"owner"}})}));

it("requires explicit confirmation, hides unsafe continuation and warns before a fresh run", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const show = (blocked?:string) => act(async () => root.render(h(RecoveryActions,{
    mission:{id:"m",status:"interrupted",revision:3,prompt:"old",recovery:{runId:"r",blocked}} as Mission,
    refresh:()=>{},
  })));
  const click = (label:string) => act(async () => [...host.querySelectorAll("button")].find(b=>b.textContent===label)!.click());
  try {
    await show();
    await click("继续");
    expect(request).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")!.value).toBe(RESUME_MESSAGE);
    await click("确认继续");
    expect(request).toHaveBeenCalledWith("/missions/m/resume",expect.objectContaining({body:expect.objectContaining({message:RESUME_MESSAGE,confirmed:true})}));
    await show("没有原生会话游标");
    expect([...host.querySelectorAll("button")].some(b=>b.textContent==="继续")).toBe(false);
    await click("从头重来");
    expect(host.textContent).toContain("可能重复已经产生的副作用");
    expect(request).toHaveBeenCalledTimes(1);
    await click("确认从头重来");
    expect(request).toHaveBeenLastCalledWith("/missions/m/resume",expect.objectContaining({body:expect.objectContaining({restart:true,confirmed:true})}));
    await click("放弃");
    await click("确认放弃");
    expect(request).toHaveBeenLastCalledWith("/missions/m/reconcile",expect.objectContaining({body:expect.objectContaining({action:"abandon",confirmed:true})}));
  } finally { await act(async()=>root.unmount());host.remove(); }
});

it("requires new text and shows the normal-permission warning after inspection",async () => {
  request.mockClear();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const click = (label:string) => act(async () => [...host.querySelectorAll("button")].find(b=>b.textContent===label)!.click());
  try {
    await act(async () => root.render(h(RecoveryActions,{mission:{id:"m",status:"succeeded",revision:7,prompt:"old",recovery:{runId:"r",normal:true}} as Mission,refresh:()=>{}})));
    expect(host.textContent).not.toContain("从头重来");
    await click("继续");
    expect(host.textContent).toContain("这次续接会恢复正常权限");
    const input = host.querySelector("textarea")!;
    expect(input.value).toBe("");
    await click("确认继续");
    expect(request).not.toHaveBeenCalled();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,"update the file");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await click("确认继续");
    expect(request).toHaveBeenCalledWith("/missions/m/resume",expect.objectContaining({body:expect.objectContaining({
      normalPermissions:true,confirmed:true,message:"update the file",
    })}));
  } finally { await act(async()=>root.unmount());host.remove(); }
});
