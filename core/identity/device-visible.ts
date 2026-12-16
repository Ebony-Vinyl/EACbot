import type { Mission } from "../../packages/contracts/mission.ts";
export function deviceVisible(
  local: Pick<
    Mission,
    "privateCheck" | "botId" | "workerBotId" | "workspaceId"
  >,
  grant: import("../identity/service.ts").DeviceGrant,
  project: (workspace: string, id: string) => boolean,
) {
  if (local.privateCheck) return false;
  if (grant.range === "all") return true;
  if (!grant.id) return false;
  if (grant.range === "bot")
    return local.botId === grant.id || local.workerBotId === grant.id;
  return (
    grant.range === "project" &&
    !!local.workspaceId &&
    project(local.workspaceId, grant.id)
  );
}
