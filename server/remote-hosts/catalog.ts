import type { WorkspaceRecord } from "../remote-workspaces/registry.ts";
import { stableRemoteId } from "./identity.ts";
import { environmentSshAlias } from "./ssh-config.ts";
export { stableRemoteId } from "./identity.ts";
import type { EnvironmentRecord } from "../../core/environments/types.ts";
import type { ManagedVpsInventory } from "../vps-computer.ts";

import type { RemoteHostCatalogEntry } from "../../shared/remote-host.ts";


export function remoteHostCatalog(environments: readonly EnvironmentRecord[], inventory: ManagedVpsInventory, workspaces: readonly WorkspaceRecord[] = []): RemoteHostCatalogEntry[] {
  const registered = new Map(environments.filter(env => env.kind !== "local").map(env => [environmentSshAlias(env.id), env]));
  const hosts: RemoteHostCatalogEntry[] = [];
  for (const alias of new Set([...registered.keys(), ...inventory.vpsAliases])) {
    const environment = registered.get(alias);
    hosts.push({
      id: stableRemoteId("vps", alias),
      ...(environment ? { environmentId: environment.id } : {}),
      label: environment?.label ?? alias,
      source: environment ? "environment" : "vps",
      connection: inventory.available ? "online" : "unknown",
      workspaces: inventory.instances.filter(instance => instance.vpsAlias === alias).map(instance => ({
        id: stableRemoteId("workspace", JSON.stringify([alias, instance.name])),
        name: instance.ownerName ?? instance.name,
        state: instance.state,
        botId: instance.ownerBotId,
      })),
    });
  }
  return hosts.map(host => {
    const independent = workspaces.filter(workspace => workspace.hostId === host.id);
    const ids = new Set(independent.map(workspace => workspace.id));
    return {
      ...host,
      workspaces: [
        ...host.workspaces.filter(entry => !entry.botId || !ids.has(entry.botId)),
        ...independent.map(workspace => {
          const existing = host.workspaces.find(entry => entry.botId === workspace.id);
          return { id: workspace.id, name: workspace.name, state: existing?.state ?? "unprovisioned", botId: workspace.botId ?? null, revision: workspace.revision };
        }),
      ],
    };
  });
}
