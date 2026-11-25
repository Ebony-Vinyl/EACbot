import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { WorkspaceRegistry } from "./registry.ts";
it("persists independent workspaces and protects stale deletion", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspaces-"));
  try {
    const file = join(dir, "workspaces.json");
    const store = new WorkspaceRegistry(file);
    const record = store.create(`vps-${"a".repeat(64)}`, "My workspace");
    expect(new WorkspaceRegistry(file).get(record.id)).toEqual(record);
    expect(() => store.remove(record.id, 0)).toThrow("revision");
    expect(store.get(record.id)).toBeDefined();
    store.remove(record.id, 1);
    expect(new WorkspaceRegistry(file).list()).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it("does not overwrite corrupt persisted state", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspaces-corrupt-"));
  try {
    const file = join(dir, "workspaces.json"); writeFileSync(file, "broken");
    expect(() => new WorkspaceRegistry(file)).toThrow();
    expect(readFileSync(file, "utf8")).toBe("broken");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it("deduplicates a retried creation across reloads", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspaces-retry-"));
  try {
    const file = join(dir, "workspaces.json");
    const host = `vps-${"a".repeat(64)}`;
    const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const first = new WorkspaceRegistry(file).create(host, "Work", id);
    const reopened = new WorkspaceRegistry(file);
    expect(reopened.create(host, "Work", id)).toEqual(first);
    expect(reopened.list()).toHaveLength(1);
    expect(() => reopened.create(host, "Different", id)).toThrow("conflict");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it("does not overwrite a registry changed by another instance", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspaces-stale-"));
  try {
    const file = join(dir, "workspaces.json");
    const first = new WorkspaceRegistry(file); const stale = new WorkspaceRegistry(file);
    first.create(`vps-${"a".repeat(64)}`, "First");
    expect(() => stale.create(`vps-${"a".repeat(64)}`, "Second")).toThrow("changed externally");
    expect(new WorkspaceRegistry(file).list().map(record => record.name)).toEqual(["First"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it("refuses an occupied writer lock without removing it", async () => {
  const { mkdirSync, existsSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "eac-workspaces-lock-"));
  try {
    const file = join(dir, "workspaces.json");
    const registry = new WorkspaceRegistry(file);
    mkdirSync(`${file}.lock`);
    expect(() => registry.create(`vps-${"a".repeat(64)}`, "Work")).toThrow("locked");
    expect(existsSync(`${file}.lock`)).toBe(true);
    expect(existsSync(file)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("persists migration progress and rejects stale, skipped and retargeted updates", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspaces-migration-"));
  try {
    const file = join(dir, "workspaces.json");
    const registry = new WorkspaceRegistry(file);
    const workspace = registry.create(`vps-${"a".repeat(64)}`, "Migration");
    const prepared = { operationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", sourceContainerId: "a".repeat(64), wasRunning: true, phase: "prepared" as const };
    const saved = registry.saveMigration(workspace.id, workspace.revision, prepared);
    expect(new WorkspaceRegistry(file).get(workspace.id)?.migration).toEqual(prepared);
    expect(() => registry.saveMigration(workspace.id, workspace.revision, { ...prepared, phase: "stopped" })).toThrow("revision");
    expect(() => registry.saveMigration(workspace.id, saved.revision, { ...prepared, phase: "copied" })).toThrow();
    expect(() => registry.saveMigration(workspace.id, saved.revision, { ...prepared, sourceContainerId: "b".repeat(64), phase: "stopped" })).toThrow("identity");
    saved.migration!.sourceContainerId = "mutated outside registry";
    expect(registry.get(workspace.id)?.migration?.sourceContainerId).toBe(prepared.sourceContainerId);
    const stopped = registry.saveMigration(workspace.id, saved.revision, { ...prepared, phase: "stopped" });
    expect(new WorkspaceRegistry(file).get(workspace.id)?.migration?.phase).toBe("stopped");
    expect(stopped.revision).toBe(saved.revision + 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("persists one workspace per bot and rejects stale binding changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspaces-bind-"));
  try {
    const file = join(dir, "registry.json"), registry = new WorkspaceRegistry(file);
    const first = registry.create(`vps-${"a".repeat(64)}`, "First");
    const second = registry.create(`vps-${"a".repeat(64)}`, "Second");
    const bound = registry.bindBot(first.id, first.revision, "bot-a");
    expect(new WorkspaceRegistry(file).forBot("bot-a")?.id).toBe(first.id);
    expect(() => registry.bindBot(second.id, second.revision, "bot-a")).toThrow("already bound");
    expect(() => registry.bindBot(first.id, first.revision, null)).toThrow("revision");
    registry.bindBot(first.id, bound.revision, null);
    expect(new WorkspaceRegistry(file).forBot("bot-a")).toBeUndefined();
    expect(registry.bindBot(second.id, second.revision, "bot-a").botId).toBe("bot-a");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("recovers stale bot bindings after deletion without deleting the workspace", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspaces-detach-"));
  try {
    const file = join(dir, "registry.json");
    let registry = new WorkspaceRegistry(file);
    const first = registry.create(`vps-${"a".repeat(64)}`, "Keep my files");
    const second = registry.create(`vps-${"b".repeat(64)}`, "Other workspace");
    const bound = registry.bindBot(first.id, first.revision, "deleted-bot");
    registry.bindBot(second.id, second.revision, "existing-bot");
    registry = new WorkspaceRegistry(file);
    expect(registry.detachMissingBots(new Set(["existing-bot"]))).toBe(1);
    const recovered = new WorkspaceRegistry(file);
    expect(recovered.get(first.id)).toMatchObject({ id: first.id, name: first.name, hostId: first.hostId, revision: bound.revision + 1 });
    expect(recovered.get(first.id)?.botId).toBeUndefined();
    expect(recovered.forBot("existing-bot")?.id).toBe(second.id);
    expect(recovered.list()).toHaveLength(2);
    expect(recovered.detachMissingBots(new Set(["existing-bot"]))).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("requires terminal migration and current revision before allowing another migration", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspaces-finalize-"));
  try {
    const registry = new WorkspaceRegistry(join(dir, "registry.json"));
    const workspace = registry.create(`vps-${"a".repeat(64)}`, "Work");
    const migration = { operationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", sourceContainerId: "a".repeat(64), wasRunning: true, phase: "prepared" as const };
    const prepared = registry.saveMigration(workspace.id, workspace.revision, migration);
    expect(() => registry.finishMigration(workspace.id, prepared.revision)).toThrow("not ready");
    const recovered = registry.saveMigration(workspace.id, prepared.revision, { ...migration, phase: "rolled-back" });
    expect(() => registry.finishMigration(workspace.id, prepared.revision)).toThrow("revision");
    const finished = registry.finishMigration(workspace.id, recovered.revision);
    expect(finished.migration).toBeUndefined();
    expect(registry.saveMigration(workspace.id, finished.revision, { ...migration, operationId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" }).migration?.phase).toBe("prepared");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("persists lifecycle revision before execution and rejects stale requests", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspace-revision-"));
  try {
    const file = join(dir, "registry.json"), registry = new WorkspaceRegistry(file);
    const workspace = registry.create(`vps-${"a".repeat(64)}`, "Power");
    const advanced = registry.advanceRevision(workspace.id, workspace.revision);
    expect(advanced.revision).toBe(workspace.revision + 1);
    expect(new WorkspaceRegistry(file).get(workspace.id)).toEqual(advanced);
    expect(() => registry.advanceRevision(workspace.id, workspace.revision)).toThrow("revision");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("refuses exhausted revisions without writing an unreadable registry", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-workspace-revision-limit-"));
  try {
    const file = join(dir, "registry.json");
    const workspace = new WorkspaceRegistry(file).create(`vps-${"a".repeat(64)}`, "Keep");
    const document = { version: 1, workspaces: [{ ...workspace, revision: Number.MAX_SAFE_INTEGER }] };
    writeFileSync(file, JSON.stringify(document));
    const registry = new WorkspaceRegistry(file);
    expect(() => registry.advanceRevision(workspace.id, Number.MAX_SAFE_INTEGER)).toThrow("cannot advance");
    expect(new WorkspaceRegistry(file).get(workspace.id)?.revision).toBe(Number.MAX_SAFE_INTEGER);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
