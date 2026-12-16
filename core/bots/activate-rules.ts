import type { BotHomes } from "./home.ts";
import type { MissionRuntime } from "../missions/runtime.ts";
import { loadSchedule } from "../../shared/routine-schedules.ts";
import { inTransaction } from "../missions/db.ts";
import { importPausedAutomation } from "./automations.ts";

export function syncPausedRules(bots: BotHomes, r: MissionRuntime) {
  if (process.env.EAC_CORE_TAKEOVER !== "1") return;
  const db = r.contextValue.db;
  const rows = bots.db
    .prepare(
      `SELECT a.id,a.payload,b.id AS bot FROM legacy_archive a
 JOIN legacy_archive b ON b.kind='bot' AND a.owner='bot:'||b.old_id
 JOIN archive_active x ON x.bot=b.id WHERE a.kind='automation'`,
    )
    .all();
  inTransaction(db, () => {
    for (const row of rows) {
      const v = JSON.parse(String(row.payload)).definition;
      const schedule = loadSchedule(v.schedule, Date.now());
      if (
        !schedule ||
        schedule.type === "limit_reset" ||
        v.target !== "bot" ||
        v.runOn === "cloud" ||
        v.modelSelection ||
        v.attachments?.length
      )
        continue;
      const id = String(row.id),
        bot = String(row.bot);
      if (v.checks?.length) {
        if (
          !Array.isArray(v.checks) ||
          !v.checks.every(
            (s: unknown) => s === "mail" || s === "calendar" || s === "runs",
          ) ||
          schedule.type === "once"
        )
          continue;
        if (
          db
            .prepare(
              "INSERT OR IGNORE INTO check_rules(id,bot,schedule,reason) VALUES(?,?,?,'导入后暂停')",
            )
            .run(id, bot, JSON.stringify(schedule)).changes
        )
          db.prepare("INSERT INTO check_settings VALUES(?,?,?,?)").run(
            id,
            bots.get(bot).instanceId,
            JSON.stringify(v.checks),
            Date.now(),
          );
      } else if (
        !v.access &&
        !v.deliver &&
        typeof v.prompt === "string" &&
        v.prompt.trim() &&
        typeof v.name === "string"
      ) {
        importPausedAutomation(
          db,
          id,
          bot,
          v.name,
          v.prompt,
          schedule,
          v.runOnStartup === true,
        );
      }
    }
  });
}
