// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ReviewPanel } from "./ReviewPanel.tsx";

const request = vi.hoisted(() => vi.fn());
vi.mock("../../../packages/client-runtime/api.ts", () => ({ apiClient: () => ({ request }) }));
vi.mock("../../components/CodeBlock.tsx", () => ({CodeBlock: ({code,lang}:{code:string;lang:string}) => h("pre",{"data-lang":lang},code)}));

it("hides non-Git review and ignores a late branch patch after switching to turn review", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (workspace:string) => act(async () => root.render(h(ReviewPanel,{key:workspace, workspace, runs:["r"]})));
  const choose = (value:string) => act(async () => {
    const select = host.querySelector<HTMLSelectElement>(".wb-review select")!;
    select.value = value;
    select.dispatchEvent(new Event("change",{bubbles:true}));
  });
  const click = (text:string) => act(async () => [...host.querySelectorAll("button")].find(b => b.textContent?.includes(text))!.click());
  const late = Promise.withResolvers<unknown>();
  const files = [{name:"a&b",status:"M"}];
  request.mockImplementation(async (url:string) => {
    if (url.endsWith("review")) return {git:!url.includes("plain"),branches:["refs/heads/main"]};
    if (url.includes("file=") && url.includes("/branch")) return late.promise;
    return {files,patch:url.includes("file=") ? "+turn" : ""};
  });
  try {
    await render("plain");
    expect(host.querySelector("details")).toBeNull();
    await render("git");
    await choose("refs/heads/main");
    await click("a&b");
    await click("单个回合");
    await choose("r");
    await click("a&b");
    expect(request).toHaveBeenCalledWith("/workspaces/git/review/turn/r?file=a%26b");
    await act(async () => late.resolve({files,patch:"+stale"}));
    expect(host.textContent).toContain("+turn");
    expect(host.textContent).not.toContain("+stale");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("loads GitHub only on request and removes a resolved review from attention",async()=>{
  const {ReviewProvider}=await import("./WorkspaceDetails");
  const {AdeSidebar}=await import("./AdeSidebar");
  const host=document.createElement("div");
  const root=createRoot(host);
  const local={branch:"topic",head:"abc",changes:[{name:"a.ts",status:" M"}],total:1,commits:[{sha:"abc",subject:"example"}]};
  const pull={number:4,title:"Review this",requested:true,sha:"other",checks:[{name:"test",state:"PENDING"}]};
  const mission={id:"m",title:"task",status:"succeeded",workspaceId:"w",environment:{id:"env",label:"local"}} as const;
  const open=vi.fn();
  request.mockReset().mockImplementation(async(path:string)=>{
    if(path==="/workspaces")return {workspaces:[]};
    if(path.endsWith("/review"))return {git:true,branches:[]};
    return local;
  });
  const query=()=>act(async()=>[...host.querySelectorAll("button")].find(b=>b.textContent==="查询 GitHub")!.click());
  try {
    await act(async()=>root.render(h(ReviewProvider,{enabled:true,children:[
      h(AdeSidebar,{key:"side",missions:[mission as unknown as import("../../../packages/contracts/mission").Mission],onOpenMission:open}),
      h(ReviewPanel,{key:"detail",workspace:"w",runs:[]}),
    ]})));
    expect(host.textContent).toContain("需要我 · 0");
    expect(host.textContent).toContain("a.ts");
    expect(host.textContent).toContain("example");
    expect(request.mock.calls.every(([path])=>!path.includes("remote"))).toBe(true);
    request.mockResolvedValueOnce({...local,repo:"fixture/project",pulls:[pull]});
    await query();
    expect(host.textContent).toContain("需要我 · 1");
    expect(host.textContent).toContain("与本地提交不同");
    expect(host.textContent).toContain("PENDING");
    await act(async()=>[...host.querySelectorAll("button")].find(b=>b.textContent?.includes("待我审查"))!.click());
    expect(open).toHaveBeenCalledWith("m");
    request.mockResolvedValueOnce({...local,repo:"fixture/project",pulls:[]});
    await query();
    expect(host.textContent).toContain("需要我 · 0");
    expect(host.textContent).not.toContain("PENDING");
  }finally{await act(()=>root.unmount())}
});
