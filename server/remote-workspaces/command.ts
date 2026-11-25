import { supportsWorkspaceCapability } from "./access.ts";
import type { AppConfig } from "../config.ts";
import { defaultRunner, vpsComputerStatus, vpsDockerArgs, type VpsCommandRunner } from "../vps-computer.ts";
import { VM_WORKSPACE_GUEST } from "../container-computer.ts";

export async function runWorkspaceCommand(cfg: AppConfig, botId: string, command: string, runner: VpsCommandRunner = defaultRunner) {
  if (!command.trim() || command.includes("\0") || Buffer.byteLength(command) > 64 * 1024) {
    throw Object.assign(new Error("command must contain 1 to 65536 bytes without NUL"), { status: 400 });
  }
  return runWorkspaceScript(cfg, botId, command, runner);
}

export async function runWorkspaceScript(cfg: AppConfig, botId: string, command: string, runner: VpsCommandRunner = defaultRunner) {
  if (!command.trim() || command.includes("\0") || Buffer.byteLength(command) > 512 * 1024) throw new Error("workspace script exceeds transport limits");
  const status = await vpsComputerStatus(cfg, botId, runner);
  if (!supportsWorkspaceCapability(status, "terminal") || !status.container_id || !status.sshAlias) {
    throw Object.assign(new Error("workspace is not ready for commands"), { status: 409 });
  }
  return runner(vpsDockerArgs(status.sshAlias, [
    "exec", "-i", "--user", "cua", "--workdir", VM_WORKSPACE_GUEST,
    "-e", "HOME=/home/cua", "-e", "DISPLAY=:1", status.container_id, "sh", "-s",
  ]), { input: command, timeoutMs: 60_000 });
}
