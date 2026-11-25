/** Persisted before and after remote mutations so recovery can inspect the exact resources. */
export interface WorkspaceMigrationState {
  operationId: string;
  sourceContainerId: string;
  wasRunning: boolean;
  phase: "prepared" | "stopped" | "snapshotted" | "copied" | "switching" | "replaced" | "complete" | "rolled-back";
  snapshotImageId?: string;
  volumeName?: string;
  replacementContainerId?: string;
}

const PHASES = ["prepared", "stopped", "snapshotted", "copied", "switching", "replaced", "complete", "rolled-back"];
export function assertMigrationState(value: unknown): asserts value is WorkspaceMigrationState {
  const state = value as WorkspaceMigrationState | null;
  if (!state || !/^[a-f0-9-]{36}$/.test(state.operationId) || !/^[a-f0-9]{64}$/.test(state.sourceContainerId) || typeof state.wasRunning !== "boolean" || !PHASES.includes(state.phase)) throw new Error("Invalid migration state");
  if (state.snapshotImageId !== undefined && !/^sha256:[a-f0-9]{64}$/.test(state.snapshotImageId)) throw new Error("Invalid migration snapshot");
  if (state.volumeName !== undefined && !/^eacbot-data-[a-f0-9]{64}$/.test(state.volumeName)) throw new Error("Invalid migration volume");
  if (state.replacementContainerId !== undefined && !/^[a-f0-9]{64}$/.test(state.replacementContainerId)) throw new Error("Invalid replacement container");
  if (["snapshotted", "copied", "switching", "replaced", "complete"].includes(state.phase) && !state.snapshotImageId) throw new Error("Migration snapshot is missing");
  if (["copied", "switching", "replaced", "complete"].includes(state.phase) && !state.volumeName) throw new Error("Migration volume is missing");
  if (["replaced", "complete"].includes(state.phase) && !state.replacementContainerId) throw new Error("Replacement container is missing");
}

export function assertMigrationTransition(previous: WorkspaceMigrationState | undefined, next: WorkspaceMigrationState): void {
  assertMigrationState(next);
  if (!previous) {
    if (next.phase !== "prepared") throw new Error("Migration must begin with preparation");
    return;
  }
  for (const key of ["operationId", "sourceContainerId", "wasRunning", "snapshotImageId", "volumeName", "replacementContainerId"] as const) {
    if (previous[key] !== undefined && previous[key] !== next[key]) throw new Error("Migration resource identity changed");
  }
  if (JSON.stringify(previous) === JSON.stringify(next)) return;
  if (previous.phase === "rolled-back" || (next.phase !== "rolled-back" && PHASES.indexOf(next.phase) !== PHASES.indexOf(previous.phase) + 1)) throw new Error("Invalid migration phase transition");
}
