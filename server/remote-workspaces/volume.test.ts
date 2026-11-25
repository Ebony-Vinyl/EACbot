import { expect, it, vi } from "vitest";
import { assertWorkspaceVolume, ensureWorkspaceVolume, isWorkspaceVolumeMount, workspaceVolumeName } from "./volume.ts";

const workspace = "ws-12345678-1234-1234-1234-123456789abc";
const environment = "isolated-environment";
const volume = () => ({ Name: workspaceVolumeName(environment, workspace), Driver: "local", Scope: "local", Options: null,
  Labels: { "com.eacbot.workspace-data": workspace, "com.eacbot.environment": environment } });

it("accepts only one writable named volume at the workspace path", () => {
  const mount = { Type: "volume", Name: volume().Name, Destination: "/home/cua/workspace", RW: true };
  expect(isWorkspaceVolumeMount([mount], volume().Name)).toBe(true);
  for (const mounts of [[], [mount, mount], [{ ...mount, Type: "bind" }], [{ ...mount, Destination: "/home/cua" }], [{ ...mount, Name: "foreign" }], [{ ...mount, RW: false }]]) {
    expect(isWorkspaceVolumeMount(mounts, volume().Name)).toBe(false);
  }
});

it("isolates volume names across application environments", () => {
  expect(workspaceVolumeName(environment, workspace)).not.toBe(workspaceVolumeName("another-environment", workspace));
});
it("rejects bind-backed local volumes, foreign ownership and remote drivers", () => {
  for (const patch of [{ Options: { type: "none", device: "/", o: "bind" } }, { Labels: {} }, { Driver: "nfs" }, { Name: "another" }]) {
    expect(() => assertWorkspaceVolume({ ...volume(), ...patch }, environment, workspace)).toThrow();
  }
  expect(() => assertWorkspaceVolume(volume(), environment, workspace)).not.toThrow();
});
it("reads back ownership even when create succeeds for an existing name", async () => {
  const run = vi.fn().mockResolvedValueOnce({ stdout: "", stderr: "" }).mockResolvedValueOnce({ stdout: JSON.stringify([{ ...volume(), Labels: {} }]), stderr: "" });
  await expect(ensureWorkspaceVolume(run, environment, workspace)).rejects.toThrow("ownership");
  expect(run.mock.calls[1][0]).toEqual(["volume", "inspect", volume().Name]);
});
