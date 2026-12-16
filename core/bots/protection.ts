import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, realpathSync, lstatSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

const roots = new Set<string>();
export function protectData(path: string) {
  roots.add(realpathSync(path));
}
function contains(parent: string, child: string) {
  const rel = relative(parent, child);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}
// Native CLIs share the owner's OS account. Cwd checks complement sandbox and approval
// defaults. Full access, bypassed approvals or an approved shell command may still
// write outside the workspace, including eac.db.
export function checkWorkspace(path: string, managed = false) {
  const actual = realpathSync(path);
  for (const data of roots) {
    const bots = join(data, "bot-homes");
    if (managed && /^[a-f0-9-]{36}$/.test(relative(bots, actual)) && realpathSync(bots) === bots && path === actual)
      continue;
    const trees = join(data, "worktrees");
    const empty = join(data, "empty-workspaces");
    if (
      managed &&
      contains(empty, actual) &&
      /^[a-f0-9]{64}$/.test(relative(empty, actual)) &&
      realpathSync(empty) === empty
    )
      continue;
    if (managed && contains(trees, actual) && actual !== trees && realpathSync(trees) === trees) continue;
    if (contains(actual, data) || contains(data, actual))
      throw new Error("工作区不能使用 core 数据目录、其子目录或上级目录");
  }
}

export function agentDirectory(cwd: string | undefined, identity: string): string {
  if (cwd) {
    if (!roots.size) return cwd;
    checkWorkspace(cwd, true);
    return realpathSync(cwd);
  }
  const root = roots.values().next().value;
  if (!root) return realpathSync(mkdtempSync(join(tmpdir(), "eac-agent-")));
  const base = join(root, "empty-workspaces");
  const path = join(base, createHash("sha256").update(identity).digest("hex"));
  for (const dir of [base, path]) {
    if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
    if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) throw Error("默认工作区目录已变化");
  }
  return path;
}
