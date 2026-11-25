import type { VpsCommandRunner } from "../vps-computer.ts";
import type { WorkspaceMigrationState } from "./migration-state.ts";

/** Restore names while retaining both containers; the caller owns the workspace lifecycle lock. */
export async function restoreMigrationContainerNames(run: VpsCommandRunner, name: string, environment: string, migration: WorkspaceMigrationState): Promise<void> {
  if (!/^eacbot-vps-[a-z0-9]{1,12}-[a-f0-9]{12}$/.test(name) || !/^[a-f0-9]{64}$/.test(migration.sourceContainerId)) throw new Error("Invalid migration recovery target");
  const inspect = async (reference: string) => {
    const rows = JSON.parse((await run(["inspect", reference])).stdout);
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error("Unexpected migration container inspection");
    return rows[0];
  };
  const owned = (container: any) => container?.Config?.Labels?.["com.eacbot.vps"] === "1" &&
    container.Config.Labels["com.eacbot.container"] === name && container.Config.Labels["com.eacbot.environment"] === environment;
  const source = await inspect(migration.sourceContainerId);
  if (source?.Id !== migration.sourceContainerId || !owned(source) || !Array.isArray(source.Mounts) || source.Mounts.length !== 0) throw new Error("Original migration container ownership changed");
  if (source.Name === `/${name}`) return;
  if (source.Name !== `/eac-migration-source-${migration.sourceContainerId}` || source.State?.Running !== false) throw new Error("Original migration container is not at its recovery location");
  let replacement;
  try { replacement = await inspect(name); }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/no such (object|container)/i.test(message) || !message.includes(name)) throw error;
  }
  if (replacement) {
    if (!/^[a-f0-9]{64}$/.test(replacement.Id) || !owned(replacement) || replacement.Config.Labels["com.eacbot.migration"] !== migration.operationId ||
      (migration.replacementContainerId !== undefined && replacement.Id !== migration.replacementContainerId)) throw new Error("Replacement container ownership changed");
    if (replacement.State?.Running) await run(["stop", replacement.Id], { timeoutMs: 120_000 });
    await run(["rename", replacement.Id, `eac-migration-replaced-${replacement.Id}`]);
  }
  await run(["rename", migration.sourceContainerId, name]);
  const restored = await inspect(name);
  if (restored?.Id !== migration.sourceContainerId || !owned(restored)) throw new Error("Original container name was not restored");
}
