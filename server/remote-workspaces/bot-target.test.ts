import { expect, it } from "vitest";
import { stableRemoteId } from "../remote-hosts/identity.ts";
import { boundWorkspaceTarget } from "./bot-target.ts";
import type { WorkspaceRegistry, WorkspaceRecord } from "./registry.ts";
const workspace: WorkspaceRecord = { id: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", hostId: stableRemoteId("vps", "owned"), name: "Work", createdAt: new Date(0).toISOString(), revision: 2, botId: "bot-a" };
const registry = (record?: WorkspaceRecord) => ({ forBot: () => record }) as unknown as WorkspaceRegistry;
it("resolves only the recorded host and refuses a missing host instead of choosing the default", () => {
  expect(boundWorkspaceTarget(registry(workspace), "bot-a", ["default", "owned"])).toMatchObject({ sshAlias: "owned", workspaceId: workspace.id, revision: 2 });
  expect(() => boundWorkspaceTarget(registry(workspace), "bot-a", ["default"])).toThrow("unavailable");
  expect(boundWorkspaceTarget(registry(), "bot-a", ["default"])).toBeNull();
});
it("refuses an unfinished migration before resolving any execution target", () => {
  const record = { ...workspace, migration: { operationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", sourceContainerId: "a".repeat(64), wasRunning: true, phase: "stopped" as const } };
  expect(() => boundWorkspaceTarget(registry(record), "bot-a", ["owned"])).toThrow("recovery");
});
