import { describe, expect, it } from "vitest";
import { remoteHostCatalog } from "./catalog.ts";
import type { ManagedVpsInventory } from "../vps-computer.ts";

const inventory: ManagedVpsInventory = { configured: true, available: true, problem: null, vpsAliases: ["a", "b"], instances: [
  { name: "same", state: "running", vpsAlias: "a", ownerBotId: "bot", ownerName: "Bot", orphaned: false, inUse: false },
  { name: "same", state: "exited", vpsAlias: "b", ownerBotId: null, ownerName: null, orphaned: true, inUse: false },
] };
describe("remote host catalog", () => {
  it("keeps identically named workspaces on different hosts separate", () => {
    const result = remoteHostCatalog([], inventory);
    expect(result[0].workspaces[0].id).not.toBe(result[1].workspaces[0].id);
    expect(result[1].workspaces[0].botId).toBeNull();
  });
  it("keeps ids stable when inventory order changes", () => {
    const normal = remoteHostCatalog([], inventory);
    const reversed = remoteHostCatalog([], { ...inventory, vpsAliases: ["b", "a"] });
    expect(normal[0]).toEqual(reversed[1]);
  });
  it("does not mark all hosts offline when only the aggregate scan failed", () => {
    expect(remoteHostCatalog([], { ...inventory, available: false }).every(host => host.connection === "unknown")).toBe(true);
  });
});
it("merges a registered SSH environment with its managed VPS alias", async () => {
  const { environmentSshAlias } = await import("./ssh-config.ts");
  const alias = environmentSshAlias("env-1");
  const environment = { id: "env-1", kind: "ssh", label: "My Linux", status: "online" } as import("../../core/environments/types.ts").EnvironmentRecord;
  const hosts = remoteHostCatalog([environment], { ...inventory, vpsAliases: [alias], instances: [{ ...inventory.instances[0], vpsAlias: alias }] });
  expect(hosts).toHaveLength(1);
  expect(hosts[0].label).toBe("My Linux");
  expect(hosts[0].source).toBe("environment");
  expect(hosts[0].workspaces).toHaveLength(1);
});
it("shows a saved independent workspace even before a container exists", () => {
  const hostId = remoteHostCatalog([], inventory)[0].id;
  const result = remoteHostCatalog([], inventory, [{ id: "ws-new", hostId, name: "Independent", revision: 1, createdAt: new Date().toISOString() }]);
  expect(result[0].workspaces).toContainEqual({ id: "ws-new", name: "Independent", state: "unprovisioned", botId: null, revision: 1 });
});
