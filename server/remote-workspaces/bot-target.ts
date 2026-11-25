import { isValidSshAlias } from "../config.ts";
import { stableRemoteId } from "../remote-hosts/identity.ts";
import type { WorkspaceRegistry } from "./registry.ts";

export function boundWorkspaceTarget(registry: WorkspaceRegistry, botId: string, aliases: readonly string[]) {
  const workspace = registry.forBot(botId);
  if (!workspace) return null;
  if (workspace.migration && !["complete", "rolled-back"].includes(workspace.migration.phase)) throw new Error("The bound workspace requires migration recovery");
  const sshAlias = aliases.find(alias => isValidSshAlias(alias) && stableRemoteId("vps", alias) === workspace.hostId);
  if (!sshAlias) throw new Error("The bound workspace server is unavailable; restore its connection before running this bot");
  return { workspaceId: workspace.id, hostId: workspace.hostId, revision: workspace.revision, sshAlias };
}
