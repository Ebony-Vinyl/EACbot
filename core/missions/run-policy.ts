import { checkWorkspace } from "../bots/protection.ts";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { AdapterStartRequest } from "../../packages/contracts/adapter.ts";
import type { AgentKind } from "../../packages/contracts/agents.ts";
import { CommandError } from "../../packages/contracts/commands.ts";
import type { EnvironmentRef } from "../../packages/contracts/environment.ts";
import type { Database } from "./db.ts";

export function workspacePolicy(db: Database, workspaceId: string, environment: EnvironmentRef, agent: AgentKind): NonNullable<AdapterStartRequest["policy"]> {
  if (environment.kind !== "local" || environment.id !== "local" || agent === "hermes" || agent === "openCode") {
    throw new CommandError("capability_missing", "this agent or environment does not support local working directories");
  }
  const row = db.prepare(`SELECT w.directory FROM workspaces w JOIN projects p ON p.id = w.project_id
    WHERE w.id = ? AND p.environment_id = ?`).get(workspaceId, environment.id);
  const cwd = row?.directory;
  if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new CommandError("invalid_request", "workspace unavailable");
  try { checkWorkspace(cwd, !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='managed_worktrees'").get() && !!db.prepare("SELECT 1 FROM managed_worktrees WHERE workspace_id=?").get(workspaceId)); }
  catch { throw new CommandError("invalid_request", "工作区不可用或与 core 数据目录重叠"); }
  try {
    if (realpathSync(cwd) === cwd && statSync(cwd).isDirectory()) return { workspaceId, cwd, permissions: "native-default" };
  } catch {
    throw new CommandError("invalid_request", "workspace unavailable");
  }
  throw new CommandError("invalid_request", "workspace directory changed");
}
