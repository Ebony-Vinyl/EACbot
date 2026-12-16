import { syncPausedRules } from "./activate-rules.ts";
import { parseToolScope } from "../../shared/tool-scope.ts";
import { readJsonBody } from "../http/body.ts";
import type { Router } from "../http/router.ts";
import {
  requireObject,
  requireString,
  requireOneOf,
  rejectUnknownFields,
} from "../http/validate.ts";
import { inTransaction } from "../missions/db.ts";
import type { MissionRuntime } from "../missions/runtime.ts";
import { scanOffline } from "./scan-client.ts";
import { sha, invalid } from "./legacy-source.ts";
import { hashMemoryText } from "./memory.ts";
import type { BotHomes, Profile } from "./home.ts";
import { ApiError } from "../http/errors.ts";
import { bindingInfo, bindService } from "./archive-bindings.ts";

function restrictions(v: Record<string, unknown>) {
  const scope = parseToolScope(v.toolScope);
  const none = scope.ok && scope.scope?.allow?.length === 0;
  const warnings: string[] = [];
  if (!scope.ok) warnings.push("原工具范围无法解析");
  else if (scope.scope?.allow !== undefined || scope.scope?.deny?.length) {
    if (scope.scope.allow !== undefined)
      warnings.push(
        "原来只允许：" + (scope.scope.allow.join("、") || "无工具"),
      );
    if (scope.scope.deny?.length)
      warnings.push("原来禁止：" + scope.scope.deny.join("、"));
  }
  if (
    v.approvalMode === "custom" ||
    (v.approvalMode != null &&
      !["ask", "edits", "auto", "full"].includes(String(v.approvalMode)))
  )
    warnings.push("原自定义审批规则无法照搬");
  if (warnings.length)
    warnings.push(
      "新版默认权限开放 Agent 自带的全部工具和派发提议，按原生规则询问审批",
    );
  return {
    warnings,
    none: !!none,
    strict: !!none && process.env.EAC_CORE_QQ_GUEST_CLAUDE_VERIFIED === "1",
  };
}
export function registerActivation(
  router: Router,
  bots: BotHomes,
  r: MissionRuntime,
) {
  const db = bots.db;
  const path = "/api/v1/legacy/:id";
  const active = () => process.env.EAC_CORE_TAKEOVER === "1";
  function audit(id: string, session: string, decision: unknown) {
    db.prepare("INSERT INTO archive_audit VALUES(?,?,?,?)").run(
      id,
      "owner:" + sha(session),
      new Date().toISOString(),
      JSON.stringify(decision),
    );
  }
  router.get(path + "/services", "owner", (ctx) => ({
    status: 200,
    body: bindingInfo(bots, ctx.params.id!),
  }));
  router.post(path + "/services", "owner", async (ctx) => {
    const id = ctx.params.id!;
    const input = requireObject(await readJsonBody(ctx.req));
    if (!active() || input.confirm !== true) invalid("接管后请逐项确认");
    try {
      const decision = await bindService(bots, id, input);
      audit(id, ctx.caller!.sessionId, decision);
      return { status: 200, body: bindingInfo(bots, id) };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      invalid("绑定失败，请核对服务、授权、原会话和配置");
    }
  });
  router.post(path + "/activate", "owner", async (ctx) => {
    const id = ctx.params.id!;
    const input = requireObject(await readJsonBody(ctx.req));
    rejectUnknownFields(input, [
      "source",
      "copy",
      "version",
      "agent",
      "instance",
      "proof",
      "interrupt",
      "confirm",
      "relax",
      "name",
    ]);
    if (input.copy !== true) invalid("请选择离线副本");
    const source = requireString(input, "source");
    let scan;
    try {
      scan = await scanOffline(source, bots.dataRoot);
    } catch {
      invalid("无法预检离线副本");
    }
    const row = db
      .prepare(
        "SELECT v.*,a.old_id FROM archive_versions v JOIN legacy_archive a ON a.id=v.bot WHERE v.bot=?",
      )
      .get(id);
    if (!row || bots.activation(id)) invalid("档案不存在或已经激活");
    const version =
      input.version === undefined
        ? "first"
        : requireOneOf(input, "version", ["first", "latest"]);
    const found = scan.entries.find(
      (e) => e.kind === "bot" && e.key === row.old_id,
    );
    if (!found || JSON.stringify(found.value) !== row.latest)
      invalid("副本与最新导入版本不符，请重新导入");
    const missing = scan.issues.some((s) => s.startsWith("缺少 runtime.db"));
    const payload = String(row[version]);
    const v = JSON.parse(payload);
    const policy = restrictions(v);
    const agent = requireOneOf(input, "agent", ["claudeCode", "codex"]);
    const instance = requireString(input, "instance");
    const name = (
      input.name === undefined
        ? String(v.name)
        : requireString(input, "name", { maxLength: 128 })
    ).trim();
    if (!name || name.length > 128) invalid("助手名称无效");
    const blocked =
      agent === "codex"
        ? "尚未核实 Codex 全局 MCP 隔离，保持只读"
        : missing
          ? "缺少 runtime.db，无法核实在途任务"
          : !active()
            ? "接管尚未开启，保留只读档案"
            : null;
    const proof = sha(
      JSON.stringify([
        id,
        row.first,
        row.latest,
        source,
        version,
        name,
        agent,
        instance,
        scan.active,
        scan.issues,
        policy,
        blocked,
        ctx.caller!.sessionId,
      ]),
    );
    const report = {
      changed: row.first !== row.latest,
      version,
      name,
      blocked,
      active: scan.active,
      proof,
      warnings: policy.warnings,
      strict: policy.strict,
      reason:
        policy.warnings.length && !policy.strict
          ? "新版本无法按原工具清单限制，默认只读"
          : "",
      tighter:
        v.autoApprove === true ||
        ["auto", "full", "edits"].includes(v.approvalMode),
    };
    if (input.proof === undefined) return { status: 200, body: report };
    if (input.confirm !== true || input.proof !== proof || blocked)
      invalid(blocked ?? "请重新预检并确认");
    if (
      scan.active.length &&
      (input.interrupt !== true ||
        scan.entries.some(
          (e) =>
            e.kind === "assignment" &&
            !db
              .prepare(
                "SELECT 1 FROM legacy_archive WHERE kind='assignment' AND old_id=? AND digest=?",
              )
              .get(e.key, sha(JSON.stringify(e.value))),
        ))
    )
      invalid("请先完成在途任务或明确以中断状态重新导入");
    const relaxed = input.relax === true && policy.warnings.length > 0;
    if (policy.warnings.length && !policy.strict && !relaxed)
      invalid(report.reason);
    const mode = policy.strict && !relaxed ? "none" : "default";
    const profile: Profile = {
      agent: "claudeCode",
      instanceId: instance,
      name,
      skills: v.skills
        .filter((s: { enabled: boolean }) => s.enabled)
        .map((s: { ref: string }) => s.ref),
    };
    bots.requireAvailable(profile);
    if (hashMemoryText(v.soul) !== v.soulHash) invalid("人格摘要不一致");
    inTransaction(db, () => {
      db.prepare("INSERT INTO archive_active VALUES(?,?,?)").run(
        id,
        mode,
        payload,
      );
      db.prepare("INSERT INTO bot_profiles VALUES(?,?,1)").run(
        id,
        JSON.stringify(profile),
      );
      db.prepare("UPDATE bot_souls SET soul=?,soulHash=? WHERE id=?").run(
        v.soul,
        v.soulHash,
        id,
      );
      audit(id, ctx.caller!.sessionId, {
        version,
        mode,
        instance,
        relaxed: relaxed ? policy.warnings : [],
        interrupt: scan.active,
      });
    });
    syncPausedRules(bots,r);
    return { status: 200, body: { activated: true } };
  });
  const tasks = r.contextValue.db;
  tasks.exec(
    "CREATE TABLE IF NOT EXISTS archive_followups(thread TEXT NOT NULL,command TEXT PRIMARY KEY)",
  );
  router.post(path + "/message", "owner", async (ctx) => {
    const input = requireObject(await readJsonBody(ctx.req));
    rejectUnknownFields(input, ["message", "request"]);
    const thread = ctx.params.id!;
    const row = db
      .prepare(
        "SELECT b.id FROM legacy_archive t JOIN legacy_archive b ON b.kind='bot' AND t.owner='bot:'||b.old_id WHERE t.id=? AND t.kind='thread'",
      )
      .get(thread);
    if (!active() || !row || !bots.activation(String(row.id)))
      invalid("请先接管并激活此助手");
    const bot = bots.get(String(row.id));
    const message = requireString(input, "message", { maxLength: 12000 });
    const commandId =
      "archive-" +
      sha(
        JSON.stringify([
          thread,
          requireString(input, "request", { maxLength: 100 }),
        ]),
      );
    tasks
      .prepare("INSERT OR IGNORE INTO archive_followups VALUES(?,?)")
      .run(thread, commandId);
    const result = await r.execute({
      type: "mission.create",
      commandId,
      botId: bot.id,
      botThread: "other",
      agent: bot.agent,
      agentInstanceId: bot.instanceId,
      title: bot.name + " · 归档后续",
      environment: {
        kind: "local",
        id: "local",
        label: "这台电脑",
        authMode: "subscription",
      },
      prompt: message,
    });
    return { status: 200, body: { mission: result.missionId } };
  });
  router.get(path + "/message", "owner", (ctx) => ({
    status: 200,
    body: {
      messages: tasks
        .prepare(
          "SELECT m.id,m.prompt,m.status FROM archive_followups a JOIN commands c ON c.command_id=a.command JOIN missions m ON m.id=c.mission_id WHERE a.thread=? ORDER BY a.rowid DESC LIMIT 100",
        )
        .all(ctx.params.id!),
    },
  }));
}
