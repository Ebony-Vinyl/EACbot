import { expect, it, vi } from "vitest";
import { runWorkspaceCommand } from "./command.ts";
import * as vps from "../vps-computer.ts";
it("rejects malformed commands before probing SSH", async () => {
  const runner = vi.fn();
  for (const command of ["", "\0", "x".repeat(65537)]) await expect(runWorkspaceCommand({}, "bot", command, runner)).rejects.toThrow("command must");
  expect(runner).not.toHaveBeenCalled();
});
it("sends shell text over stdin to the inspected container id", async () => {
  const status = vi.spyOn(vps, "vpsComputerStatus").mockResolvedValue({ ready: true, managed: true, container_id: "a".repeat(64), sshAlias: "fixture" } as vps.VpsComputerStatus);
  const runner = vi.fn().mockResolvedValue({ stdout: "done", stderr: "" });
  try {
    await runWorkspaceCommand({}, "bot", "echo $(whoami)", runner);
    expect(runner).toHaveBeenCalledWith(expect.arrayContaining(["ssh://fixture", "a".repeat(64), "sh", "-s"]), { input: "echo $(whoami)", timeoutMs: 60000 });
    expect(runner.mock.calls[0][0]).not.toContain("echo $(whoami)");
  } finally { status.mockRestore(); }
});
