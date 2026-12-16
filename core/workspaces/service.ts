import { checkWorkspace } from "../bots/protection.ts";
import { lstatSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { inTransaction, type Database } from "../missions/db.ts";
import { copyIncluded, optionalText } from "./files.ts";
import { baseCommit, execute, git, mainCheckout } from "./git.ts";
import { inspectRemoval } from "./removal.ts";

type Step = "check" | "fetch" | "checkout" | "submodules" | "include" | "approval" | "setup" | "ready" | "failed";
type Job = { id: string; step: Step; branch?: string; error?: string; approval?: { argv: string[]; digest: string } };
type Target = { ready: boolean; root: string; directory: string; branch: string; managed: string };

export class Workspaces {
  private jobs = new Map<string, Job>();
  private busy = new Set<string>();

  private readonly db: Database;
  private readonly storage: string;

  private readonly setupTimeout: number;

  constructor(db: Database, storage: string, setupTimeout = 120_000) {
    this.setupTimeout = setupTimeout;
    this.db = db;
    this.storage = storage;
    db.exec(`CREATE TABLE IF NOT EXISTS managed_worktrees (
      workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id), branch TEXT NOT NULL, base_commit TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS setup_approvals (
      project_id TEXT PRIMARY KEY REFERENCES projects(id), digest TEXT NOT NULL
    )`);
    const rows = db.prepare(`SELECT w.id,m.branch FROM managed_worktrees m JOIN workspaces w ON w.id=m.workspace_id
      WHERE w.kind='worktree' AND w.directory IS NULL`).all();
    for (const row of rows) {
      const id = String(row.id);
      if (!/^[a-f0-9-]{36}$/.test(id)) continue;
      let error = "工作区创建中断，请预览后移除";
      try {
        lstatSync(join(storage, id));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") {
          inTransaction(db, () => {
            db.prepare("DELETE FROM managed_worktrees WHERE workspace_id=?").run(id);
            db.prepare("DELETE FROM workspaces WHERE id=? AND directory IS NULL AND NOT EXISTS (SELECT 1 FROM threads WHERE workspace_id=?)").run(id,id);
          });
          continue;
        }
        error = "工作区路径无法读取，已保留记录";
      }
      this.jobs.set(id, {id,branch:String(row.branch),step:"failed",error});
    }
  }

  failures() {
    return this.db.prepare(`SELECT w.id, p.environment_id AS environmentId FROM managed_worktrees m JOIN workspaces w ON m.workspace_id=w.id
      JOIN projects p ON p.id=w.project_id WHERE w.directory IS NULL`).all().flatMap(row => {
      const job = this.jobs.get(String(row.id));
      return job?.step === "failed" ? [{ ...job, environmentId: row.environmentId }] : [];
    });
  }

  async register(path: string, environment: string, folder = false) {
    if (environment !== "local") throw new Error("请先连接目标机器的 core，再登记工作区");
    const root = await realpath(path);
    checkWorkspace(root);
    if (!(await stat(root)).isDirectory()) throw new Error("无效目录");
    if (!folder) await mainCheckout(root);
    const when = new Date().toISOString();
    return inTransaction(this.db, () => {
      this.db.prepare("INSERT INTO projects VALUES (?,?,?,?) ON CONFLICT(environment_id,root_path) DO NOTHING")
        .run(randomUUID(), environment, root, when);
      const project = this.db.prepare("SELECT id FROM projects WHERE environment_id=? AND root_path=?").get(environment, root)!;
      this.db.prepare("INSERT INTO workspaces VALUES (?,?,?,?,?) ON CONFLICT(project_id,directory) DO NOTHING")
        .run(randomUUID(), project.id!, folder ? "folder" : "main", root, when);
      const row = this.db.prepare("SELECT id,kind FROM workspaces WHERE project_id=? AND directory=?").get(project.id!, root)!;
      return { workspaceId: String(row.id), projectId: String(project.id), kind: String(row.kind) };
    });
  }

  list() {
    return this.db.prepare(`SELECT w.id AS workspaceId, w.project_id AS projectId, w.kind, w.directory, m.branch, p.environment_id AS environmentId
      FROM workspaces w JOIN projects p ON p.id=w.project_id LEFT JOIN managed_worktrees m ON m.workspace_id=w.id WHERE w.directory IS NOT NULL`).all();
  }

  status(id: string) {
    const job = this.jobs.get(id);
    if (!job) throw new Error("找不到创建任务");
    return structuredClone(job);
  }

  start(projectId: string, name: string, base?: string) {
    const job: Job = { id: randomUUID(), step: "check" };
    this.jobs.set(job.id, job);
    void this.create(job, projectId, name, base).catch(error => {
      job.error = error instanceof Error && !("cmd" in error) ? error.message.split("\n")[0] : "工作树创建失败：" + job.step;
      job.step = "failed";
    });
    return this.status(job.id);
  }

  private async create(job: Job, projectId: string, name: string, base?: string) {
    const project = this.db.prepare(`SELECT root_path FROM projects p JOIN workspaces w ON p.id=w.project_id
      WHERE p.id=? AND p.environment_id='local' AND w.kind='main'`).get(projectId);
    if (!project || !name || name.startsWith("-")) throw new Error("无效项目或分支名称");
    const root = await mainCheckout(String(project.root_path));
    checkWorkspace(root);
    await git(root, "check-ref-format", "refs/heads/" + name);
    await mkdir(this.storage, { recursive: true, mode: 0o700 });
    const managed = await realpath(this.storage);
    if (managed !== join(await realpath(dirname(this.storage)), basename(this.storage))) throw new Error("工作树目录已变化");
    const directory = join(managed, job.id);
    job.step = "fetch";
    if ((await git(root, "remote")).split("\n").includes("origin")) await git(root, "fetch", "origin");
    const configured = (await git(root, "config", "--local", "--list", "-z")).split("\0").find(item => item.startsWith("eac.basebranch\n"))?.split("\n")[1];
    const commit = await baseCommit(root, base, configured);
    job.step = "checkout";
    let branch = name;
    for (let i = 2; ; i++) {
      if (await git(root, "for-each-ref", "--format=%(refname)", "refs/heads/" + branch)) {
        branch = name + "-" + i;
        continue;
      }
      try {
        await git(root, "worktree", "add", "-b", branch, directory, commit);
        break;
      } catch (error) {
        if (!(await git(root, "for-each-ref", "--format=%(refname)", "refs/heads/" + branch))) throw error;
        branch = name + "-" + i;
      }
    }
    job.branch = branch;
    inTransaction(this.db, () => {
      this.db.prepare("INSERT INTO workspaces VALUES (?,?,'worktree',NULL,?)").run(job.id, projectId, new Date().toISOString());
      this.db.prepare("INSERT INTO managed_worktrees VALUES (?,?,?)").run(job.id, branch, commit);
    });
    job.step = "submodules";
    if (await optionalText(directory, ".gitmodules")) await git(directory, "submodule", "update", "--init", "--recursive");
    job.step = "include";
    await copyIncluded(root, directory);
    await this.initialize(job, directory);
  }

  private async initialize(job: Job, directory: string, approved?: string) {
    const text = await optionalText(directory, ".eac-setup.json");
    if (text !== undefined) {
      const argv: unknown = JSON.parse(text);
      if (!Array.isArray(argv) || !argv.length || !argv.every(value => typeof value === "string") || !argv[0]) throw new Error("初始化配置应为命令参数数组");
      const digest = createHash("sha256").update(text).digest("hex");
      const project = this.db.prepare("SELECT project_id FROM workspaces WHERE id=?").get(job.id)?.project_id;
      if (typeof project !== "string") throw Error("找不到项目");
      const previous = this.db.prepare("SELECT digest FROM setup_approvals WHERE project_id=?").get(project);
      if (digest !== approved && (approved !== undefined || previous?.digest !== digest)) {
        job.step = "approval";
        job.approval = { argv, digest };
        return;
      }
      if (approved === digest) this.db.prepare(`INSERT INTO setup_approvals VALUES (?,?)
        ON CONFLICT(project_id) DO UPDATE SET digest=excluded.digest`).run(project,digest);
      delete job.approval;
      job.step = "setup";
      const env: NodeJS.ProcessEnv = {};
      for (const key of ["PATH", "HOME", "USERPROFILE", "SystemRoot", "TEMP", "TMP", "TMPDIR", "LANG"]) env[key] = process.env[key];
      try {
        await execute(argv[0], argv.slice(1), { cwd: directory, env, timeout: this.setupTimeout, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 });
      } catch (e) {
        const reason = (e as {killed?:boolean;signal?:string}).killed && (e as {signal?:string}).signal === "SIGKILL"
          ? "初始化超时（" + this.setupTimeout / 1000 + " 秒）" : "初始化命令失败";
        throw new Error(reason + " " + JSON.stringify(argv));
      }
    }
    this.db.prepare("UPDATE workspaces SET directory=? WHERE id=?").run(directory, job.id);
    job.step = "ready";
  }

  async approve(id: string, digest: string, skip = false) {
    const job = this.jobs.get(id);
    if (job?.step !== "approval" || job.approval?.digest !== digest) throw new Error("审批已失效");
    job.step = "check";
    try {
      const target = await this.target(id);
      await inspectRemoval(target.root, target.directory, target.managed, target.branch);
      if (skip) {
        delete job.approval;
        this.db.prepare("UPDATE workspaces SET directory=? WHERE id=?").run(target.directory, id);
        job.step = "ready";
      } else await this.initialize(job, target.directory, digest);
    } catch (e) {
      job.error = job.step as Step === "setup" && e instanceof Error ? e.message : "初始化失败";
      job.step = "failed";
    }
    return this.status(id);
  }

  private async target(id: string): Promise<Target> {
    const row = this.db.prepare(`SELECT p.root_path, w.directory, m.branch FROM managed_worktrees m
      JOIN workspaces w ON w.id=m.workspace_id JOIN projects p ON w.project_id=p.id
      WHERE w.kind='worktree' AND w.id=?`).get(id);
    if (!row || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("只能移除本服务创建的工作树");
    const managed = await realpath(this.storage);
    const directory = join(managed, id);
    if (row.directory && row.directory !== directory) throw new Error("工作树路径不匹配");
    return { ready: row.directory !== null, root: String(row.root_path), directory, managed, branch: String(row.branch) };
  }

  async preview(id: string) {
    const t = await this.target(id);
    return inspectRemoval(t.root, t.directory, t.managed, t.branch);
  }

  async remove(id: string, confirmation?: string) {
    const step = this.jobs.get(id)?.step;
    if (this.busy.has(id) || (step && step !== "ready" && step !== "failed")) throw new Error("工作区忙");
    this.busy.add(id);
    try {
      const t = await this.target(id);
      const preview = await inspectRemoval(t.root, t.directory, t.managed, t.branch);
      const risk = preview.changed.length || preview.atRisk.length || preview.unpushed;
      if ((risk || confirmation) && confirmation !== preview.confirmation) throw new Error("请重新预览并确认会丢失的内容");
      const active = this.db.prepare(`SELECT 1 FROM threads t JOIN missions m ON t.mission_id=m.id
        WHERE t.workspace_id=? AND m.status NOT IN ('succeeded','failed','cancelled')`).get(id);
      if (active) throw new Error("工作区仍有未结束的任务");
      this.db.prepare("UPDATE workspaces SET directory=NULL WHERE id=?").run(id);
      try {
        await git(t.root, "worktree", "remove", ...(risk ? ["--force"] : []), "--", t.directory);
      } catch (error) {
        if (step === "ready" || (!step && t.ready)) this.db.prepare("UPDATE workspaces SET directory=? WHERE id=?").run(t.directory, id);
        throw error;
      }
      this.db.prepare("DELETE FROM managed_worktrees WHERE workspace_id=?").run(id);
      this.jobs.delete(id);
    } finally {
      this.busy.delete(id);
    }
  }
}
