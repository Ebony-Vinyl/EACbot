import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { git } from "../workspaces/git.ts";
import { Delivery, type Action } from "./service.ts";
import { Workspaces } from "../workspaces/service.ts";
import { openDatabase } from "../missions/db.ts";
import { createHttpFixture } from "../http/testing/fixture.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir,{recursive:true,force:true});
});
async function setup() {
  const dir = await realpath(await mkdtemp(join(tmpdir(),"eac-delivery-")));
  dirs.push(dir);
  const root = join(dir,"repo");
  const remote = join(dir,"remote.git");
  await git(dir,"init","--bare","-b","primary",remote);
  await git(dir,"init","-b","primary",root);
  await git(root,"config","user.name","Fixture");
  await git(root,"config","user.email","fixture@example.invalid");
  await git(root,"config","commit.gpgsign","false");
  await git(root,"remote","add","origin",remote);
  expect(await git(root,"remote","get-url","--push","--all","origin")).toBe(remote);
  await git(root,"commit","--allow-empty","-m","base");
  await git(root,"push",remote,"HEAD:refs/heads/primary");
  await git(root,"switch","-c","topic");
  const gh = vi.fn(async (_cwd:string,args:string[]): Promise<string> => args[1] === "list" ? "[]" : "https://github.com/fixture/project/pull/7");
  const delivery = new Delivery(gh, target => {
    if (target !== remote) throw Error("unexpected test remote");
    return "fixture/project";
  });
  const stage = async (text:string) => {
    await writeFile(join(root,"hello"),text);
    await git(root,"add","hello");
  };
  const preview = (action:Action) => delivery.preview(root,"owner",{action,title:"测试提交",body:"测试说明"});
  const confirm = (key:string) => delivery.confirm(root,"owner",key);
  return {dir,root,remote,delivery,gh,stage,preview,confirm};
}

it("pins staged content, confirms each push and calls only the simulated PR client", async () => {
  const {root,remote,delivery,gh,stage,preview,confirm} = await setup();
  await stage("first");
  const stale = await preview("commit");
  await stage("second");
  await expect(confirm(stale.confirmation)).rejects.toThrow("变化");
  const commit = await preview("commit");
  await expect(delivery.confirm(root,"different",commit.confirmation)).rejects.toThrow("失效");
  await writeFile(join(root,"hello"),"not staged");
  const { result } = await confirm(commit.confirmation);
  expect(await git(root,"show","HEAD:hello")).toBe("second");
  await expect(confirm(commit.confirmation)).rejects.toThrow("失效");
  await expect(preview("pr")).rejects.toThrow("先推送");
  const push = await preview("push");
  expect(push).toMatchObject({target:remote,branch:"topic",base:"primary",head:result});
  expect(push.summary).toContain("hello");
  expect(await git(remote,"branch","--list","topic")).toBe("");
  await confirm(push.confirmation);
  expect(await git(remote,"rev-parse","topic")).toBe(result);
  const pr = await preview("pr");
  expect(gh.mock.calls.some(([,args]) => args[1] === "create")).toBe(false);
  expect((await confirm(pr.confirmation)).result).toContain("/pull/7");
  expect(gh.mock.calls.at(-1)?.[1]).toEqual(["pr","create","--repo","fixture/project","--head","topic","--base","primary","--title","测试提交","--body","测试说明"]);
});

it("refuses protected branches, remote changes and divergent updates",async () => {
  const {root,remote,stage,preview,confirm} = await setup();
  for (const branch of ["main","master","trunk"]) {
    await git(root,"branch","-m",branch);
    await expect(preview("push")).rejects.toThrow("受保护");
  }
  await git(root,"switch","primary");
  await expect(preview("push")).rejects.toThrow("默认分支");
  await git(root,"switch","-c","work");
  await stage("new");
  await confirm((await preview("commit")).confirmation);
  const push = await preview("push");
  await git(root,"remote","set-url","origin",remote + "-moved");
  await expect(confirm(push.confirmation)).rejects.toThrow();
  await git(root,"remote","set-url","origin",remote);
  await confirm((await preview("push")).confirmation);
  await git(root,"switch","-c","other","primary");
  await git(root,"branch","-D","work");
  await git(root,"branch","-m","work");
  await stage("other");
  await confirm((await preview("commit")).confirmation);
  await expect(preview("push")).rejects.toThrow("非快进");
});

it("restricts delivery to owners and rejects remote, force and credential overrides", async () => {
  const {root,dir,stage} = await setup();
  const db = openDatabase(join(dir,"data.db"));
  const workspaces = new Workspaces(db,join(dir,"managed"));
  const ws = await workspaces.register(root,"local");
  const api = await createHttpFixture({workspaces});
  try {
    const owner = api.session("owner").token;
    const device = api.session("device").token;
    const post = (token:string,step:string,body:object) => api.request("/api/v1/workspaces/" + ws.workspaceId + "/delivery/" + step,{
      token,method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
    });
    const input = {action:"commit",title:"测试",body:""};
    await stage("hello");
    const url = "/api/v1/workspaces/" + ws.workspaceId + "/delivery/details";
    expect((await api.request(url, {token:device})).status).toBe(403);
    expect((await api.request(url, {token:owner})).status).toBe(200);
    expect((await post(device,"preview",input)).status).toBe(403);
    for (const extra of [{force:true},{remote:"another"},{token:"fake"}]) expect((await post(owner,"preview",{...input,...extra})).status).toBe(400);
    const {confirmation} = await (await post(owner,"preview",input)).json() as {confirmation:string};
    expect((await post(device,"confirm",{confirmation})).status).toBe(403);
    expect((await post(owner,"confirm",{confirmation})).status).toBe(200);
    expect((await post(owner,"confirm",{confirmation})).status).toBe(409);
    expect((await post(owner,"preview",{...input,action:"push"})).status).toBe(409);
  } finally { await api.close(); db.close(); }
});

it("revalidates the remote default and refuses duplicate PRs or a stale branch tip", async () => {
  const {stage,root,remote,preview,confirm,gh} = await setup();
  await stage("one");
  await confirm((await preview("commit")).confirmation);
  const stale = await preview("push");
  await stage("two");
  await confirm((await preview("commit")).confirmation);
  await expect(confirm(stale.confirmation)).rejects.toThrow("失效");
  await confirm((await preview("push")).confirmation);
  gh.mockResolvedValueOnce('[{"number":42}]');
  await expect(preview("pr")).rejects.toThrow("已有");
  const pr = await preview("pr");
  await git(remote,"symbolic-ref","HEAD","refs/heads/topic");
  await expect(confirm(pr.confirmation)).rejects.toThrow("默认分支");
  expect(gh.mock.calls.some(([,args]) => args[1] === "create")).toBe(false);
  expect(await git(root,"remote","get-url","origin")).toBe(remote);
});

it("keeps local reads offline and identifies only personal review requests on this repository branch",async()=>{
  const {root,gh,delivery,stage}=await setup();
  await stage("example");
  expect(await delivery.details(root,false)).toMatchObject({branch:"topic",changes:[{name:"hello",status:"A "}],commits:[{subject:"base"}]});
  expect(gh).not.toHaveBeenCalled();
  const pull={number:12,title:"Topic",headRefName:"topic",headRefOid:"abcd",isCrossRepository:false,reviewRequests:[{login:"Alice"}],statusCheckRollup:[{name:"build",conclusion:"SUCCESS"},{context:"legacy",state:"PENDING"}]};
  gh.mockResolvedValueOnce("alice").mockResolvedValueOnce(JSON.stringify([pull,{...pull,isCrossRepository:true},{...pull,headRefName:"else"},{...pull,number:13,reviewRequests:[{login:"Bob"}],statusCheckRollup:null}]));
  expect(await delivery.details(root,true)).toMatchObject({pulls:[{number:12,requested:true,checks:[{name:"build",state:"SUCCESS"},{name:"legacy",state:"PENDING"}]},{number:13,requested:false,checks:[]}]});
  expect(gh.mock.calls[1]?.[1]).toContain("--head=topic");
  expect(await git(root,"diff","--cached","--name-only")).toBe("hello");
});
