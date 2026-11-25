import { createHash } from "node:crypto";
import type { VpsCommandRunner } from "../vps-computer.ts";

const OWNER = "com.eacbot.workspace-data";
const ENVIRONMENT = "com.eacbot.environment";

export function isWorkspaceVolumeMount(mounts: unknown, name: string): boolean {
  if (!Array.isArray(mounts) || mounts.length !== 1) return false;
  const mount = mounts[0];
  return mount?.Type === "volume" && mount.Name === name && mount.Destination === "/home/cua/workspace" && mount.RW === true;
}

export function workspaceVolumeName(environment: string, workspace: string): string {
  if (!environment || !/^ws-[a-f0-9-]{36}$/.test(workspace)) throw new Error("Invalid workspace volume identity");
  return `eacbot-data-${createHash("sha256").update(JSON.stringify([environment, workspace])).digest("hex")}`;
}

export function assertWorkspaceVolume(value: unknown, environment: string, workspace: string): void {
  const volume = value as { Name?: unknown; Driver?: unknown; Scope?: unknown; Options?: unknown; Labels?: Record<string, unknown> } | null;
  if (!volume || volume.Name !== workspaceVolumeName(environment, workspace) || volume.Driver !== "local" || volume.Scope !== "local" ||
    (volume.Options !== null && (typeof volume.Options !== "object" || Array.isArray(volume.Options) || Object.keys(volume.Options).length !== 0)) ||
    volume.Labels?.[OWNER] !== workspace || volume.Labels?.[ENVIRONMENT] !== environment) {
    throw new Error("Workspace volume ownership or storage configuration does not match");
  }
}

/** The runner must already be bound to the selected remote Docker daemon. */
export async function ensureWorkspaceVolume(run: VpsCommandRunner, environment: string, workspace: string): Promise<string> {
  const name = workspaceVolumeName(environment, workspace);
  await run(["volume", "create", "--driver", "local", "--label", `${OWNER}=${workspace}`, "--label", `${ENVIRONMENT}=${environment}`, name]);
  const result = await run(["volume", "inspect", name]);
  const volumes: unknown = JSON.parse(result.stdout);
  if (!Array.isArray(volumes) || volumes.length !== 1) throw new Error("Workspace volume inspection returned an unexpected result");
  assertWorkspaceVolume(volumes[0], environment, workspace);
  return name;
}

export async function removeWorkspaceVolume(run: VpsCommandRunner, environment: string, workspace: string): Promise<void> {
  const name = workspaceVolumeName(environment, workspace);
  let result;
  try { result = await run(["volume", "inspect", name], { timeoutMs: 30_000 }); }
  catch (error) {
    if (error instanceof Error && /no such volume/i.test(error.message) && error.message.includes(name)) return;
    throw error;
  }
  const volumes = JSON.parse(result.stdout);
  if (!Array.isArray(volumes) || volumes.length !== 1) throw new Error("Unexpected workspace volume inspection");
  assertWorkspaceVolume(volumes[0], environment, workspace);
  await run(["volume", "rm", name], { timeoutMs: 30_000 });
}
