import type { CommandResult } from "../../packages/contracts/commands.ts";
import type { Database } from "./db.ts";

export interface UnresolvedEffect {
  readonly commandId: string;
  readonly missionId: string;
  readonly state: "pending" | "claimed" | "indeterminate";
}

export function enqueueEffect(db: Database, result: CommandResult) {
  if (!db.isTransaction) throw new Error("effect requires the command transaction");
  db.prepare("INSERT INTO effect_outbox(command_id, state) VALUES (?, 'pending')").run(result.commandId);
}

export function unresolvedEffects(db: Database): UnresolvedEffect[] {
  return db.prepare(`SELECT c.command_id AS commandId, c.mission_id AS missionId, e.state
    FROM effect_outbox e JOIN commands c USING(command_id)
    WHERE e.state != 'completed' ORDER BY e.rowid`).all() as unknown as UnresolvedEffect[];
}

export async function dispatchEffect(db: Database, id: string, run: () => Promise<CommandResult>): Promise<CommandResult> {
  if (db.isTransaction) throw new Error("native effects require a committed command");
  const claim = db.prepare(`UPDATE effect_outbox SET state = 'claimed'
    WHERE command_id = ? AND state = 'pending'`).run(id);
  if (claim.changes !== 1) throw new Error("effect is not pending");
  let state = "indeterminate";
  try {
    const result = await run();
    const controls = result.type === "mission.cancel" ? result.affectedRunIds ?? []
      : result.type === "run.interrupt" && result.runId ? [result.runId] : [];
    const pending = controls.some(runId => db.prepare("SELECT 1 FROM runs WHERE id = ? AND control_pending IS NOT NULL").get(runId));
    if (!pending && result.nativeDelivery?.status !== "indeterminate") state = "completed";
    return result;
  } finally {
    db.prepare("UPDATE effect_outbox SET state = ? WHERE command_id = ? AND state = 'claimed'").run(state, id);
  }
}
