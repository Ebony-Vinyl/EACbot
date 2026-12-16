import { details } from "./details.ts";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { execute, git } from "../workspaces/git.ts";

export type Action = "commit" | "push" | "pr";
export type Request = { action: Action; title: string; body: string };
type Preview = Request & {
  root: string; branch: string; head: string; summary: string; tree: string;
  target: string; base: string; baseHead: string; remoteHead: string; repo: string;
};
type Pending = { session: string; plan: Preview; expires: number };

export class Refusal extends Error {}

function repository(target: string) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+)$/.exec(target);
  if (!match) throw new Refusal("需要唯一的 GitHub origin 推送地址，请使用不含凭据的 HTTPS 或 SSH 地址");
  const name = match[1]!.replace(/\.git$/, "");
  if (/\/\.*$/.test(name)) throw new Refusal("仓库名无效");
  return name;
}

async function github(cwd: string, args: string[]) {
  const { stdout } = await execute("gh", args, {
    cwd, timeout: 60000, env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_HOST: "github.com" },
  });
  return stdout.trim();
}

const diff = ["diff", "--stat", "--no-ext-diff", "--no-textconv", "--no-color", "--stat-width=120", "--stat-name-width=90"];

export class Delivery {
  private readonly pending = new Map<string, Pending>();
  private readonly busy = new Set<string>();
  private readonly gh: typeof github;
  private readonly repoFor: typeof repository;

  constructor(gh = github, repoFor = repository) {
    this.gh = gh;
    this.repoFor = repoFor;
  }

  details(root: string, remote: boolean) {
    return details(root, remote, this.gh, this.repoFor);
  }

  private async plan(root: string, input: Request): Promise<Preview> {
    if (await realpath(root) !== root || await realpath(await git(root, "rev-parse", "--show-toplevel")) !== root) throw new Refusal("工作区根目录已改变");
    const ref = await git(root, "symbolic-ref", "-q", "HEAD").catch(() => "");
    if (!ref.startsWith("refs/heads/")) throw new Refusal("请先切换到本地分支");
    const branch = ref.slice("refs/heads/".length);
    if (branch.startsWith("-") || /[\u202a-\u202e\u2066-\u2069]/u.test(branch)) throw new Refusal("分支名无法安全展示");
    const head = await git(root, "rev-parse", "--verify", "HEAD^{commit}").catch(() => "");
    if (!head) throw new Refusal("请先在终端完成仓库的首次提交");
    const local = { ...input, root, branch, head };
    if (input.action === "commit") {
      if (!input.title.trim()) throw new Refusal("请输入提交说明");
      for (const marker of ["MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD"]) {
        if (await git(root, "rev-parse", "--verify", "--quiet", marker).catch(() => "")) throw new Refusal("请先完成进行中的 Git 操作");
      }
      const tree = await git(root, "write-tree");
      const summary = await git(root, ...diff, head, tree, "--");
      if (!summary) throw new Refusal("没有暂存修改，请先在终端用 git add 暂存要提交的文件");
      return {...local, tree, summary, target:"", base:"", baseHead:"", remoteHead:"", repo:""};
    }
    if (/^(main|master|trunk|develop|development|production|release|stable|default)$/i.test(branch)) throw new Refusal("禁止推送到受保护分支，请使用功能分支");
    const target = await git(root, "remote", "get-url", "--push", "--all", "origin").catch(() => "");
    const repo = this.repoFor(target);
    if (await git(root, "ls-remote", "--get-url", "--", target) !== target) throw new Refusal("远端地址存在二次重写，请检查 Git 配置");
    const lines = (await git(root, "ls-remote", "--symref", "--", target, "HEAD", ref)).split("\n");
    const base = lines.find(line => line.startsWith("ref: refs/heads/") && line.endsWith("\tHEAD"))?.slice(16,-5);
    const baseHead = lines.find(line => line.endsWith("\tHEAD") && !line.startsWith("ref:"))?.split("\t")[0];
    if (!base || !baseHead) throw new Refusal("无法确认远端默认分支");
    if (base.toLowerCase() === branch.toLowerCase()) throw new Refusal("禁止推送到远端默认分支");
    const remoteHead = lines.find(line => line.endsWith("\t" + ref))?.split("\t")[0] ?? "";
    if (input.action === "push" && remoteHead === head) throw new Refusal("远端已是当前提交");
    if (remoteHead && remoteHead !== head) {
      const ancestor = await git(root, "merge-base", remoteHead, head).catch(() => "");
      if (ancestor !== remoteHead) throw new Refusal("远端已前进或分叉，拒绝非快进推送");
    }
    const ancestor = input.action === "push" && remoteHead ? remoteHead :
      await git(root, "merge-base", baseHead, head).catch(() => "");
    if (!ancestor) throw new Refusal("请先获取远端默认分支历史");
    const summary = await git(root, ...diff, ancestor, head, "--");
    if (!summary) throw new Refusal("没有可交付的文件改动");
    if (input.action === "pr") {
      if (remoteHead !== head) throw new Refusal("请先推送当前提交，再创建 PR");
      if (!input.title.trim() || !input.body.trim()) throw new Refusal("请填写 PR 标题和正文");
      try {
        const existing = await this.gh(root, ["pr","list","--repo",repo,"--head",branch,"--base",base,"--state","open","--json","number"]);
        if (JSON.parse(existing).length) throw new Refusal("该分支已有打开的 PR");
      } catch (e) {
        if (e instanceof Refusal) throw e;
        throw new Refusal("请检查 gh 安装、登录和仓库访问权限");
      }
    }
    return {...local, tree:"", summary, target, base, baseHead, remoteHead, repo};
  }

  async preview(root: string, session: string, request: Request) {
    const plan = await this.plan(root, {action:request.action, title:request.title, body:request.body});
    const confirmation = randomUUID();
    for (const [key, entry] of this.pending) if (entry.session === session || entry.expires <= Date.now()) this.pending.delete(key);
    this.pending.set(confirmation, {session, plan, expires:Date.now()+120000});
    return { confirmation, action:plan.action, target:plan.target, branch:plan.branch, head:plan.head, base:plan.base, summary:plan.summary };
  }

  async confirm(root: string, session: string, confirmation: string) {
    const saved = this.pending.get(confirmation);
    if (!saved || saved.session !== session || saved.plan.root !== root || saved.expires <= Date.now()) throw new Refusal("确认已失效，请重新预览");
    this.pending.delete(confirmation);
    if (this.busy.has(root)) throw new Refusal("工作区正在交付");
    this.busy.add(root);
    try {
      const {action,title,body} = saved.plan;
      const plan = await this.plan(root,{action,title,body});
      if (saved.expires <= Date.now()) throw new Refusal("确认已过期，请重新预览");
      if (JSON.stringify(plan) !== JSON.stringify(saved.plan)) throw new Refusal("目标或改动已变化，请重新预览");
      const {branch,head,target,repo,base,tree} = plan;
      if (action === "commit") {
        const sha = await git(root,"commit-tree",tree,"-p",head,"-m",title);
        await git(root,"update-ref","-m","commit: " + title,"refs/heads/" + branch,sha,head);
        return {result:sha};
      }
      if (action === "push") {
        await git(root,"-c","push.followTags=false","push","--recurse-submodules=no","--",target,head + ":refs/heads/" + branch);
        return {result:head};
      }
      const url = await this.gh(root,["pr","create","--repo",repo,"--head",branch,"--base",base,"--title",title,"--body",body]);
      if (!url.startsWith("https://github.com/" + repo + "/pull/") || !/^\d+$/.test(url.split("/").at(-1)!)) throw new Refusal("请在 GitHub 确认 PR 状态，避免重复创建");
      return {result:url};
    } finally { this.busy.delete(root); }
  }
}
