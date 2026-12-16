import { reduceAttention } from "./reduce.ts";
import type { MissionRuntime } from "./runtime.ts";

export function missionAttention(runtime: MissionRuntime) {
  const db = runtime.contextValue.db;
  const approvals = runtime.records.pendingApprovals(
    runtime.contextValue.now(),
  );
  const pending = new Set(approvals.map((a) => a.missionId));
  const bindings = db
    .prepare(
      `SELECT b.id,b.bot FROM (
        SELECT mission_id AS id,bot_id AS bot FROM bot_threads
        UNION ALL SELECT worker AS id,bot FROM worker_dispatches WHERE worker IS NOT NULL
      ) b JOIN missions m ON m.id=b.id
      WHERE m.status NOT IN ('succeeded','cancelled','failed')`,
    )
    .all();
  return bindings.flatMap((row) => {
    const id = String(row.id);
    const m = runtime.store.getMission(id);
    if (!m) return [];
    const input =
      m.activeRunId && m.status === "waiting_input"
        ? runtime.records.pendingInputFor(m.activeRunId)
        : undefined;
    const reason = reduceAttention(
      m,
      pending.has(id),
      !!input && !input.approvalId,
    );
    return reason ? [{ id, bot: String(row.bot), reason, title: m.title }] : [];
  });
}
