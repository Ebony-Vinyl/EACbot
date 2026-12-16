import {boundChecks} from "./bound-checks.ts";
import {privateRules} from "./private-rules.ts";
import { checkClock } from "./check-clock.ts";
import {registerQuota} from "./quota.ts";
import { randomUUID } from "node:crypto";
import {
  loadSchedule,
  nextOccurrence,
  type RoutineSchedule,
} from "../../shared/routine-schedules.ts";
import { latestIntervalOccurrence } from "../../shared/routine-intervals.ts";
import { inTransaction, type Database } from "../missions/db.ts";
import type { MissionRuntime } from "../missions/runtime.ts";
import type { BotHomes } from "./home.ts";
import { ApiError } from "../http/errors.ts";
import { readJsonBody } from "../http/body.ts";
import type { Router } from "../http/router.ts";
import {
  requireObject,
  requireString,
  rejectUnknownFields,
} from "../http/validate.ts";

type Rule = {
  id: string;
  bot: string;
  title: string;
  prompt: string;
  schedule: string;
  enabled: number;
  startup: number;
  due: number | null;
  revision: number;
  legacy: string | null;
  instance: string;
  agent: string;
};
const grace = 12 * 60 * 60_000;
function invalid(): never {
  throw new ApiError(
    "invalid_request",
    "请核对触发时间、实例和自动化版本",
    400,
  );
}
function parse(input: unknown, now: number) {
  if (input === null) return null;
  const schedule = loadSchedule(input, now);
  if (
    !schedule ||
    schedule.type === "limit_reset" ||
    (schedule.type === "once" &&
      (!Number.isSafeInteger(schedule.at) ||
        Math.abs(schedule.at) > 8640000000000000))
  )
    invalid();
  return schedule;
}
function first(s: RoutineSchedule | null, now: number) {
  return !s ? null : s.type === "once" ? s.at : nextOccurrence(s, now);
}
export function importPausedAutomation(
  db: Database,
  oldId: string,
  bot: string,
  title: string,
  prompt: string,
  schedule: unknown,
  startup: boolean,
) {
  if (!oldId.trim()) invalid();
  const s = parse(schedule, Date.now());
  db.prepare(
    "INSERT INTO bot_rules(id,bot,title,prompt,schedule,startup,legacy) VALUES(?,?,?,?,?,?,?) ON CONFLICT(bot,legacy) DO NOTHING",
  ).run(
    randomUUID(),
    bot,
    title,
    prompt,
    JSON.stringify(s),
    Number(startup),
    oldId,
  );
}
export function registerAutomations(
  router: Router,
  r: MissionRuntime,
  bots: BotHomes,
  beforeSchedule?:()=>void,
) {
  const db = r.contextValue.db;
  db.exec(`CREATE TABLE IF NOT EXISTS bot_rules(
 id TEXT PRIMARY KEY,bot TEXT NOT NULL,title TEXT NOT NULL,prompt TEXT NOT NULL,schedule TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 0,startup INTEGER NOT NULL,due INTEGER,revision INTEGER NOT NULL DEFAULT 1,
 instance TEXT,agent TEXT,legacy TEXT,UNIQUE(bot,legacy));
 CREATE TABLE IF NOT EXISTS deleted_rules(id TEXT PRIMARY KEY REFERENCES bot_rules(id));
 CREATE TABLE IF NOT EXISTS bot_fires(
 id TEXT PRIMARY KEY,rule TEXT NOT NULL REFERENCES bot_rules(id),at INTEGER NOT NULL,source TEXT NOT NULL,state TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS fires_rule ON bot_fires(rule,at);
 UPDATE bot_fires SET state=CASE WHEN EXISTS(SELECT 1 FROM commands WHERE command_id=bot_fires.id) THEN 'sent' ELSE 'unknown' END WHERE state='claimed'`);
  const quota = registerQuota(router,r,bots);
  const checks = checkClock(db,Date.now());
  const check = privateRules(router,r,bots,boundChecks(bots.dataRoot));
  const path = "/api/v1/bots/:id/automations";
  const launch = process.env.EAC_CORE_LAUNCH_ID || randomUUID();
  db.exec(
    "CREATE TABLE IF NOT EXISTS automation_launch(singleton INTEGER PRIMARY KEY CHECK(singleton=1), launch TEXT NOT NULL)",
  );
  const startupDue =
    db
      .prepare(
        "INSERT INTO automation_launch VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET launch=excluded.launch WHERE launch<>excluded.launch",
      )
      .run(launch).changes !== 0;
  function fire(
    rule: Rule,
    source: "manual" | "schedule" | "startup",
    request: string,
    now: number,
  ) {
    const due = source === "schedule" ? rule.due! : now;
    const id = "automation-" + rule.id + "-" + source + "-" + request;
    const s = parse(JSON.parse(rule.schedule), now);
    const missed = source === "schedule" && now - due > grace;
    const at =
      source === "schedule" && !missed && s?.type === "interval"
        ? (latestIntervalOccurrence(s, now) ?? due)
        : due;
    const accepted = inTransaction(db, () => {
      if (
        !rule.enabled ||
        !db
          .prepare(
            "SELECT 1 FROM bot_rules WHERE id=? AND enabled=1 AND revision=? AND due IS ?",
          )
          .get(rule.id, rule.revision, rule.due)
      )
        return false;
      if (db.prepare("SELECT 1 FROM bot_fires WHERE id=?").get(id))
        return false;
      const busy = db
        .prepare(
          `SELECT 1 FROM bot_fires f LEFT JOIN commands c ON c.command_id=f.id LEFT JOIN missions m ON c.mission_id=m.id
 WHERE f.rule=? AND (f.state='claimed' OR m.status NOT IN ('succeeded','failed','cancelled'))`,
        )
        .get(rule.id);
      if (busy && source === "manual")
        throw new ApiError("busy", "已有运行中的任务", 409);
      if (source === "schedule") {
        const next = s ? nextOccurrence(s, now) : null;
        db.prepare(
          "UPDATE bot_rules SET due=?,enabled=?,revision=revision+1 WHERE id=?",
        ).run(next, Number(next !== null), rule.id);
      }
      db.prepare("INSERT INTO bot_fires VALUES(?,?,?,?,?)").run(
        id,
        rule.id,
        at,
        source,
        missed ? "missed" : busy ? "busy" : "claimed",
      );
      return !missed && !busy;
    });
    if (!accepted) return;
    const mark = (state: string) =>
      db.prepare("UPDATE bot_fires SET state=? WHERE id=?").run(state, id);
    try {
      const b = bots.get(rule.bot);
      if (b.instanceId !== rule.instance || b.agent !== rule.agent) invalid();
      const result = r.execute({
        type: "mission.create",
        commandId: id,
        title: rule.title,
        prompt: rule.prompt,
        botId: b.id,
        botThread: "other",
        agent: b.agent,
        agentInstanceId: b.instanceId,
        environment: {
          kind: "local",
          id: "local",
          label: "这台电脑",
          authMode: "subscription",
        },
      });
      mark(
        db.prepare("SELECT 1 FROM commands WHERE command_id=?").get(id)
          ? "sent"
          : "failed",
      );
      void result.catch(() => console.warn("自动化派发未完成，请核对任务记录"));
    } catch {
      mark("failed");
    }
  }
  function tick(startup = false) {
    const now = Date.now();
    quota(now);
    checks(now,check);
    for (const rule of db
      .prepare(
        "SELECT * FROM bot_rules WHERE enabled=1 AND (due<=? OR (?=1 AND startup=1))",
      )
      .all(now, Number(startup)) as Rule[]) {
      try {
        if (rule.due !== null && rule.due <= now)
          fire(rule, "schedule", String(rule.due), now);
        else if (startup) fire(rule, "startup", launch, now);
      } catch {
        db.prepare(
          "UPDATE bot_rules SET enabled=0,revision=revision+1 WHERE id=?",
        ).run(rule.id);
      }
    }
  }
  function view(bot: string) {
    const rules = db
      .prepare(
        "SELECT id,title,prompt,schedule,enabled,startup,due,revision FROM bot_rules WHERE bot=? AND id NOT IN (SELECT id FROM deleted_rules) ORDER BY rowid DESC",
      )
      .all(bot);
    const fires = db
      .prepare(
        `SELECT f.rule,f.at,f.source,coalesce(m.status,f.state) AS state,c.mission_id AS mission FROM bot_fires f JOIN bot_rules b ON b.id=f.rule LEFT JOIN commands c ON c.command_id=f.id LEFT JOIN missions m ON m.id=c.mission_id WHERE b.bot=? ORDER BY f.rowid DESC LIMIT 100`,
      )
      .all(bot);
    return { status: 200, body: { rules, fires } };
  }
  router.get(path, "owner", (ctx) => view(bots.get(ctx.params.id!).id));
  router.post(path, "owner", async (ctx) => {
    const input = requireObject(await readJsonBody(ctx.req));
    rejectUnknownFields(input, ["title", "prompt", "schedule", "startup"]);
    const b = bots.get(ctx.params.id!);
    const title = requireString(input, "title", { maxLength: 160 }).trim();
    const prompt = requireString(input, "prompt", { maxLength: 12000 }).trim();
    const s = parse(input.schedule, Date.now());
    if (!title || !prompt) invalid();
    db.prepare(
      "INSERT INTO bot_rules(id,bot,title,prompt,schedule,startup) VALUES(?,?,?,?,?,?)",
    ).run(
      randomUUID(),
      b.id,
      title,
      prompt,
      JSON.stringify(s),
      Number(input.startup === true),
    );
    return view(b.id);
  });
  router.post(path + "/:rule", "owner", async (ctx) => {
    const input = requireObject(await readJsonBody(ctx.req));
    rejectUnknownFields(input, [
      "action",
      "revision",
      "request",
      "title",
      "prompt",
      "schedule",
      "startup",
    ]);
    const b = bots.get(ctx.params.id!);
    const rule = db
      .prepare(
        "SELECT * FROM bot_rules WHERE bot=? AND id=? AND id NOT IN (SELECT id FROM deleted_rules)",
      )
      .get(b.id, ctx.params.rule!) as Rule | undefined;
    if (!rule || input.revision !== rule.revision) invalid();
    const now = Date.now();
    if (input.action === "delete" || input.action === "edit") {
      if (rule.legacy !== null) invalid();
      if (input.action === "delete") {
        inTransaction(db, () => {
          if (
            !db
              .prepare(
                "UPDATE bot_rules SET enabled=0,due=NULL,prompt='',schedule='null',startup=0,revision=revision+1 WHERE id=? AND revision=?",
              )
              .run(rule.id, rule.revision).changes
          )
            invalid();
          db.prepare("INSERT INTO deleted_rules VALUES(?)").run(rule.id);
        });
      } else {
        const title = requireString(input, "title", { maxLength: 160 }).trim();
        const prompt = requireString(input, "prompt", {
          maxLength: 12000,
        }).trim();
        const schedule = parse(input.schedule, now);
        if (!title || !prompt || typeof input.startup !== "boolean") invalid();
        if (
          !db
            .prepare(
              "UPDATE bot_rules SET enabled=0,due=NULL,title=?,prompt=?,schedule=?,startup=?,revision=revision+1 WHERE id=? AND revision=?",
            )
            .run(
              title,
              prompt,
              JSON.stringify(schedule),
              Number(input.startup),
              rule.id,
              rule.revision,
            ).changes
        )
          invalid();
      }
    } else if (input.action === "run") {
      if (!rule.enabled) invalid();
      fire(
        rule,
        "manual",
        requireString(input, "request", { maxLength: 100 }),
        now,
      );
    } else {
      const enable = input.action === "enable";
      if (enable && rule.legacy !== null && (process.env.EAC_CORE_TAKEOVER!=="1" || !bots.activation(b.id)))
        throw new ApiError(
          "legacy_readonly",
          "切换完成前，导入的自动化只能查看",
          409,
        );
      if ((!enable && input.action !== "pause") || enable === !!rule.enabled)
        invalid();
      const s = parse(JSON.parse(rule.schedule), now);
      const due = enable ? first(s, now) : null;
      if (
        enable &&
        s?.type === "once" &&
        db
          .prepare(
            "SELECT 1 FROM bot_fires WHERE rule=? AND source='schedule' AND at=?",
          )
          .get(rule.id, s.at)
      )
        invalid();
      db.prepare(
        "UPDATE bot_rules SET enabled=?,due=?,instance=?,agent=?,revision=revision+1 WHERE id=? AND revision=?",
      ).run(Number(enable), due, b.instanceId, b.agent, rule.id, rule.revision);
    }
    return view(b.id);
  });
  beforeSchedule?.();
  tick(startupDue);
  const timer = setInterval(() => {
    try {
      tick();
    } catch {
      console.warn("自动化调度暂不可用");
    }
  }, 15000);
  timer.unref();
  return () => clearInterval(timer);
}
