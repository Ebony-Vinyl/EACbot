import { randomUUID } from "node:crypto";
import { limitResetOccurrence } from "../../shared/routine-schedules.ts";
import type { MissionRuntime } from "../missions/runtime.ts";
import type { BotHomes } from "./home.ts";
import type { Router } from "../http/router.ts";
import { ApiError } from "../http/errors.ts";
import { readJsonBody } from "../http/body.ts";
import {
  requireObject,
  requireString,
  requireOneOf,
  rejectUnknownFields,
} from "../http/validate.ts";
import { inTransaction } from "../missions/db.ts";

const grace = 12 * 3600000;
type Watch = {
  mission: string;
  bot: string;
  instance: string;
  repeat: string;
  run: string;
  revision: number;
  due: number | null;
  enabled: number;
};
export function registerQuota(
  router: Router,
  r: MissionRuntime,
  bots: BotHomes,
) {
  const db = r.contextValue.db;
  db.exec(`CREATE TABLE IF NOT EXISTS quota_watches(
 mission TEXT PRIMARY KEY REFERENCES missions(id),bot TEXT NOT NULL,instance TEXT NOT NULL,repeat TEXT NOT NULL,
 run TEXT NOT NULL,revision INTEGER NOT NULL,due INTEGER,enabled INTEGER NOT NULL,note TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS quota_windows(
 instance TEXT NOT NULL,due INTEGER NOT NULL,mission TEXT NOT NULL,run TEXT NOT NULL,command TEXT UNIQUE NOT NULL,
 PRIMARY KEY(mission,due));
 CREATE TABLE IF NOT EXISTS quota_queue(instance TEXT PRIMARY KEY, available INTEGER NOT NULL);`);
  if(db.prepare("SELECT 1 FROM pragma_table_info('quota_windows') WHERE name='instance' AND pk=1").get()){
    inTransaction(db,()=>db.exec(`
      ALTER TABLE quota_windows RENAME TO quota_windows_by_instance;
      CREATE TABLE quota_windows(instance TEXT NOT NULL,due INTEGER NOT NULL,mission TEXT NOT NULL,
        run TEXT NOT NULL,command TEXT UNIQUE NOT NULL,PRIMARY KEY(mission,due));
      INSERT INTO quota_windows SELECT * FROM quota_windows_by_instance;
    `));
  }
  const update = db.prepare(
    "UPDATE quota_watches SET note=?,enabled=?,due=NULL WHERE mission=? AND run=?",
  );
  function failure(id: string) {
    const m = r.store.requireMission(id);
    const run = r.store.latestRun(id);
    if (
      !run ||
      m.status !== "failed" ||
      run.error?.code !== "usage_limit" ||
      run.status !== "failed" ||
      m.privateCheck ||
      !m.agentInstanceId ||
      r.store.runsFor(id)[0]?.acceptedCommandId.startsWith("qq-guest:")
    )
      return;
    const reset = db
      .prepare(
        "SELECT json_extract(payload_json,'$.resetsAt') AS at FROM mission_events WHERE run_id=? AND type='run.failed' ORDER BY seq DESC LIMIT 1",
      )
      .get(run.id)?.at;
    return {
      m,
      run,
      due: typeof reset === "number" ? limitResetOccurrence(reset) : null,
    };
  }
  function watch(w: Watch, now: number) {
    const current = failure(w.mission);
    const repeat = Number(w.repeat === "every_reset");
    if (!current || current.run.id !== w.run) {
      if (w.due !== null)
        update.run("原回合已处理，跳过", repeat, w.mission, w.run);
      if (!repeat || !current || current.m.agentInstanceId !== w.instance)
        return;
      db.prepare(
        "UPDATE quota_watches SET run=?,revision=?,due=?,note=? WHERE mission=?",
      ).run(
        current.run.id,
        current.m.revision,
        current.due,
        current.due === null ? "引擎未提供重置时间" : "等待额度重置",
        w.mission,
      );
      return;
    }
    if (w.due === null || w.due > now) return;
    const { m, run } = current;
    const bot = bots.get(w.bot);
    const stop = (note: string) => update.run(note, repeat, m.id, run.id);
    if (
      m.revision !== w.revision ||
      bot.instanceId !== w.instance ||
      m.agentInstanceId !== w.instance ||
      bot.agent !== m.agent
    ) {
      stop("会话或实例已变更，跳过");
      return;
    }
    if (now - w.due > grace) {
      stop("超过 12 小时，已错过");
      return;
    }
    if (
      run.controlPending ||
      r.records.pendingApprovals(r.contextValue.now(), m.id).length ||
      r.records.pendingInputFor(run.id)
    ) {
      stop("有未决控制，跳过");
      return;
    }
    const id = "quota-" + randomUUID();
    const readOnly = !!db
      .prepare("SELECT 1 FROM recovery_checks WHERE run_id=?")
      .get(run.id);
    const resume = !!run.nativeSessionId && r.contextValue.resumeSupported?.(m);
    if (!resume) {
      stop("等待主人处理");
      return;
    }
    const claimed = inTransaction(db, () => {
      if (db.prepare("SELECT 1 FROM quota_queue WHERE instance=? AND available>?").get(w.instance,now)){
        db.prepare("UPDATE quota_watches SET note='等待同实例前序续接' WHERE mission=?").run(m.id);
        return false;
      }
      if (
        !db
          .prepare("INSERT OR IGNORE INTO quota_windows VALUES(?,?,?,?,?)")
          .run(w.instance, w.due!, m.id, run.id, id).changes
      ) {
        stop("本会话重置窗口已处理");
        return false;
      }
      db.prepare("INSERT INTO quota_queue VALUES(?,?) ON CONFLICT(instance) DO UPDATE SET available=excluded.available").run(w.instance,now+60000);
      stop("等待主人处理");
      return true;
    });
    if (!claimed) return;
    void r
      .execute({
        type: "mission.resume",
        commandId: id,
        missionId: m.id,
        expectedRevision: m.revision,
        normalPermissions: !readOnly,
        message: "额度已恢复，请从中断处继续。",
      })
      .catch(() => console.warn("额度续接未完成，请查看任务"));
    if (db.prepare("SELECT 1 FROM commands WHERE command_id=?").get(id))
      stop("已提交续接");
  }
  const path = "/api/v1/bots/:id/limit-reset";
  function view(bot: string) {
    const rules = db
      .prepare(
        "SELECT q.*,m.title FROM quota_watches q JOIN missions m ON q.mission=m.id WHERE q.bot=?",
      )
      .all(bot);
    const candidates = db
      .prepare(
        "SELECT b.mission_id FROM bot_threads b JOIN missions m ON b.mission_id=m.id WHERE b.bot_id=? AND m.status='failed'",
      )
      .all(bot)
      .flatMap((row) => {
        const f = failure(String(row.mission_id));
        return f
          ? [{ mission: f.m.id, title: f.m.title, run: f.run.id, due: f.due }]
          : [];
      });
    return { status: 200, body: { rules, candidates } };
  }
  router.get(path, "owner", (ctx) => view(bots.get(ctx.params.id!).id));
  router.post(path, "owner", async (ctx) => {
    const input = requireObject(await readJsonBody(ctx.req));
    rejectUnknownFields(input, ["mission", "run", "repeat"]);
    const bot = bots.get(ctx.params.id!);
    const mission = requireString(input, "mission"),
      run = requireString(input, "run");
    const mode = requireOneOf(input, "repeat", [
      "once",
      "every_reset",
      "pause",
    ]);
    if (mode === "pause") {
      if (
        !db
          .prepare(
            "UPDATE quota_watches SET enabled=0,due=NULL,note='已暂停' WHERE bot=? AND mission=? AND run=?",
          )
          .run(bot.id, mission, run).changes
      )
        throw new ApiError("revision_conflict", "请刷新自动化", 409);
    } else {
      if (
        !db
          .prepare("SELECT 1 FROM bot_threads WHERE mission_id=? AND bot_id=?")
          .get(mission, bot.id)
      )
        throw new ApiError("not_found", "未找到会话", 404);
      const f = failure(mission);
      if (
        !f ||
        f.run.id !== run ||
        f.m.agentInstanceId !== bot.instanceId ||
        f.m.agent !== bot.agent ||
        !f.due
      )
        throw new ApiError(
          "invalid_request",
          "请核对实例、额度时间和原回合",
          409,
        );
      db.prepare(
        "INSERT INTO quota_watches VALUES(?,?,?,?,?,?,?,1,'等待额度重置') ON CONFLICT(mission) DO UPDATE SET instance=excluded.instance,repeat=excluded.repeat,run=excluded.run,revision=excluded.revision,due=excluded.due,enabled=1,note=excluded.note",
      ).run(mission, bot.id, bot.instanceId, mode, run, f.m.revision, f.due);
    }
    return view(bot.id);
  });
  return (now: number) => {
    for (const w of db
      .prepare("SELECT * FROM quota_watches WHERE enabled=1 ORDER BY due,rowid")
      .all() as Watch[]) {
      try {
        watch(w, now);
      } catch {
        update.run("无法核对原会话，已暂停", 0, w.mission, w.run);
      }
    }
  };
}

export function archiveQuotaAttention(bots: BotHomes) {
  return bots.db.prepare(`
    SELECT a.id,b.id AS bot,json_extract(a.payload,'$.definition.name') AS title
    FROM legacy_archive a JOIN legacy_archive b ON b.kind='bot' AND a.owner='bot:'||b.old_id
    WHERE a.kind='automation' AND json_extract(a.payload,'$.definition.enabled')=1
      AND json_extract(a.payload,'$.definition.schedule.type')='limit_reset'
      AND json_type(a.payload,'$.definition.schedule.at')='integer'
      AND json_extract(a.payload,'$.definition.schedule.at') BETWEEN 1 AND ?
      AND NOT EXISTS(SELECT 1 FROM bot_profiles p WHERE p.id=b.id)
  `).all(Date.now()).map(row=>({
    id:String(row.id), bot:String(row.bot), title:String(row.title??"额度重置"), reason:"archived_quota",
  }));
}
