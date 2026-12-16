import { threadItems } from "../missions/thread-store.ts";
import type { MissionLogEntry } from "../../packages/contracts/events.ts";
import { workspacePolicy } from "../missions/run-policy.ts";
import type { Mission, MissionTreeNode } from "../../packages/contracts/mission.ts";
import type { MissionRuntime } from "../missions/runtime.ts";
import type { MissionPort, MissionReadPolicy } from "../http/ports.ts";
import type { Caller } from "../http/context.ts";
import type { IdentityService } from "../identity/service.ts";
import { ApiError } from "../http/errors.ts";

export interface MissionAccessPolicy {
  readonly canReadMission: MissionReadPolicy;
  readonly canAccessMissions?: (caller: Caller) => boolean;
  readonly canRespond?: (caller: Caller, missionId: string) => boolean;
}

export function workspaceOwnerMissionAccess(
  runtime: MissionRuntime,
  identity: IdentityService,
  now: () => number = Date.now,
): MissionAccessPolicy {
  const canAccessMissions = (caller: Caller): boolean => {

    const session = identity.listSessions().find((candidate) => candidate.id === caller.sessionId);
    return session?.scope === caller.scope && session.revokedAt === undefined && session.expiresAt > now();
  };
  const canReadMission: MissionReadPolicy = (caller, mission) => {
    if (!canAccessMissions(caller)) return false;
    const local = runtime.store.getMission(mission.id);
    if (!local) return false;
    if (caller.scope !== "owner") {
      if (local.privateCheck) return false;
      const grant = identity.grant(caller.sessionId);
      if (grant.range === "all") return true;
      if (!grant.id) return false;
      if (grant.range === "bot") return local.botId === grant.id || local.workerBotId === grant.id;
      return grant.range === "project" && !!local.workspaceId && !!runtime.contextValue.db.prepare(
        "SELECT 1 FROM workspaces WHERE id=? AND project_id=?"
      ).get(local.workspaceId,grant.id);
    }
    const root = local ? runtime.store.getMission(local.rootMissionId) : undefined;
    return root !== undefined && root.id === root.rootMissionId && local?.rootMissionId === mission.rootMissionId;
  };
  return {
    canAccessMissions,
    canReadMission,
    canRespond: (caller, missionId) => {
      if (!canAccessMissions(caller)) return false;
      const mission = runtime.store.getMission(missionId);
      if (caller.scope !== "owner" && (caller.scope !== "device" || !identity.grant(caller.sessionId).approve)) return false;
      return !!mission && canReadMission(caller, mission);
    },
  };
}

/** Bridges the HTTP layer to `MissionRuntime`. Every read comes from the
 * runtime's own store and every write goes through `execute`, so a route can
 * never hold a mission copy that disagrees with the authority. */
export function missionPort(
  runtime: MissionRuntime,
  canReadMission?: MissionReadPolicy,
  access: Omit<MissionAccessPolicy, "canReadMission"> = {},
): MissionPort {
  return {
    canRead: (caller,id) => {
      const m = runtime.store.getMission(id);
      return !!m && canReadMission?.(caller,m) === true;
    },
    execute: (command) => runtime.execute(command),
    workspaceCwd: (mission, id) => workspacePolicy(runtime.contextValue.db, id, mission.environment, mission.agent).cwd,
    getMission: (id: string): Mission | undefined => { const m = runtime.store.getMission(id); return m && runtime.withRecovery(m); },
    listMissions: (): Mission[] => runtime.store.listMissions().map(m => runtime.withRecovery(m)),
    missionTree: (rootMissionId: string): MissionTreeNode | undefined => runtime.store.missionTree(rootMissionId),
    events: (missionId: string, options?: { sinceSeq?: number; limit?: number }): MissionLogEntry[] => {
      const thread = runtime.store.getMission(missionId)?.threadId;
      return thread ? threadItems(runtime.contextValue.db, thread, options?.sinceSeq, options?.limit).filter(event => event.missionId === missionId) : runtime.log.events(missionId, options);
    },
    pendingApprovals: (caller) => {
      if (!canReadMission || access.canAccessMissions?.(caller) === false) {
        throw new ApiError("forbidden", "pending approval access has not been granted by this workspace", 403);
      }
      return runtime.records.pendingApprovals(runtime.contextValue.now()).filter((request) => {
        const mission = runtime.store.getMission(request.missionId);
        return mission !== undefined && canReadMission(caller, mission);
      });
    },
    canRespond: (caller, missionId) => {
      if (runtime.requiresOwner(missionId) && caller.scope !== "owner") return false;
      if (access.canRespond) return access.canRespond(caller,missionId);
      const mission = runtime.store.getMission(missionId);
      return mission !== undefined && canReadMission?.(caller, mission) === true;
    },
    subscribe: (listener) => runtime.subscribe(listener),
  };
}
