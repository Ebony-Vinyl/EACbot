import { expect, it, vi } from "vitest";
import { removeMigrationArtifacts } from "./migration-cleanup.ts";
const migration = { operationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", sourceContainerId: "a".repeat(64), wasRunning: false, phase: "rolled-back" as const };
it("refuses foreign retained containers without deleting them", async () => {
  const run = vi.fn().mockResolvedValueOnce({ stdout: "", stderr: "" }).mockResolvedValueOnce({ stdout: JSON.stringify([{ Id: migration.sourceContainerId, Config: { Labels: {} } }]), stderr: "" });
  await expect(removeMigrationArtifacts(run, "workspace", "container", "environment", migration)).rejects.toThrow("ownership changed");
  expect(run.mock.calls.some(call => call[0][0] === "rm")).toBe(false);
});
it("treats exact missing artifacts as a completed retry but keeps transport errors", async () => {
  const missing = vi.fn().mockImplementation(async (args: string[]) => {
    if (args[1] === "inspect") throw new Error(`No such container: ${args[2]}`);
    return { stdout: "", stderr: "" };
  });
  await expect(removeMigrationArtifacts(missing, "workspace", "container", "environment", migration)).resolves.toBeUndefined();
  const offline = vi.fn().mockResolvedValueOnce({ stdout: "", stderr: "" }).mockRejectedValueOnce(new Error("SSH unavailable"));
  await expect(removeMigrationArtifacts(offline, "workspace", "container", "environment", migration)).rejects.toThrow("SSH unavailable");
});
it("never deletes artifacts while migration is active", async () => {
  const run = vi.fn();
  await expect(removeMigrationArtifacts(run, "workspace", "container", "environment", { ...migration, phase: "stopped" })).rejects.toThrow("Recover migration");
  expect(run).not.toHaveBeenCalled();
});
it("cleans verified retained containers before their labeled snapshot", async () => {
  const snapshotImageId = `sha256:${"c".repeat(64)}`;
  const replacementId = "b".repeat(64);
  const containerLabels = { "com.eacbot.vps": "1", "com.eacbot.container": "container", "com.eacbot.environment": "environment", "com.eacbot.migration": migration.operationId };
  const run = vi.fn().mockImplementation(async (args: string[]) => {
    if (args[0] === "ps") return { stdout: replacementId, stderr: "" };
    if (args[0] === "container") return { stdout: JSON.stringify([{ Id: args[2], Config: { Labels: containerLabels } }]), stderr: "" };
    if (args[0] === "image" && args[1] === "ls") return { stdout: snapshotImageId, stderr: "" };
    if (args[0] === "image" && args[1] === "inspect") return { stdout: JSON.stringify([{ Id: snapshotImageId, Config: { Labels: { "com.eacbot.environment": "environment", "com.eacbot.workspace-data": "workspace", "com.eacbot.migration": migration.operationId, "com.eacbot.migration-source": migration.sourceContainerId } } }]), stderr: "" };
    return { stdout: "", stderr: "" };
  });
  await removeMigrationArtifacts(run, "workspace", "container", "environment", { ...migration, snapshotImageId });
  expect(run.mock.calls.map(call => call[0]).filter(args => args[0] === "rm" || args[1] === "rm")).toEqual([
    ["rm", "-f", migration.sourceContainerId], ["rm", "-f", replacementId], ["image", "rm", snapshotImageId],
  ]);
});

it("preserves the restored source while deleting migration copies", async () => {
  const replacement = "b".repeat(64);
  const run = vi.fn().mockImplementation(async (args: string[]) => {
    if (args[0] === "ps") return { stdout: replacement, stderr: "" };
    if (args[0] === "container") return { stdout: JSON.stringify([{ Id: args[2], Config: { Labels: {
      "com.eacbot.environment": "environment", "com.eacbot.vps": "1", "com.eacbot.container": "container", "com.eacbot.migration": migration.operationId,
    } } }]), stderr: "" };
    return { stdout: "", stderr: "" };
  });
  await removeMigrationArtifacts(run, "workspace", "container", "environment", migration, migration.sourceContainerId);
  expect(run.mock.calls.filter(call => call[0][0] === "rm").map(call => call[0])).toEqual([["rm", "-f", replacement]]);
  await expect(removeMigrationArtifacts(run, "workspace", "container", "environment", migration, replacement)).rejects.toThrow("Invalid retained");
});
