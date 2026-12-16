import { inTransaction, type Database } from "../missions/db.ts";
import {
  loadSchedule,
  nextOccurrence,
} from "../../shared/routine-schedules.ts";

export function checkClock(db: Database, boot: number) {
  db.exec(`CREATE TABLE IF NOT EXISTS check_rules(
 id TEXT PRIMARY KEY,bot TEXT NOT NULL,schedule TEXT NOT NULL,due INTEGER,enabled INTEGER NOT NULL DEFAULT 0,
 revision INTEGER NOT NULL DEFAULT 1,reason TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS check_ticks(
 id TEXT NOT NULL REFERENCES check_rules(id),due INTEGER NOT NULL,state TEXT NOT NULL,PRIMARY KEY(id,due));
 UPDATE check_ticks SET state='unknown' WHERE state='claimed'`);
  return (
    now: number,
    check?: (id: string, due: number, revision: number) => Promise<string>,
  ) => {
    if (!check || now < boot + 120000) return;
    const rows = db
      .prepare(
        "SELECT id,due,revision,schedule FROM check_rules WHERE enabled=1 AND due<=? ORDER BY due LIMIT 32",
      )
      .all(now);
    for (const row of rows) {
      const id = String(row.id),
        due = Number(row.due),
        revision = Number(row.revision);
      const schedule = loadSchedule(JSON.parse(String(row.schedule)), now);
      const next =
        schedule && schedule.type !== "limit_reset" && schedule.type !== "once"
          ? nextOccurrence(schedule, now)
          : null;
      const start = inTransaction(db, () => {
        if (!next) {
          db.prepare(
            "UPDATE check_rules SET enabled=0,reason='需要有效的重复计划' WHERE id=?",
          ).run(id);
          return false;
        }
        if (
          db
            .prepare("SELECT 1 FROM check_ticks WHERE id=? AND state='claimed'")
            .get(id)
        )
          return false;
        db.prepare("UPDATE check_rules SET due=? WHERE id=?").run(next, id);
        return !!db
          .prepare("INSERT OR IGNORE INTO check_ticks VALUES(?,?,'claimed')")
          .run(id, due).changes;
      });
      if (start) {
        const finish = (state: string) =>
          db
            .prepare(
              "UPDATE check_ticks SET state=? WHERE id=? AND due=? AND state='claimed'",
            )
            .run(state, id, due);
        void Promise.resolve()
          .then(() => check(id, due, revision))
          .then(finish, () => finish("failed"));
      }
    }
  };
}
