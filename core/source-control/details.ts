import { realpath } from "node:fs/promises";
import { git } from "../workspaces/git.ts";

type Pull = {
  number: number;
  title: string;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  reviewRequests: { login?: string }[];
  statusCheckRollup:
    null | { name?: string; context?: string; conclusion?: string; status?: string; state?: string }[];
};
export async function details(
  root: string,
  remote: boolean,
  gh: (cwd: string, args: string[]) => Promise<string>,
  repoFor: (target: string) => string,
) {
  if (
    (await realpath(root)) !== root ||
    (await realpath(await git(root, "rev-parse", "--show-toplevel"))) !== root
  )
    throw Error("root");
  const branch = await git(root, "symbolic-ref", "--short", "-q", "HEAD").catch(() => "");
  const head = await git(root, "rev-parse", "--verify", "HEAD").catch(() => "");
  const status = await git(
    root,
    "--no-optional-locks",
    "-c", "core.fsmonitor=false",
    "status",
    "--porcelain=v1",
    "--no-renames",
    "-z",
    "--untracked-files=normal",
    "--ignore-submodules=all",
  );
  const changes = status.split("\0").filter(Boolean);
  const history = head
    ? (await git(root, "log", "-10", "--no-show-signature", "--format=%H%x00%s", head, "--")).split("\n")
    : [];
  const local = {
    branch,
    head,
    changes: changes.slice(0, 100).map((line) => ({ status: line.slice(0, 2), name: line.slice(3) })),
    total: changes.length,
    commits: history.map((line) => ({
      sha: line.split("\0")[0]!,
      subject: line.split("\0")[1]?.slice(0, 250) ?? "",
    })),
  };
  if (!remote || !branch || !head) return local;
  const target = await git(root, "remote", "get-url", "--push", "--all", "origin");
  const repo = repoFor(target);
  const login = (await gh(root, ["api", "user", "--jq", ".login"])).trim().toLowerCase();
  const pulls: Pull[] = JSON.parse(
    await gh(root, [
      "pr",
      "list",
      "--repo",
      repo,
      "--state",
      "open",
      "--head=" + branch,
      "--json",
      "number,title,headRefName,headRefOid,isCrossRepository,reviewRequests,statusCheckRollup",
    ]),
  );
  if (
    (await git(root, "symbolic-ref", "--short", "HEAD")) !== branch ||
    (await git(root, "rev-parse", "HEAD")) !== head ||
    (await git(root, "remote", "get-url", "--push", "--all", "origin")) !== target
  )
    throw Error("changed");
  return {
    ...local,
    repo,
    pulls: pulls
      .filter((p) => p.isCrossRepository === false && p.headRefName === branch && Number.isSafeInteger(p.number))
      .map((p) => ({
        number: p.number,
        title: p.title,
        sha: p.headRefOid,
        requested: !!login && (p.reviewRequests ?? []).some((r) => r.login?.toLowerCase() === login),
        checks: (p.statusCheckRollup ?? []).map((c) => ({
          name: c.name || c.context || "检查",
          state: c.conclusion || c.state || c.status || "UNKNOWN",
        })),
      })),
  };
}
