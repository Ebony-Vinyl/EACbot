import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { lstat, readlink, realpath } from "node:fs/promises";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import { digest, ignored, regular } from "./files.ts";
import { git, mainCheckout } from "./git.ts";

export function protect(main: string, target: string, managed: string, home = homedir()) {
  const path = resolve(target);
  const contains = (child: string) => {
    const rel = relative(path, child);
    return !rel || (rel !== ".." && !rel.startsWith(".." + sep) && !parse(rel).root);
  };
  if (path === parse(path).root || contains(main) || contains(home) || dirname(path) !== managed || path === managed) {
    throw new Error("禁止删除受保护目录");
  }
}

async function fingerprint(root: string, name: string) {
  const file = join(root, name);
  try {
    if (await realpath(dirname(file)) !== dirname(file)) throw new Error("禁止跟随目录链接");
    const stat = await lstat(file);
    if (stat.isSymbolicLink()) return "link:" + await readlink(file);
    if (!stat.isFile()) throw new Error("包含嵌套仓库或特殊文件");
    return await digest(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw error;
  }
}

export async function inspectRemoval(main: string, target: string, managed: string, branch: string) {
  protect(main, target, managed);
  if (await realpath(target) !== target || await realpath(managed) !== managed || await mainCheckout(main) !== main) {
    throw new Error("工作区路径已改变");
  }
  const records = (await git(main, "worktree", "list", "--porcelain", "-z")).split("\0\0");
  if (!records.slice(1).some(record => {
    const fields = record.split("\0");
    return fields[0] === "worktree " + target && fields.includes("branch refs/heads/" + branch);
  })) throw new Error("不是本项目登记的工作树或分支已改变");
  if (await realpath(await git(target, "rev-parse", "--show-toplevel")) !== target ||
    await git(target, "symbolic-ref", "HEAD") !== "refs/heads/" + branch) throw new Error("工作树身份已改变");
  const status = await git(target, "status", "--porcelain=v1", "--untracked-files=all", "--no-renames", "-z");
  const changed = status.split("\0").filter(Boolean);
  const unpushed = Number(await git(target, "rev-list", "--count", "HEAD", "--not", "--remotes"));
  const atRisk: string[] = [];
  const hash = createHash("sha256");
  hash.update(JSON.stringify([main, target, branch, await git(target, "rev-parse", "HEAD"), status, unpushed]));
  for (const change of changed) hash.update(await fingerprint(target, change.slice(3)));
  for (const name of await ignored(target)) {
    const content = await fingerprint(target, name);
    let same = false;
    try {
      same = !content.startsWith("link:") && content === await digest(await regular(main, name));
    } catch {
      same = false;
    }
    if (!same) atRisk.push(name);
    hash.update(JSON.stringify([name, content, same]));
  }
  return { changed, unpushed, atRisk, confirmation: hash.digest("hex") };
}
