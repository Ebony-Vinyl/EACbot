import { createHttpFixture } from "../http/testing/fixture.ts";
import { afterEach, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { openDatabase } from "../missions/db.ts";
import { Workspaces } from "./service.ts";
import { baseCommit, git } from "./git.ts";
import { protect } from "./removal.ts";
import { copyIncluded } from "./files.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ade-worktree-")));
  const root = join(dir, "main");
  const managed = join(dir, "managed");
  const db = openDatabase(join(dir, "test.db"));
  cleanup.push(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  await mkdir(root);
  await git(root, "init", "-b", "main");
  await git(root, "config", "user.email", "fixture@example.invalid");
  await git(root, "config", "user.name", "fixture");
  await git(root, "config", "commit.gpgsign", "false");
  await writeFile(join(root, ".gitignore"), ".env\ncache/\nlink\n");
  await writeFile(join(root, ".worktreeinclude"), ".env\ncache/\nnot-ignored\n");
  await writeFile(join(root, "hello"), "main");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "initial");
  await writeFile(join(root, ".env"), "fixture");
  await writeFile(join(root, "not-ignored"), "untracked");
  const service = new Workspaces(db, managed);
  const project = await service.register(root, "local");
  const create = async (name = "task", base?: string) => {
    const { id } = service.start(project.projectId, name, base);
    for (let i = 0; i < 500; i++) {
      const job = service.status(id);
      if (["ready", "approval", "failed"].includes(job.step)) return { ...job, path: join(managed, id) };
      await wait(10);
    }
    throw new Error("timeout");
  };
  return { dir, db, root, managed, service, project, create };
}

it("protects the main checkout, ancestors, filesystem root, home, managed root and outside paths", async () => {
  const { dir, root, managed, service, project } = await fixture();
  const home = join(managed, "home");
  for (const path of [root, dir, parse(dir).root, home, managed, join(dir, "other")]) {
    expect(() => protect(root, path, managed, home)).toThrow();
  }
  expect(() => protect(root, root, dir, home)).toThrow();
  expect(() => protect(root, dir, parse(dir).root, home)).toThrow();
  await expect(service.remove(project.workspaceId, "force")).rejects.toThrow();
  const folder = await service.register(dir, "local", true);
  await expect(service.remove(folder.workspaceId, "force")).rejects.toThrow();
  expect(await readFile(join(root, "hello"), "utf8")).toBe("main");
});

it("creates from the selected base, suffixes collisions, copies ignored literals and keeps the branch", async () => {
  const { root, service, create } = await fixture();
  await git(root, "branch", "task");
  const job = await create();
  expect(job).toMatchObject({ step: "ready", branch: "task-2" });
  expect(await readFile(join(job.path, ".env"), "utf8")).toBe("fixture");
  expect(existsSync(join(job.path, "not-ignored"))).toBe(false);
  expect((await service.preview(job.id)).atRisk).toEqual([]);
  await expect(service.remove(job.id)).rejects.toThrow("确认");
  await service.remove(job.id, (await service.preview(job.id)).confirmation);
  expect(existsSync(job.path)).toBe(false);
  expect(await git(root, "branch", "--list", "task-2")).toContain("task-2");
  await expect(baseCommit(root, undefined, "absent")).rejects.toThrow();
  expect(await baseCommit(root, "main", "absent")).toBe(await git(root, "rev-parse", "HEAD"));
  expect((await create("broken", "absent")).step).toBe("failed");
});

it("reports changed and missing ignored files, never follows linked directories and invalidates old confirmations", async () => {
  const { service, create, dir } = await fixture();
  const job = await create();
  await writeFile(join(job.path, ".env"), "changed");
  await mkdir(join(job.path, "cache"));
  await writeFile(join(job.path, "cache", "extra"), "only here");
  await writeFile(join(job.path, "hello"), "modified");
  await symlink(dir, join(job.path, "link"), "junction");
  const review = await service.preview(job.id);
  expect(review.atRisk.sort()).toEqual([".env", "cache/extra", "link"]);
  expect(review.changed).toContain(" M hello");
  expect(review.unpushed).toBe(1);
  await writeFile(join(job.path, ".env"), "changed again");
  await expect(service.remove(job.id, review.confirmation)).rejects.toThrow("确认");
  expect(existsSync(job.path)).toBe(true);
});

it("requires fresh setup approval if the repository changes the argument list", async () => {
  const { root, service, create } = await fixture();
  const config = (text: string) => JSON.stringify([process.execPath, "-e", "require('fs').writeFileSync('result','" + text + "')"]);
  await writeFile(join(root, ".eac-setup.json"), config("first"));
  await git(root, "add", ".eac-setup.json");
  await git(root, "commit", "-m", "setup");
  const job = await create();
  expect(job.step).toBe("approval");
  expect(service.list().some(row => row.workspaceId === job.id)).toBe(false);
  await writeFile(join(job.path, ".eac-setup.json"), config("second"));
  const next = await service.approve(job.id, job.approval!.digest);
  expect(next.step).toBe("approval");
  expect(existsSync(join(job.path, "result"))).toBe(false);
  expect((await service.approve(job.id, next.approval!.digest)).step).toBe("ready");
  expect(await readFile(join(job.path, "result"), "utf8")).toBe("second");
});

it("rejects traversal, wildcard and copy budgets before any writes", async () => {
  const { root, managed } = await fixture();
  await mkdir(managed);
  for (const limits of [{ bytes: 2, files: 1 }, { bytes: 100, files: 0 }]) {
    await expect(copyIncluded(root, managed, limits)).rejects.toThrow("上限");
  }
  for (const name of ["../file", "cache/*", "/etc", ".git/config"]) {
    await writeFile(join(root, ".worktreeinclude"), name);
    await expect(copyIncluded(root, managed)).rejects.toThrow("字面");
  }
  expect(existsSync(join(managed, ".env"))).toBe(false);
});

it("exposes setup and removal only to the owner on an isolated HTTP server", async () => {
  const { root, service, project } = await fixture();
  const http = await createHttpFixture({ workspaces: service });
  try {
    const api = "/api/v1/workspaces";
    const owner = http.session("owner").token;
    const device = http.session("device").token;
    const post = (path: string, token: string, data: Record<string, string>) => http.request(api + path, {
      method: "POST", token, headers: { "content-type": "application/json" }, body: JSON.stringify(data),
    });
    const input = { projectId: project.projectId, branch: "http-task" };
    expect((await post("/create", device, input)).status).toBe(403);
    expect((await http.request(api, { token: device })).status).toBe(403);
    expect((await post("", owner, { path: root, environmentId: "local" })).status).toBe(201);
    const response = await post("/create", owner, input);
    expect(response.status).toBe(202);
    const { id } = await response.json() as { id: string };
    for (let i = 0; i < 500 && service.status(id).step !== "ready"; i++) await wait(10);
    expect(await (await http.request(api + "/" + id + "/status", { token: owner })).json()).toMatchObject({ step: "ready" });
    expect((await post("/" + id + "/approve", device, { digest: "x" })).status).toBe(403);
    expect((await post("/" + id + "/remove", device, {})).status).toBe(403);
    expect((await post("/" + id + "/remove", owner, {})).status).toBe(409);
    const preview = await http.request(api + "/" + id + "/removal", { token: owner });
    const { confirmation } = await preview.json() as { confirmation: string };
    expect((await post("/" + id + "/remove", owner, { confirmation })).status).toBe(200);
  } finally {
    await http.close();
  }
});

it("blocks linked destination directories and never writes through them", async () => {
  const { root, managed, dir } = await fixture();
  const outside = join(dir, "outside");
  await mkdir(outside);
  await mkdir(managed);
  await mkdir(join(root, "cache"));
  await writeFile(join(root, "cache", "ignored"), "local");
  await symlink(outside, join(managed, "cache"), "junction");
  await expect(copyIncluded(root, managed)).rejects.toThrow("链接");
  expect(existsSync(join(outside, "ignored"))).toBe(false);
});

it("allows clean removal after push while retaining the branch and original repository", async () => {
  const { dir, root, service, create } = await fixture();
  const job = await create();
  await git(dir, "init", "--bare", "remote.git");
  await git(root, "remote", "add", "fixture", join(dir, "remote.git"));
  await git(job.path, "push", "-u", "fixture", "task");
  expect(await service.preview(job.id)).toMatchObject({ unpushed: 0, changed: [], atRisk: [] });
  await writeFile(join(job.path, "hello"), "dirty");
  await expect(service.remove(job.id)).rejects.toThrow("确认");
  await writeFile(join(job.path, "hello"), "main");
  await service.remove(job.id);
  expect(existsSync(job.path)).toBe(false);
  expect(await readFile(join(root, "hello"), "utf8")).toBe("main");
});

it("reconciles incomplete rows without removing any directories or losing inaccessible records", async () => {
  const {db, managed, create, dir} = await fixture();
  const kept = await create("kept");
  const gone = await create("gone");
  await rm(gone.path,{recursive:true});
  db.exec("UPDATE workspaces SET directory=NULL WHERE kind='worktree'");
  const unreadable = new Workspaces(db,join(dir,"main","hello"));
  expect(unreadable.failures()).toHaveLength(2);
  const restarted = new Workspaces(db,managed);
  expect(restarted.failures()).toMatchObject([{id:kept.id,step:"failed"}]);
  expect(db.prepare("SELECT id FROM workspaces WHERE id=?").get(gone.id)).toBeUndefined();
  expect(existsSync(kept.path)).toBe(true);
  const preview = await restarted.preview(kept.id);
  await restarted.remove(kept.id,preview.confirmation);
  expect(restarted.failures()).toEqual([]);
});

it("does not grant on skip, reuses approval after restart and reports the timed out command", async () => {
  const {db, managed, create, root, service, project} = await fixture();
  const config = join(root,".eac-setup.json");
  await writeFile(config,JSON.stringify([process.execPath,"-e","setTimeout(()=>{},3000)"]));
  await git(root,"add",".eac-setup.json");
  await git(root,"commit","-m","setup");
  const skipped = await create("skip");
  await service.approve(skipped.id,skipped.approval!.digest,true);
  expect(db.prepare("SELECT * FROM setup_approvals").all()).toHaveLength(0);
  const start = async (instance:Workspaces, branch:string) => {
    const {id} = instance.start(project.projectId,branch);
    for(let i=0;i<500;i++) {
      const job = instance.status(id);
      if (["approval","failed","ready"].includes(job.step)) return job;
      await wait(10);
    }
    throw Error("timeout");
  };
  const first = new Workspaces(db,managed,50);
  const job = await start(first,"approve");
  const failed = await first.approve(job.id,job.approval!.digest);
  expect(failed.error).toContain("初始化超时");
  expect(failed.error).toContain("setTimeout");
  const second = new Workspaces(db,managed,50);
  expect((await start(second,"reuse")).error).toContain("初始化超时");
  await writeFile(config,JSON.stringify([process.execPath,"--version"]));
  await git(root,"commit","-am","changed");
  expect((await start(second,"changed")).step).toBe("approval");
});
