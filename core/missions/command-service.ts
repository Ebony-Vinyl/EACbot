import { bindBot } from "../bots/threads.ts";
import { workspacePolicy } from "./run-policy.ts";
import { enqueueEffect } from "./outbox.ts";
import type { AgentCapabilities, AgentKind } from "../../packages/contracts/agents.ts";
import type { CommandResult, MissionCommand } from "../../packages/contracts/commands.ts";
import { CommandError } from "../../packages/contracts/commands.ts";
import { isTerminalMissionStatus } from "../../packages/contracts/mission-status.ts";
import { isTerminalRunStatus } from "../../packages/contracts/run.ts";
import { requestHash } from "./command-registry.ts";
import type { MissionContext } from "./ingest.ts";
import { commandResult, wakeParentIfReady } from "./ingest.ts";

/** Executes one command exactly once. The durable record is written in the same
 * transaction as the state change, so a crash either keeps both or neither. */
export function executeCommand(ctx: MissionContext, command: MissionCommand): CommandResult {
  const environment = command.type === "mission.create" ? command.environment : ctx.store.getMission(command.missionId)?.environment;
  const cleanup = command.type === "run.interrupt" ||
    (command.type === "run.reconcile" && (command.action === "cancel" || command.action === "abandon"));
  if (command.type !== "mission.create" && command.type !== "mission.cancel" && !cleanup &&
      (ctx.store.getMission(command.missionId)?.privateCheck || ctx.store.runsFor(command.missionId)[0]?.acceptedCommandId.startsWith("qq-guest:")))
    throw new CommandError("invalid_request", "受限回合不接受续接或控制");
  if (!cleanup && environment && (environment.kind !== "local" || environment.id !== "local"))
    throw new CommandError("invalid_request", "请先切换到远端 core，本机不能执行 SSH 任务");
  const hash = requestHash(command.type, command);
  const replay = ctx.registry.lookup(command.commandId, hash);
  if (replay) return replay;

  return ctx.store.transaction(() => {
    const again = ctx.registry.lookup(command.commandId, hash);
    if (again) return again;
    const result = applyCommand(ctx, command);
    ctx.registry.record({
      commandId: command.commandId,
      type: command.type,
      missionId: result.missionId,
      appliedAt: result.appliedAt,
      requestHash: hash,
      result,
    });
    enqueueEffect(ctx.db, result);
    return result;
  });
}

function applyCommand(ctx: MissionContext, command: MissionCommand): CommandResult {
  switch (command.type) {
    case "mission.create":
      return createMission(ctx, command);
    case "run.steer":
      return steerRun(ctx, command);
    case "run.interrupt":
      return interruptRun(ctx, command);
    case "mission.resume":
      return resumeMission(ctx, command);
    case "run.submit_input":
      return submitInput(ctx, command);
    case "approval.resolve":
      return resolveApproval(ctx, command);
    case "mission.cancel":
      return cancelMission(ctx, command);
    case "run.reconcile":
      return reconcileRun(ctx, command);
  }
}

/** Records the caller's reconciliation intent; `MissionRuntime` performs the
 * native effect afterwards. `start` and `resume` only check the preconditions
 * here, so a bad request fails before anything is launched. */
function reconcileRun(ctx: MissionContext, command: Extract<MissionCommand, { type: "run.reconcile" }>): CommandResult {
  const mission = requireRevision(ctx, command.missionId, command.expectedRevision);
  const run = ctx.store.getRun(command.runId);
  if (!run || run.missionId !== mission.id) throw new CommandError("not_found", `no run ${command.runId} on this mission`);

  // A run whose status already says cancelled but whose native effect is
  // unconfirmed must still accept the retry that confirms it.
  const retryingPendingCancel = command.action === "cancel" && run.controlPending === "cancel";
  if (isTerminalRunStatus(run.status) && command.action !== "abandon" && !retryingPendingCancel) {
    throw new CommandError("already_settled", "the run is already settled");
  }

  if (command.action === "start" && (run.nativeStartedAt !== undefined || run.resumeOfRunId !== undefined)) {
    throw new CommandError("invalid_request", "the run already started once");
  }
  if (command.action === "resume" && (run.status !== "interrupted" || mission.status !== "interrupted" ||
      ctx.store.latestRun(mission.id)?.id !== run.id || run.controlPending || !ctx.resumeSupported?.(mission))) {
    throw new CommandError("invalid_request", "safe resume unavailable");
  }
  if (command.action === "resume" && run.nativeSessionId === undefined) {
    throw new CommandError("invalid_request", "the run kept no native session to resume");
  }

  ctx.log.appendAuthorityEvent(mission.id, "run.reconcile_requested", { runId: run.id, action: command.action }, ctx.now(), run.id);
  return commandResult(ctx, { commandId: command.commandId, type: command.type, missionId: mission.id, runId: run.id });
}

function createMission(ctx: MissionContext, command: Extract<MissionCommand, { type: "mission.create" }>): CommandResult {
  if (command.title.trim().length === 0) throw new CommandError("invalid_request", "title is required");
  if (command.prompt.trim().length === 0) throw new CommandError("invalid_request", "prompt is required");
  requireCapability(ctx, command.agent, "events");

  if (command.workspaceId !== undefined) workspacePolicy(ctx.db, command.workspaceId, command.environment, command.agent);
  const instance = ctx.resolveInstance?.(command.agent, command.agentInstanceId);
  if (command.agentInstanceId !== undefined && !instance) throw new CommandError("capability_missing", "agent instance unavailable");
  const mission = ctx.store.createMission(
    {
      title: command.title,
      ...(instance ? { agentInstanceId: instance } : {}),
      ...(command.workspaceId !== undefined ? { workspaceId: command.workspaceId } : {}),
      prompt: command.prompt,
      agent: command.agent,
      ...(command.model !== undefined ? { model: command.model } : {}),
      environment: command.environment,
      ...(command.parentMissionId !== undefined ? { parentMissionId: command.parentMissionId } : {}),
      now: ctx.now(),
    },
    command.commandId,
  );
  if (command.commandId.startsWith("private-check:")) {
    if (!command.botId || command.agent !== "claudeCode") throw new CommandError("invalid_request","私人检查只支持受限会话");
    ctx.db.prepare("INSERT INTO private_checks(mission) VALUES(?)").run(mission.id);
  }
  bindBot(ctx.db, command, mission.id);
  if (command.workspaceId) {
    const job = ctx.db.prepare("SELECT id,phase FROM worker_dispatches WHERE workspace=?").get(command.workspaceId);
    if (job) {
      if (job.phase !== "starting" || command.commandId !== "worker-"+job.id) throw new CommandError("invalid_request","派发工作区不可复用");
      ctx.db.prepare("UPDATE worker_dispatches SET worker=?,phase='running' WHERE id=?").run(mission.id,job.id!);
    }
  }
  return commandResult(ctx, { commandId: command.commandId, type: command.type, missionId: mission.id });
}

function steerRun(ctx: MissionContext, command: Extract<MissionCommand, { type: "run.steer" }>): CommandResult {
  const mission = requireRevision(ctx, command.missionId, command.expectedRevision);
  const run = mission.activeRunId ? ctx.store.getRun(mission.activeRunId) : undefined;
  if (!run || isTerminalRunStatus(run.status)) {
    throw new CommandError("already_settled", "the mission has no live run to steer");
  }
  if (command.input.trim().length === 0) throw new CommandError("invalid_request", "input is required");
  requireCapability(ctx, mission.agent, "steer");
  ctx.log.appendAuthorityEvent(mission.id, "run.steer_requested", { input: command.input, commandId: command.commandId }, ctx.now(), run.id);
  ctx.store.bumpMission(mission.id, ctx.now());
  return commandResult(ctx, { commandId: command.commandId, type: command.type, missionId: mission.id, runId: run.id });
}

function interruptRun(ctx: MissionContext, command: Extract<MissionCommand, { type: "run.interrupt" }>): CommandResult {
  const mission = requireRevision(ctx, command.missionId, command.expectedRevision);
  if (isTerminalMissionStatus(mission.status)) throw new CommandError("already_settled", "the mission is already settled");
  const run = mission.activeRunId ? ctx.store.getRun(mission.activeRunId) : undefined;
  if (!run || isTerminalRunStatus(run.status)) throw new CommandError("already_settled", "the mission has no live run to interrupt");
  requireCapability(ctx, mission.agent, "interrupt");

  ctx.store.updateRun(run.id, { status: "interrupted", interruptedAt: ctx.now(), controlPending: "interrupt" });
  ctx.store.applyAuthorityStatus(mission.id, "interrupted", ctx.now());
  ctx.log.appendAuthorityEvent(mission.id, "run.interrupted", { reason: command.reason ?? null, commandId: command.commandId }, ctx.now(), run.id);
  return commandResult(ctx, { commandId: command.commandId, type: command.type, missionId: mission.id, runId: run.id });
}

function resumeMission(ctx: MissionContext, command: Extract<MissionCommand, { type: "mission.resume" }>): CommandResult {
  const mission = requireRevision(ctx, command.missionId, command.expectedRevision);
  const settled = isTerminalMissionStatus(mission.status);
  const retryLimit = mission.status === "failed" && mission.error?.code === "usage_limit" && !ctx.store.latestRun(mission.id)?.controlPending;
  if (mission.status !== "interrupted" && (!settled || mission.parentMissionId || (command.restart && !retryLimit))) {
    throw new CommandError("illegal_transition", "this mission cannot resume");
  }
  if (!command.restart) requireCapability(ctx, mission.agent, "resume");

  const previous = ctx.store.latestRun(mission.id);
  if (!previous) throw new CommandError("invalid_request", "the mission has no run to resume");
  const crashed = !!ctx.db.prepare("SELECT 1 FROM interrupted_on_restart WHERE run_id=?").get(previous.id);
  const recovery = crashed || !!ctx.db.prepare("SELECT 1 FROM recovery_checks WHERE run_id=?").get(previous.id);
  const wake = mission.status === "succeeded" && !recovery && command.normalPermissions === false &&
    !!ctx.db.prepare("UPDATE worker_dispatches SET wake='sent' WHERE origin=? AND source_run=? AND wake='pending' AND 'wake-'||id=? AND report=?")
      .run(mission.id,previous.id,command.commandId,command.message ?? "").changes;
  const quotaCheck = retryLimit && recovery && command.normalPermissions === false && command.commandId.startsWith("quota-") &&
    !!ctx.db.prepare("SELECT 1 FROM quota_windows WHERE command=? AND mission=? AND run=?").get(command.commandId,mission.id,previous.id);
  const check = wake || quotaCheck || (recovery && !settled);
  if (mission.status === "succeeded" && !recovery && !wake) {
    throw new CommandError("illegal_transition","no completed recovery check");
  }
  const modeMismatch = command.normalPermissions !== undefined && command.normalPermissions !== !check;
  if (!command.restart && (modeMismatch || (settled && !wake && !quotaCheck && (!command.normalPermissions || !command.message?.trim())))) {
    throw new CommandError("invalid_request","confirm the current permission mode and provide a new message");
  }
  if (!command.restart && ((!settled && previous.status !== "interrupted") || previous.controlPending || !ctx.resumeSupported?.(mission) || command.message?.trim() === mission.prompt.trim())) {
    throw new CommandError("invalid_request", "safe resume requires a new message and a confirmed session");
  }
  if (!command.restart && !previous.nativeSessionId) {
    throw new CommandError("invalid_request", "the interrupted run kept no native session");
  }

  if (settled) ctx.store.reopenForFollowUp(mission,ctx.now());
  else ctx.store.applyAuthorityStatus(mission.id, "resuming", ctx.now());
  const run = ctx.store.acceptRun({ missionId: mission.id, commandId: command.commandId, now: ctx.now() });
  if (check && !command.restart) ctx.db.prepare("INSERT INTO recovery_checks VALUES (?)").run(run.id);
  if (!command.restart && previous.nativeSessionId) ctx.store.updateRun(run.id, {
    resumeOfRunId: previous.id,
    nativeSessionId: previous.nativeSessionId,
  });
  ctx.store.applyAuthorityStatus(mission.id, "resuming", ctx.now(), { activeRunId: run.id });
  ctx.log.appendAuthorityEvent(mission.id, "run.resume_accepted", { fromRunId: previous.id, runId: run.id }, ctx.now(), run.id);
  return commandResult(ctx, { commandId: command.commandId, type: command.type, missionId: mission.id, runId: run.id });
}

function submitInput(ctx: MissionContext, command: Extract<MissionCommand, { type: "run.submit_input" }>): CommandResult {
  const mission = requireRevision(ctx, command.missionId, command.expectedRevision);
  if (mission.status !== "waiting_input") throw new CommandError("illegal_transition", "the mission is not waiting for input");
  const run = mission.activeRunId ? ctx.store.getRun(mission.activeRunId) : undefined;
  if (!run || isTerminalRunStatus(run.status)) throw new CommandError("already_settled", "the mission has no live run");
  if (command.input.trim().length === 0) throw new CommandError("invalid_request", "input is required");
  const request = ctx.records.pendingInputFor(run.id);
  if (!request) throw new CommandError("not_found", "the run has no pending input request");
  requireRequestIdentity(command, run.id, request.requestId);
  if (request.approvalId !== undefined) {
    const approval = ctx.records.requireApproval(request.approvalId);
    if (approval.status !== "pending") throw new CommandError("already_settled", "the question is already answered");
    const question = ctx.records.approvalRequest(approval.id);
    if (question) requireAnswer(question, command.input);
    if (approval.expiresAt !== undefined && Date.parse(approval.expiresAt) <= Date.parse(ctx.now())) {
      throw new CommandError("already_settled", "the question has expired");
    }
  }
  ctx.records.requireResponseAvailable(run.id, request.requestId);
  ctx.log.appendAuthorityEvent(mission.id, "run.input_requested", { requestId: request.requestId, commandId: command.commandId }, ctx.now(), run.id);
  ctx.store.bumpMission(mission.id, ctx.now());
  return {
    ...commandResult(ctx, { commandId: command.commandId, type: command.type, missionId: mission.id, runId: run.id }),
    durableAccepted: true,
    requestId: request.requestId,
    requestRevision: command.expectedRevision,
    ...(request.approvalId !== undefined ? { approvalId: request.approvalId } : {}),
    nativeDelivery: { status: "pending" },
  };
}

function resolveApproval(ctx: MissionContext, command: Extract<MissionCommand, { type: "approval.resolve" }>): CommandResult {
  const mission = requireRevision(ctx, command.missionId, command.expectedRevision);
  const approval = ctx.records.getApproval(command.approvalId);
  if (!approval || approval.missionId !== mission.id) throw new CommandError("not_found", "no such approval on this mission");
  if (approval.status !== "pending") throw new CommandError("already_settled", "the approval is already resolved");
  if (approval.expiresAt !== undefined && Date.parse(approval.expiresAt) <= Date.parse(ctx.now())) {
    throw new CommandError("already_settled", "the approval has expired");
  }
  const run = ctx.store.getRun(approval.runId);
  if (!run || isTerminalRunStatus(run.status) || mission.activeRunId !== run.id || isTerminalMissionStatus(mission.status)) {
    throw new CommandError("already_settled", "the approval no longer belongs to the active run");
  }
  const request = ctx.records.approvalRequest(approval.id)!;
  requireRequestIdentity(command, run.id, request.requestId);
  if (command.expectedApprovalRevision !== undefined && command.expectedApprovalRevision !== approval.revision) {
    throw new CommandError("revision_conflict", "the approval moved on", mission.revision);
  }
  if (request.kind === "unsupported") throw new CommandError("capability_missing", "this native request requires its full interface");
  const decline = command.decision === "deny" && request.questions?.[0]?.canDecline;
  if (request.kind === "question" && !decline) {
    if (command.decision !== "answer") throw new CommandError("invalid_request", "a question requires an answer");
    requireAnswer(request, command.answer);
  } else if (command.decision === "answer") {
    throw new CommandError("invalid_request", "an approval requires allow or deny");
  }
  if (command.decision !== "answer" && command.answer !== undefined) throw new CommandError("invalid_request", "only an answer decision carries text");
  requireCapability(ctx, mission.agent, request.kind === "question" ? "questions" : "approval");
  ctx.records.requireResponseAvailable(run.id, request.requestId);
  ctx.log.appendAuthorityEvent(
    mission.id,
    "approval.response_requested",
    {
      approvalId: approval.id,
      requestId: request.requestId,
      requestRevision: approval.revision,
      commandId: command.commandId,
      decision: command.decision,
    },
    ctx.now(),
    approval.runId,
  );
  ctx.store.bumpMission(mission.id, ctx.now());
  return {
    ...commandResult(ctx, { commandId: command.commandId, type: command.type, missionId: mission.id, runId: approval.runId }),
    durableAccepted: true,
    requestId: request.requestId,
    approvalId: approval.id,
    requestRevision: approval.revision,
    nativeDelivery: { status: "pending" },
  };
}

function requireRequestIdentity(command: { requestId?: string; runId?: string }, runId: string, requestId: string): void {
  if ((command.runId !== undefined && command.runId !== runId) || (command.requestId !== undefined && command.requestId !== requestId)) {
    throw new CommandError("invalid_request", "the response does not match the pending native request");
  }
}

function requireAnswer(request: { kind: string; questions?: readonly { options: readonly { label: string }[]; freeText?: boolean }[] }, answer: string | undefined): void {
  if (request.kind !== "question") throw new CommandError("capability_missing", "this request does not support text input");
  if (answer === undefined || answer.trim().length === 0) throw new CommandError("invalid_request", "an answer is required");
  const question = request.questions?.[0];
  if (question && question.options.length > 0 && question.freeText !== true && !question.options.some((option) => option.label === answer)) {
    throw new CommandError("invalid_request", "the answer must match a native option");
  }
}

function cancelMission(ctx: MissionContext, command: Extract<MissionCommand, { type: "mission.cancel" }>): CommandResult {
  const mission = requireRevision(ctx, command.missionId, command.expectedRevision);
  if (isTerminalMissionStatus(mission.status)) {
    throw new CommandError("already_settled", "the mission is already settled");
  }
  const affected: string[] = [];
  const affectedRuns: string[] = [];
  const now = ctx.now();
  const targets = command.cascade === false ? [mission] : [mission, ...ctx.store.descendantsOf(mission.id)];

  for (const target of targets) {
    const current = ctx.store.requireMission(target.id);
    if (isTerminalMissionStatus(current.status)) continue;
    const run = current.activeRunId ? ctx.store.getRun(current.activeRunId) : undefined;
    if (run && !isTerminalRunStatus(run.status)) {
      ctx.store.updateRun(run.id, {
        status: "cancelled",
        nativeCompletedAt: now,
        nativeOutcome: "cancelled",
        controlPending: "cancel",
        cancelAcceptedAt: now,
      });
      affectedRuns.push(run.id);
    }
    ctx.store.applyAuthorityStatus(current.id, "cancelled", now, {
      settledAt: now,
      activeRunId: null,
      ...(command.reason !== undefined ? { cancelReason: command.reason } : {}),
    });
    ctx.log.appendAuthorityEvent(current.id, "mission.cancelled", { reason: command.reason ?? null, commandId: command.commandId }, now);
    affected.push(current.id);
  }

  for (const id of affected) {
    const settled = ctx.store.requireMission(id);
    if (settled.parentMissionId !== undefined) wakeParentIfReady(ctx, settled.parentMissionId, now);
  }
  return commandResult(ctx, {
    commandId: command.commandId,
    type: command.type,
    missionId: mission.id,
    affected: affected,
    affectedRuns,
  });
}

function requireRevision(ctx: MissionContext, missionId: string, expectedRevision: number) {
  const mission = ctx.store.getMission(missionId);
  if (!mission) throw new CommandError("not_found", `no mission ${missionId}`);
  if (mission.revision !== expectedRevision) {
    throw new CommandError("revision_conflict", `mission ${missionId} moved on`, mission.revision);
  }
  return mission;
}

function requireCapability(ctx: MissionContext, agent: AgentKind, capability: keyof AgentCapabilities): void {
  const value = ctx.capabilitiesFor(agent)[capability];
  const supported = typeof value === "boolean" ? value : value.kind !== "none";
  if (!supported) {
    throw new CommandError("capability_missing", `${agent} does not support ${capability}`);
  }
}
