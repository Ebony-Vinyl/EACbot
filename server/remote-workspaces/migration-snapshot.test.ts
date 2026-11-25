import { expect, it, vi } from "vitest";
import { snapshotStoppedWorkspace } from "./migration-snapshot.ts";
const target = { containerId: "a".repeat(64), containerName: "eacbot-vps-example-123456789abc", workspaceId: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", environmentId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" };
const source = () => ({ Id: target.containerId, State: { Running: false, Status: "exited" }, Mounts: [], HostConfig: {}, Config: { Labels: { "com.eacbot.vps": "1", "com.eacbot.container": target.containerName, "com.eacbot.environment": target.environmentId } } });
it("refuses running, mounted or foreign sources before taking a snapshot", async () => {
  for (const patch of [{ State: { Running: true, Status: "running" } }, { Mounts: [{ Type: "volume" }] }, { Config: { Labels: {} } }, { Id: "b".repeat(64) }]) {
    const run = vi.fn().mockResolvedValue({ stdout: JSON.stringify([{ ...source(), ...patch }]), stderr: "" });
    await expect(snapshotStoppedWorkspace(run, target)).rejects.toThrow("owned stopped");
    expect(run).toHaveBeenCalledOnce();
  }
});
it("reads back immutable snapshot labels without removing the original", async () => {
  let labels: Record<string, string> = {};
  const imageId = `sha256:${"c".repeat(64)}`;
  const run = vi.fn().mockImplementation(async (args: string[]) => {
    if (args[0] === "inspect") return { stdout: JSON.stringify([source()]), stderr: "" };
    if (args[0] === "commit") {
      labels = Object.fromEntries(args.filter(arg => arg.startsWith("LABEL ")).map(arg => arg.slice(6).split("=")));
      return { stdout: imageId, stderr: "" };
    }
    return { stdout: JSON.stringify([{ Id: imageId, Config: { Labels: labels } }]), stderr: "" };
  });
  const result = await snapshotStoppedWorkspace(run, target);
  expect(result).toMatchObject({ imageId, containerId: target.containerId, workspaceId: target.workspaceId });
  expect(labels["com.eacbot.migration"]).toBe(result.operationId);
  expect(run.mock.calls.map(call => call[0][0])).toEqual(["inspect", "commit", "image"]);
});
