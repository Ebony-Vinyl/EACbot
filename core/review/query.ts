import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute, git } from "../workspaces/git.ts";
import type { Image } from "../snapshots/shadow.ts";
import { blocked, same } from "../snapshots/rollback.ts";

const options = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--no-relative", "--ignore-submodules=all"];
const limit = 256 * 1024;
const safe = (path: string) => !path.split(/[\\/]/).some(p => /^(\.git|\.eacbot-secrets|\.\.)$/i.test(p)) && !path.includes("\ufffd");

export async function branches(root: string) {
  if (await realpath(root) !== root || await realpath(await git(root, "rev-parse", "--show-toplevel")) !== root) throw Error("工作区目录已改变");
  const names = (await git(root, "for-each-ref", "--format=%(refname)", "refs/heads/", "refs/remotes/")).split("\n")
    .filter(name => name && !name.endsWith("/HEAD"));
  return names;
}

function result(files: { name: string; status: string }[], patch = "") {
  const truncated = Buffer.byteLength(patch) > limit;
  return { files, patch: truncated ? Buffer.from(patch).subarray(0, limit).toString("utf8") : patch, truncated };
}

export async function branchDiff(root: string, base: string, file?: string) {
  if (!(await branches(root)).includes(base)) throw Error("请选择已有的基准分支");
  const head = await git(root, "rev-parse", "--verify", "HEAD^{commit}");
  const ancestor = await git(root, "merge-base", base, head);
  const args = ["--literal-pathspecs", "diff", ...options];
  const fields = (await git(root, ...args, "--name-status", "-z", ancestor, head, "--")).split("\0");
  const files = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const name = fields[i+1]!;
    if (safe(name)) files.push({ name, status: fields[i]! });
  }
  if (file !== undefined && !files.some(entry => entry.name === file)) throw Error("文件不在本次差异中");
  return { ...result(files, file ? await git(root, ...args, ancestor, head, "--", file) : ""), ancestor, head };
}

export async function turnDiff(before: Image, after: Image, file?: string) {
  const files = [];
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    if (!safe(name) || blocked(before, name) || blocked(after, name) || same(before.get(name), after.get(name))) continue;
    files.push({name, status: before.has(name) ? after.has(name) ? "M" : "D" : "A"});
  }
  if (file === undefined) return result(files);
  if (!files.some(entry => entry.name === file)) throw Error("文件不在本回合差异中");
  const a = before.get(file);
  const b = after.get(file);
  const dir = await mkdtemp(join(tmpdir(), "eac-review-"));
  try {
    await writeFile(join(dir, "before"), Buffer.from(a?.bytes ?? "", "base64"), { mode: 0o600 });
    await writeFile(join(dir, "after"), Buffer.from(b?.bytes ?? "", "base64"), { mode: 0o600 });
    let patch = "";
    try {
      await execute("git", ["diff", "--no-index", ...options, "--", "before", "after"], {
        cwd: dir, timeout: 15000, maxBuffer: 32 * 1024 * 1024,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" },
      });
    } catch (e) {
      // git diff --no-index returns 1 for a difference.
      if (!(e instanceof Error && "code" in e && e.code === 1 && "stdout" in e && typeof e.stdout === "string")) throw e;
      patch = e.stdout;
    }
    const mode = a?.mode === b?.mode ? "" : `权限 ${a?.mode.toString(8) ?? "无"} → ${b?.mode.toString(8) ?? "无"}\n`;
    return result(files, mode + patch);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
