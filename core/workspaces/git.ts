import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpath } from "node:fs/promises";

export const execute = promisify(execFile);

export async function git(cwd: string, ...args: string[]) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"]) Reflect.deleteProperty(env, key);
  const { stdout } = await execute("git", ["-c", "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"), ...args], {
    cwd, env, timeout: 120_000, maxBuffer: 32 * 1024 * 1024,
  });
  return stdout.replace(/\r?\n$/, "");
}

export async function mainCheckout(root: string) {
  const main = await realpath(root);
  const list = await git(main, "worktree", "list", "--porcelain", "-z");
  if (list.split("\0")[0] !== "worktree " + main || await realpath(await git(main, "rev-parse", "--show-toplevel")) !== main) {
    throw new Error("请选择仓库主检出根目录");
  }
  return main;
}

export async function baseCommit(root: string, selected?: string, configured?: string) {
  const branch = selected ?? configured ?? await repositoryDefault(root);
  if (!branch || branch.startsWith("-")) throw new Error("无效的基准分支");
  await git(root, "check-ref-format", "refs/heads/" + branch);
  return git(root, "rev-parse", "--verify", "--end-of-options", branch + "^{commit}");
}

async function repositoryDefault(root: string) {
  const remotes = (await git(root, "remote")).split("\n");
  return remotes.includes("origin")
    ? git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    : git(root, "symbolic-ref", "--short", "HEAD");
}
