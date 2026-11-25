import type { VpsCommandRunner } from "../vps-computer.ts";
import { assertMigrationState, type WorkspaceMigrationState } from "./migration-state.ts";

/** Delete verified migration artifacts, optionally preserving the current terminal-state container. */
export async function removeMigrationArtifacts(run: VpsCommandRunner, workspace: string, name: string, environment: string, migration: WorkspaceMigrationState, preserveContainerId?: string): Promise<void> {
  assertMigrationState(migration);
  if (!["complete", "rolled-back"].includes(migration.phase)) throw new Error("Recover migration before deleting artifacts");
  if (preserveContainerId !== undefined && preserveContainerId !== (migration.phase === "complete" ? migration.replacementContainerId : migration.sourceContainerId)) throw new Error("Invalid retained migration container");
  const inspect = async (kind: "container" | "image", reference: string) => {
    let response;
    try { response = await run([kind, "inspect", reference]); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/no such (object|container|image)/i.test(message) && message.includes(reference)) return null;
      throw error;
    }
    const rows = JSON.parse(response.stdout);
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error("Unexpected migration artifact inspection");
    return rows[0];
  };
  const discovered = (await run(["ps", "-a", "--no-trunc", "--filter", `label=com.eacbot.migration=${migration.operationId}`, "--format", "{{.ID}}"])).stdout.trim().split(/\s+/).filter(Boolean);
  const containers = new Set([migration.sourceContainerId, ...(migration.replacementContainerId ? [migration.replacementContainerId] : []), ...discovered]);
  for (const id of containers) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid migration container identity");
    const container = await inspect("container", id);
    if (!container) continue;
    const labels = container.Config?.Labels;
    if (container.Id !== id || labels?.["com.eacbot.environment"] !== environment || labels?.["com.eacbot.vps"] !== "1" || labels?.["com.eacbot.container"] !== name ||
      (id !== migration.sourceContainerId && labels?.["com.eacbot.migration"] !== migration.operationId)) throw new Error("Migration container ownership changed");
    if (id === preserveContainerId) continue;
    await run(["rm", "-f", id], { timeoutMs: 120_000 });
  }
  const images = (await run(["image", "ls", "--no-trunc", "--quiet", "--filter", `label=com.eacbot.migration=${migration.operationId}`])).stdout.trim().split(/\s+/).filter(Boolean);
  if (migration.snapshotImageId) images.push(migration.snapshotImageId);
  for (const id of new Set(images)) {
    if (!/^sha256:[a-f0-9]{64}$/.test(id)) throw new Error("Invalid migration image identity");
    const image = await inspect("image", id);
    if (!image) continue;
    const labels = image.Config?.Labels;
    if (image.Id !== id || labels?.["com.eacbot.environment"] !== environment || labels?.["com.eacbot.workspace-data"] !== workspace || labels?.["com.eacbot.migration"] !== migration.operationId || labels?.["com.eacbot.migration-source"] !== migration.sourceContainerId) throw new Error("Migration image ownership changed");
    await run(["image", "rm", id], { timeoutMs: 120_000 });
  }
}
