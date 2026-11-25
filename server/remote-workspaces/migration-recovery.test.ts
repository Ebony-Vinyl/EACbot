import { expect, it, vi } from "vitest";
import { restoreMigrationContainerNames } from "./migration-recovery.ts";
const name = "eacbot-vps-example-123456789abc", environment = "env";
const migration = { operationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", sourceContainerId: "a".repeat(64), wasRunning: true, phase: "switching" as const };
const labels = { "com.eacbot.vps": "1", "com.eacbot.container": name, "com.eacbot.environment": environment };
it("recovers an unrecorded replacement after a crash without deleting either container", async () => {
  let restored = false;
  const replacementId = "b".repeat(64);
  const source = () => ({ Id: migration.sourceContainerId, Name: restored ? `/${name}` : `/eac-migration-source-${migration.sourceContainerId}`, Mounts: [], State: { Running: false }, Config: { Labels: labels } });
  const replacement = { Id: replacementId, State: { Running: true }, Config: { Labels: { ...labels, "com.eacbot.migration": migration.operationId } } };
  const run = vi.fn().mockImplementation(async (args: string[]) => {
    if (args[0] === "inspect") return { stdout: JSON.stringify([args[1] === migration.sourceContainerId || restored ? source() : replacement]), stderr: "" };
    if (args[0] === "rename" && args[1] === migration.sourceContainerId) restored = true;
    return { stdout: "", stderr: "" };
  });
  await restoreMigrationContainerNames(run, name, environment, migration);
  expect(run.mock.calls.filter(call => call[0][0] !== "inspect").map(call => call[0])).toEqual([
    ["stop", replacementId], ["rename", replacementId, `eac-migration-replaced-${replacementId}`], ["rename", migration.sourceContainerId, name],
  ]);
});
it("refuses a container in the original name without the matching migration tag", async () => {
  const run = vi.fn().mockResolvedValueOnce({ stdout: JSON.stringify([{ Id: migration.sourceContainerId, Name: `/eac-migration-source-${migration.sourceContainerId}`, Mounts: [], State: { Running: false }, Config: { Labels: labels } }]), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify([{ Id: "b".repeat(64), Config: { Labels: labels } }]), stderr: "" });
  await expect(restoreMigrationContainerNames(run, name, environment, migration)).rejects.toThrow("ownership changed");
  expect(run.mock.calls.every(call => call[0][0] === "inspect")).toBe(true);
});
