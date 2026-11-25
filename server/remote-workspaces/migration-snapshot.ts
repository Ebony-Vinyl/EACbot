import { randomUUID } from "node:crypto";
import type { VpsCommandRunner } from "../vps-computer.ts";

/** Identifies an immutable snapshot retained until migration or recovery is accepted. */
export interface WorkspaceMigrationSnapshot {
  operationId: string;
  imageId: string;
  containerId: string;
  workspaceId: string;
  environmentId: string;
}

/** The runner is bound to the selected daemon and the caller holds its workspace lifecycle lock. */
export async function snapshotStoppedWorkspace(run: VpsCommandRunner, target: {
  containerId: string; containerName: string; workspaceId: string; environmentId: string;
}, operationId: string = randomUUID()): Promise<WorkspaceMigrationSnapshot> {
  if (!/^[a-f0-9-]{36}$/.test(operationId)) throw new Error("Invalid migration operation identity");
  if (!/^[a-f0-9]{64}$/.test(target.containerId) || !/^ws-[a-f0-9-]{36}$/.test(target.workspaceId) || !/^[a-f0-9-]{36}$/i.test(target.environmentId) || !/^eacbot-vps-[a-z0-9]{1,12}-[a-f0-9]{12}$/.test(target.containerName)) throw new Error("Invalid migration source identity");
  const observed = JSON.parse((await run(["inspect", target.containerId])).stdout);
  const source = Array.isArray(observed) && observed.length === 1 ? observed[0] : null;
  if (source?.Id !== target.containerId || source?.State?.Running !== false || source?.State?.Status !== "exited" ||
    !Array.isArray(source.Mounts) || source.Mounts.length !== 0 || source.HostConfig?.Binds?.length || source.HostConfig?.VolumesFrom?.length ||
    source.Config?.Labels?.["com.eacbot.vps"] !== "1" || source.Config.Labels["com.eacbot.container"] !== target.containerName ||
    source.Config.Labels["com.eacbot.environment"] !== target.environmentId) throw new Error("Migration source must be an owned stopped container without mounts");
  const labels = {
    "com.eacbot.migration": operationId,
    "com.eacbot.migration-source": target.containerId,
    "com.eacbot.workspace-data": target.workspaceId,
    "com.eacbot.environment": target.environmentId,
  };
  const result = await run(["commit", ...Object.entries(labels).flatMap(([key, value]) => ["--change", `LABEL ${key}=${value}`]), target.containerId], { timeoutMs: 10 * 60_000 });
  const imageId = result.stdout.trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error("Migration snapshot returned an invalid image identity");
  const images = JSON.parse((await run(["image", "inspect", imageId])).stdout);
  const image = Array.isArray(images) && images.length === 1 ? images[0] : null;
  if (image?.Id !== imageId || Object.keys(image.Config?.Volumes ?? {}).length ||
    Object.entries(labels).some(([key, value]) => image.Config?.Labels?.[key] !== value)) throw new Error("Migration snapshot ownership verification failed");
  return { operationId, imageId, ...target };
}
