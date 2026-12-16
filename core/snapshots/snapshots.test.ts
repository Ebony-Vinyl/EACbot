import { createHttpFixture } from "../http/testing/fixture.ts";
import { Snapshots } from "./outbox.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createFixture, environment, type Fixture } from "../missions/fixture.ts";
import { Workspaces } from "../workspaces/service.ts";
import { Shadow } from "./shadow.ts";
import { preview, restore } from "./rollback.ts";

let f: Fixture;
afterEach(() => f.close());

function setup() {
  f = createFixture();
  const root = join(realpathSync(f.dir), "project");
  mkdirSync(root);
  execFileSync("git", ["init", "-q", root]);
  const shadow = new Shadow(join(f.dir, "shadow"), "ws", root);
  const write = (name: string, text: string) => writeFileSync(join(root, name), text);
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  return { root, shadow, write, read };
}

it("restores selected additions, edits and deletions, then undoes without touching concurrent edits", async () => {
  const { root, shadow, write, read } = setup();
  write("a", "one");
  write("b", "gone");
  write("user", "old");
  await shadow.capture("r", "before");
  write("a", "two");
  write("user", "manual");
  unlinkSync(join(root, "b"));
  write("c", "added");
  await shadow.capture("r", "after");
  const view = preview(shadow, "r");
  expect(view.files.map(x => x.name)).toEqual(["a", "b", "c", "user"]);
  expect(() => restore(shadow, "r", ["a"], "wrong")).toThrow();
  restore(shadow, "r", ["a", "b", "c"], view.confirmation);
  expect([read("a"), read("b"), read("user"), existsSync(join(root, "c"))]).toEqual(["one", "gone", "manual", false]);
  restore(shadow, "r", ["a", "b", "c"], preview(shadow, "r", true).confirmation, true);
  expect([read("a"), existsSync(join(root, "b")), read("c")]).toEqual(["two", false, "added"]);
  expect(existsSync(join(root, ".git", "index"))).toBe(false);
});

it("rejects later edits, re-created paths, ignored files, symlinks and nested repositories", async () => {
  const { root, shadow, write, read } = setup();
  expect(() => new Shadow(join(f.dir, "shadow"), "invalid", join(root, ".git"))).toThrow();
  write(".gitignore", "ignored\n");
  mkdirSync(join(root, "sub"));
  mkdirSync(join(root, ".eacbot-secrets"));
  const names = ["a", "b", "gone", "link", "sub/file", "ignored", ".eacbot-secrets/key"];
  for (const name of names) write(name, "one");
  await shadow.capture("r", "before");
  for (const name of names) write(name, "two");
  unlinkSync(join(root, "gone"));
  await shadow.capture("r", "after");
  write("gone", "recreated");
  write("a", "later");
  write(".gitignore", "ignored\nb\n");
  unlinkSync(join(root, "link"));
  symlinkSync("a", join(root, "link"));
  mkdirSync(join(root, "sub/.git"));
  const view = preview(shadow, "r");
  for (const name of [...names, ".git/config"]) expect(() => restore(shadow, "r", [name], view.confirmation)).toThrow();
  expect(read("a")).toBe("later");
});

it("compensates the first write when a later file changes", async () => {
  const { shadow, write, read } = setup();
  for (const side of ["before", "after"]) {
    for (const name of ["a", "b"]) write(name, side);
    await shadow.capture("r", side);
  }
  const original = shadow.save.bind(shadow);
  vi.spyOn(shadow, "save").mockImplementation((...args) => {
    const result = original(...args);
    write("b", "later");
    return result;
  });
  expect(() => restore(shadow, "r", ["a", "b"], preview(shadow, "r").confirmation)).toThrow(/失败：b/);
  expect([read("a"), read("b")]).toEqual(["after", "later"]);
});

it("drains committed completions and locks overlapping and active workspaces", async () => {
  const { root, write } = setup();
  const { runtime } = f;
  const db = runtime.contextValue.db;
  const ws = await new Workspaces(db, join(f.dir, "storage")).register(root, "env-1", true);
  const create = async (id: string) => {
    const result = await runtime.execute({ type: "mission.create", commandId: id, title: id, prompt: id, agent: "codex", environment: environment({kind:"local"}), workspaceId: ws.workspaceId });
    return runtime.store.latestRun(result.missionId)!.id;
  };
  const finish = async (run: string) => {
    db.prepare("UPDATE runs SET status='completed' WHERE id=?").run(run);
    expect(runtime.snapshots.view(run).state).toBe("pending");
    runtime.snapshots.schedule();
    await vi.waitFor(() => expect(runtime.snapshots.view(run).state).toBe("ready"));
  };
  write("a", "one");
  const first = await create("first");
  write("a", "two");
  await finish(first);
  expect(runtime.snapshots.view(first)).toMatchObject({readonly:false,files:[{name:"a"}]});
  const api = await createHttpFixture({ snapshots: runtime.snapshots });
  try {
    const path = "/api/v1/snapshots/" + first;
    const token = api.session("owner").token;
    const device = api.session("device").token;
    expect((await api.request(path, { token: device })).status).toBe(403);
    const view = await (await api.request(path, { token })).json() as {confirmation:string};
    const apply = (key: string, confirmation: string, undo = false) => api.request(path, {
      method: "POST", token: key, headers: {"content-type": "application/json"},
      body: JSON.stringify({ paths: ["a"], confirmation, undo }),
    });
    expect((await apply(device, view.confirmation)).status).toBe(403);
    expect((await apply(token, view.confirmation)).status).toBe(200);
    const backup = await (await api.request(path, { token })).json() as {confirmation:string};
    expect((await apply(token, backup.confirmation, true)).status).toBe(200);
  } finally { await api.close(); }
  const second = await create("second");
  expect(runtime.snapshots.view(first)).toMatchObject({readonly:true});
  const third = await create("third");
  await finish(second);
  await finish(third);
  for (const id of [second, third]) expect(runtime.snapshots.view(id)).toMatchObject({readonly:true});
});

it("never classifies formerly ignored files as new additions", async () => {
  const { shadow, write } = setup();
  write(".gitignore", "private\n");
  write("private", "original");
  await shadow.capture("r", "before");
  write(".gitignore", "");
  await shadow.capture("r", "after");
  expect(preview(shadow, "r").files.map(file => file.name)).not.toContain("private");
});

it("keeps completed refs across restart and expires the oldest of 31 finished runs", async () => {
  const { root, write } = setup();
  const db = f.runtime.contextValue.db;
  const ws = await new Workspaces(db, join(f.dir, "storage")).register(root, "env-1", true);
  const { snapshots } = f.runtime;
  const storage = join(f.dir, "turn-snapshots");
  const shadow = new Shadow(storage, ws.workspaceId, root);
  const insert = db.prepare("INSERT INTO snapshot_outbox(run, workspace, root, state) VALUES (?, ?, ?, ?)");
  insert.run("old", ws.workspaceId, root, "ready");
  shadow.save("old", "before", new Map());
  for (let n = 0; n < 29; n++) insert.run("f" + n, ws.workspaceId, root, "ready");
  write("test", "initial");
  await snapshots.begin("last", ws.workspaceId, root);
  write("test", "final");
  db.exec("UPDATE snapshot_outbox SET state='pending' WHERE run='last'");
  snapshots.schedule();
  await vi.waitFor(() => expect(snapshots.view("old").state).toBe("expired"));
  expect(() => shadow.read("old", "before")).toThrow();
  insert.run("interrupted", ws.workspaceId, root, "pending");
  snapshots.close();
  const reopened = new Snapshots(db, join(f.dir, "missions.db"));
  expect(reopened.view("interrupted").state).toBe("missing");
  expect(reopened.view("last")).toMatchObject({ files: [{ name: "test", current: "final" }] });
  reopened.close();
});

it("recognizes an incomplete rollback on restart, skips untouched files and protects later edits", async () => {
  const { root, write, read } = setup();
  const db = f.runtime.contextValue.db;
  const ws = await new Workspaces(db, join(f.dir,"managed")).register(root,"env-1",true);
  const shadow = new Shadow(join(f.dir,"turn-snapshots"),ws.workspaceId,root);
  for (const side of ["before","after"]) {
    write("a",side); write("b",side);
    await shadow.capture("r",side);
  }
  db.prepare("INSERT INTO snapshot_outbox(run,workspace,root,state) VALUES (?,?,?,'ready')").run("r",ws.workspaceId,root);
  shadow.save("r","backup",shadow.read("r","after"));
  write("a","before");
  f.runtime.snapshots.close();
  const restarted = new Snapshots(db,join(f.dir,"missions.db"));
  const view = restarted.view("r");
  expect(view).toMatchObject({recovery:true,files:[{name:"a",conflict:false}]});
  if (!("confirmation" in view)) throw Error("missing confirmation");
  write("a","external");
  expect(() => restarted.apply("r",["a"],view.confirmation,false,true)).toThrow();
  expect(read("a")).toBe("external");
  write("a","before");
  restarted.apply("r",["a"],view.confirmation,false,true);
  expect([read("a"),read("b")]).toEqual(["after","after"]);
  expect(restarted.view("r")).not.toHaveProperty("recovery");
  const perform = (undo:boolean) => {
    const next = restarted.view("r");
    if (!("confirmation" in next)) throw Error("missing preview");
    restarted.apply("r",["a","b"],next.confirmation,undo);
  };
  perform(false);
  perform(true);
  restarted.close();
  const again = new Snapshots(db,join(f.dir,"missions.db"));
  expect(again.view("r")).not.toHaveProperty("recovery");
  again.close();
});
