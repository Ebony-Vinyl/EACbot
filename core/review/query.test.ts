import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createFixture } from "../missions/fixture.ts";
import { createHttpFixture } from "../http/testing/fixture.ts";
import { Workspaces } from "../workspaces/service.ts";
import { git } from "../workspaces/git.ts";
import { Shadow, type Image } from "../snapshots/shadow.ts";
import { branchDiff, turnDiff } from "./query.ts";

it("separates committed branch changes from immutable turn images on the owner API", async () => {
  const f = createFixture();
  const db = f.runtime.contextValue.db;
  const workspaces = new Workspaces(db, join(f.dir, "managed"));
  const api = await createHttpFixture({workspaces,snapshots:f.runtime.snapshots});
  try {
    const root = join(f.dir, "repo");
    await mkdir(root);
    await git(root, "init", "-b", "main");
    await git(root, "config", "user.email", "test@example.invalid");
    await git(root, "config", "user.name", "fixture");
    await git(root, "config", "commit.gpgsign", "false");
    const file = "a [1]&文";
    const write = (s:string) => writeFile(join(root,file), s);
    const commit = async () => { await git(root,"add","."); await git(root,"commit","-m","fixture"); };
    await write("base\n");
    await commit();
    await git(root, "switch", "-c", "topic");
    await write("committed\n");
    await commit();
    const {workspaceId:id} = await workspaces.register(root,"local");
    const token = api.session("owner").token;
    const path = "/api/v1/workspaces/" + id + "/review";
    const request = (suffix:string) => api.request(path + suffix,{token});
    expect((await api.request(path,{token:api.session("device").token})).status).toBe(403);
    expect(await (await request("")).json()).toMatchObject({git:true,branches:["refs/heads/main","refs/heads/topic"]});
    const dir = String(workspaces.list()[0]!.directory);
    const shadow = new Shadow(join(f.dir,"turn-snapshots"),id,dir);
    await shadow.capture("run","before");
    await write("during\n");
    await shadow.capture("run","after");
    db.prepare("INSERT INTO snapshot_outbox(run,workspace,root,state) VALUES (?,?,?,'ready')").run("run",id,dir);
    await write("later\n");
    const param = "file=" + encodeURIComponent(file);
    const branch = "/branch?base=refs%2Fheads%2Fmain";
    const diff = await (await request(branch + "&" + param)).json() as {patch:string};
    expect(diff.patch).toContain("-base\n+committed");
    expect(diff.patch).not.toContain("later");
    const turn = await (await request("/turn/run?" + param)).json() as {patch:string};
    expect(turn.patch).toContain("-committed\n+during");
    expect(turn.patch).not.toContain("later");
    expect((await request(branch + "&file=..%2Foutside")).status).toBe(409);
    expect((await request("/branch?base=--help")).status).toBe(409);
    expect((await request("/turn/unknown")).status).toBe(409);
    const folder = await workspaces.register(f.dir,"local",true);
    const plain = "/api/v1/workspaces/" + folder.workspaceId + "/review";
    expect(await (await api.request(plain,{token})).json()).toEqual({git:false});
    expect((await api.request(plain + "/turn/run",{token})).status).toBe(400);
  } finally { await api.close(); f.close(); }
});

it("reports additions, deletions, binary and truncated patches without exposing blocked files", async () => {
  const entry = (value:string) => ({mode:420,bytes:Buffer.from(value).toString("base64")});
  const a: Image = new Map([["gone",entry("old")],["nested",{mode:-1,bytes:""}]]);
  const b: Image = new Map([["binary",entry("\0test")],["large",entry("a".repeat(300000))],["nested/key",entry("secret")]]);
  const result = await turnDiff(a,b,"binary");
  expect(result.files.map(f => f.status)).toEqual(["A","D","A"]);
  expect(result.patch).not.toContain("\0test");
  expect((await turnDiff(a,b,"large")).truncated).toBe(true);
  await expect(turnDiff(a,b,"nested/key")).rejects.toThrow();
});

it("compares a linked worktree against the merge base after the base branch advanced", async () => {
  const f = createFixture();
  try {
    const root = await realpath(f.dir);
    const linked = join(root, "linked");
    const repo = join(root, "main");
    await mkdir(repo);
    await git(repo, "init", "-b", "main");
    const commit = (cwd:string) => git(cwd, "-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "fixture");
    await commit(repo);
    const ancestor = await git(repo,"rev-parse","HEAD");
    await git(repo,"worktree","add","-b","topic",linked);
    await writeFile(join(repo,"base-only"),"main");
    await git(repo,"add",".");
    await commit(repo);
    await writeFile(join(linked,"topic-only"),"topic");
    await git(linked,"add",".");
    await commit(linked);
    const result = await branchDiff(linked,"refs/heads/main");
    expect(result.ancestor).toBe(ancestor);
    expect(result.files).toEqual([{name:"topic-only",status:"A"}]);
  } finally { f.close(); }
});
