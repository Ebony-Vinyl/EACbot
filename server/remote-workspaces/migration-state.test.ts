import { expect, it } from "vitest";
import { assertMigrationTransition, type WorkspaceMigrationState } from "./migration-state.ts";
it("allows an explicit completed migration rollback without changing resource identities", () => {
  const complete: WorkspaceMigrationState = { operationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", sourceContainerId: "a".repeat(64), wasRunning: true, phase: "complete", snapshotImageId: `sha256:${"b".repeat(64)}`, volumeName: `eacbot-data-${"c".repeat(64)}`, replacementContainerId: "d".repeat(64) };
  const rollback = { ...complete, phase: "rolled-back" as const };
  expect(() => assertMigrationTransition(complete, rollback)).not.toThrow();
  expect(() => assertMigrationTransition(complete, { ...rollback, sourceContainerId: "e".repeat(64) })).toThrow("identity");
  expect(() => assertMigrationTransition(rollback, complete)).toThrow("transition");
});
