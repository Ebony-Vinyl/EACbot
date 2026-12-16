import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { executeCommand } from "./command-service.ts";
import { migrate, openDatabase } from "./db.ts";
import { createFixture, environment, type Fixture } from "./fixture.ts";
import { dispatchEffect } from "./outbox.ts";
import { threadItems } from "./thread-store.ts";

const fixtures: Fixture[] = [];
function setup(path?: string) {
  const f = createFixture(path);
  fixtures.push(f);
  return f;
}
afterEach(() => {
  while (fixtures.length) fixtures.pop()!.close();
});

const command = { type: "mission.create", commandId: "start", title: "test", prompt: "test", agent: "hermes", environment: environment() } as const;

it("rolls back the projection, receipts and effects if enqueue fails", async () => {
  const f = setup();
  const db = f.runtime.contextValue.db;
  const start = vi.spyOn(f.adapters.adapter("hermes"), "start");
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON effect_outbox BEGIN SELECT RAISE(ABORT, 'outbox failure'); END");
  await expect(f.runtime.execute(command)).rejects.toThrow("outbox failure");
  expect(start).not.toHaveBeenCalled();
  for (const table of ["missions", "runs", "commands", "mission_events", "projects", "workspaces", "threads", "turn_items", "effect_outbox"]) {
    expect(db.prepare("SELECT count(*) AS n FROM " + table).get()?.n).toBe(0);
  }
});

it("exposes the committed claim to another connection before starting and never delivers a replay", async () => {
  const f = setup();
  const observer = openDatabase(join(f.dir, "missions.db"));
  try {
    const adapter = f.adapters.adapter("hermes");
    const original = adapter.start.bind(adapter);
    const seen: unknown[] = [];
    const start = vi.spyOn(adapter, "start").mockImplementation((request, sink) => {
      seen.push(observer.prepare("SELECT state FROM effect_outbox JOIN commands USING(command_id)").get()?.state);
      return original(request, sink);
    });
    const [first, replay] = await Promise.all([f.runtime.execute(command), f.runtime.execute(command)]);
    expect(seen).toEqual(["claimed"]);
    expect(start).toHaveBeenCalledOnce();
    expect(replay).toMatchObject({ missionId: first.missionId, replayed: true });
    expect(observer.prepare("SELECT state FROM effect_outbox").get()?.state).toBe("completed");
    expect(f.runtime.recover().unresolvedEffects).toEqual([]);
  } finally {
    observer.close();
  }
});

it("surfaces unclaimed and uncertain work across reopening without starting it", async () => {
  const f = setup();
  const ctx = f.runtime.contextValue;
  const accepted = executeCommand(ctx, command);
  const path = join(f.dir, "missions.db");
  const other = setup(path);
  expect(other.runtime.recover().unresolvedEffects).toMatchObject([{ commandId: "start", state: "pending" }]);
  await expect(dispatchEffect(ctx.db, "start", async () => { throw new Error("lost confirmation"); })).rejects.toThrow("lost confirmation");
  const worker = vi.fn(async () => accepted);
  await expect(dispatchEffect(other.runtime.contextValue.db, "start", worker)).rejects.toThrow("not pending");
  expect(worker).not.toHaveBeenCalled();
  expect(other.runtime.recover().unresolvedEffects).toMatchObject([{ state: "indeterminate" }]);
  const start = vi.spyOn(other.adapters.adapter("hermes"), "start");
  expect(await other.runtime.execute(command)).toMatchObject({ replayed: true });
  expect(start).not.toHaveBeenCalled();
});

it("backfills legacy logs once, preserving mission boundaries and leaving unknown paths unset", async () => {
  const { runtime } = setup();
  const db = runtime.contextValue.db;
  const a = await runtime.execute(command);
  const b = await runtime.execute({ ...command, commandId: "other" });
  const history = runtime.log.events(a.missionId);
  db.exec("DROP TRIGGER project_turn_item; DROP TABLE turn_items; DROP TABLE threads; DROP TABLE workspaces; DROP TABLE projects; DROP TABLE effect_outbox");
  migrate(db);
  migrate(db);
  const first = runtime.store.requireMission(a.missionId);
  const second = runtime.store.requireMission(b.missionId);
  expect(first.threadId).not.toEqual(second.threadId);
  expect(first.workspaceId).toEqual(second.workspaceId);
  expect(db.prepare("SELECT directory FROM workspaces").get()?.directory).toBeNull();
  expect(threadItems(db, first.threadId!)).toEqual(history);
  expect(threadItems(db, first.threadId!, history[0]!.seq)).toEqual(history.slice(1));
  expect(runtime.recover().unresolvedEffects).toEqual([]);
});

it("refuses nested dispatch and never reclaims work after a crash at the native boundary", async () => {
  const f = setup();
  const ctx = f.runtime.contextValue;
  const accepted = executeCommand(ctx, command);
  const worker = vi.fn(async () => accepted);
  const nested = ctx.store.transaction(() => dispatchEffect(ctx.db, command.commandId, worker));
  await expect(nested).rejects.toThrow("committed");
  ctx.db.exec("UPDATE effect_outbox SET state = 'claimed'");
  const reopened = setup(join(f.dir, "missions.db"));
  expect(reopened.runtime.recover().unresolvedEffects).toMatchObject([{ state: "claimed" }]);
  await expect(dispatchEffect(reopened.runtime.contextValue.db, command.commandId, worker)).rejects.toThrow("not pending");
  expect(worker).not.toHaveBeenCalled();
});

it("keeps an unconfirmed interrupt visible for reconciliation", async () => {
  const f = setup();
  const { missionId } = await f.runtime.execute(command);
  const mission = f.runtime.store.requireMission(missionId);
  vi.spyOn(f.adapters.adapter("hermes"), "interrupt").mockRejectedValueOnce(new Error("unconfirmed"));
  await f.runtime.execute({ type: "run.interrupt", commandId: "interrupt", missionId, expectedRevision: mission.revision });
  expect(f.runtime.recover().unresolvedEffects).toMatchObject([{ commandId: "interrupt", state: "indeterminate" }]);
});

it("never starts native work when SQLite rejects the final commit", async () => {
  const f = setup();
  const db = f.runtime.contextValue.db;
  const start = vi.spyOn(f.adapters.adapter("hermes"), "start");
  db.exec(`CREATE TABLE deferred_failure (id TEXT REFERENCES missions(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER reject_commit AFTER INSERT ON effect_outbox BEGIN
      INSERT INTO deferred_failure VALUES ('missing');
    END`);
  await expect(f.runtime.execute(command)).rejects.toThrow(/foreign key/i);
  expect(start).not.toHaveBeenCalled();
  expect(f.runtime.store.listMissions()).toEqual([]);
  expect(f.runtime.recover().unresolvedEffects).toEqual([]);
  db.exec("DROP TRIGGER reject_commit");
  expect(await f.runtime.execute(command)).toMatchObject({ replayed: false });
  expect(start).toHaveBeenCalledOnce();
});
