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
