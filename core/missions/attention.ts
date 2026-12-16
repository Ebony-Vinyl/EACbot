import { reduceAttention } from "./reduce.ts";
import type { MissionRuntime } from "./runtime.ts";

export function missionAttention(runtime: MissionRuntime, all = false) {
  const db = runtime.contextValue.db;
  const approvals = runtime.records.pendingApprovals(
    runtime.contextValue.now(),
  );
  const pending = new Set(approvals.map((a) => a.missionId));
  const bindings = all ? db.prepare(
    "SELECT id, NULL AS bot FROM missions WHERE status IN ('waiting_input','interrupted') OR id IN (SELECT mission_id FROM approvals WHERE status='pending')"
  ).all() : db
    .prepare(
      `SELECT b.id,b.bot FROM (
        SELECT mission_id AS id,bot_id AS bot FROM bot_threads
        UNION ALL SELECT worker AS id,bot FROM worker_dispatches WHERE worker IS NOT NULL
      ) b JOIN missions m ON m.id=b.id
      WHERE m.status NOT IN ('succeeded','cancelled','failed')`,
    )
    .all();
  const facts = bindings.flatMap((row) => {
    const id = String(row.id);
    const m = runtime.store.getMission(id);
    if (!m || m.privateCheck) return [];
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
  if (all) return facts;
  const quota = db.prepare("SELECT q.mission,q.bot,m.title,q.run FROM quota_watches q JOIN missions m ON m.id=q.mission WHERE q.note='等待主人处理' AND m.status='failed'").all();
  return [...facts,...quota.filter(q=>runtime.store.latestRun(String(q.mission))?.id===q.run).map(q=>({
    id:String(q.mission), bot:String(q.bot), reason:"quota" as const, title:String(q.title),
  }))];
}

export function islandAttention(runtime: MissionRuntime) {
  const items = missionAttention(runtime, true).map(({ id, reason }) => ({ id, reason }));
  const pending = runtime.contextValue.db.prepare(
    "SELECT id, origin FROM worker_dispatches WHERE phase='pending' ORDER BY rowid"
  ).all();
  const privateNotice = runtime.contextValue.db.prepare(
    "SELECT p.mission FROM private_checks p JOIN missions m ON p.mission=m.id WHERE p.viewed=0 AND m.status='succeeded' ORDER BY p.rowid DESC LIMIT 1"
  ).get();
  return [...items, ...(privateNotice ? [{id:String(privateNotice.mission),reason:"private"}] : []), ...pending.map(row => ({ id: String(row.origin), reason: "dispatch", dispatchId: String(row.id) }))];
}
