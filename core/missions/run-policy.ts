import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { AdapterStartRequest } from "../../packages/contracts/adapter.ts";
import type { AgentKind } from "../../packages/contracts/agents.ts";
import { CommandError } from "../../packages/contracts/commands.ts";
import type { EnvironmentRef } from "../../packages/contracts/environment.ts";
import type { Database } from "./db.ts";

export function workspacePolicy(db: Database, workspaceId: string, environment: EnvironmentRef, agent: AgentKind): NonNullable<AdapterStartRequest["policy"]> {
  if (environment.kind !== "local" || agent === "hermes" || agent === "openCode") {
    throw new CommandError("capability_missing", "this agent or environment does not support local working directories");
  }
  const row = db.prepare(`SELECT w.directory FROM workspaces w JOIN projects p ON p.id = w.project_id
    WHERE w.id = ? AND p.environment_id = ?`).get(workspaceId, environment.id);
  const cwd = row?.directory;
  if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new CommandError("invalid_request", "workspace unavailable");
  try {
    if (realpathSync(cwd) === cwd && statSync(cwd).isDirectory()) return { workspaceId, cwd, permissions: "native-default" };
  } catch {
    throw new CommandError("invalid_request", "workspace unavailable");
  }
  throw new CommandError("invalid_request", "workspace directory changed");
}
