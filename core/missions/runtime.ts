import { createHash } from "node:crypto";
import { botContext, botIdentity } from "../bots/threads.ts";
import { Snapshots } from "../snapshots/outbox.ts";
import { workspacePolicy } from "./run-policy.ts";
import { dispatchEffect, unresolvedEffects, type UnresolvedEffect } from "./outbox.ts";
import type { AgentAdapter, NativeResponseDelivery } from "../../packages/contracts/adapter.ts";
import type { AgentKind } from "../../packages/contracts/agents.ts";
import type { CommandResult, MissionCommand } from "../../packages/contracts/commands.ts";
import { CommandError } from "../../packages/contracts/commands.ts";
import type { AdapterEvent } from "../../packages/contracts/events.ts";
import { RESUME_MESSAGE, type Mission } from "../../packages/contracts/mission.ts";
import { isTerminalMissionStatus } from "../../packages/contracts/mission-status.ts";
import type { PendingControl, ReconcileAction } from "../../packages/contracts/run.ts";
import { isTerminalRunStatus, type Run } from "../../packages/contracts/run.ts";
import { capabilitiesFor } from "./capabilities.ts";
import { CommandRegistry } from "./command-registry.ts";
import { executeCommand } from "./command-service.ts";
import { inTransaction, openDatabase, type Database } from "./db.ts";
import { EventLog } from "./event-log.ts";
import { ingestAdapterEvent, type IngestResult, type MissionContext } from "./ingest.ts";
import { RecordStore } from "./records.ts";
import { MissionStore } from "./store.ts";

export interface MissionRuntimeOptions {
  readonly databasePath: string;
  readonly defaultInstance?: (kind: AgentKind) => string | undefined;
  readonly instanceAdapter?: (kind: AgentKind, id: string) => AgentAdapter | undefined;
  readonly adapters: (kind: AgentKind) => AgentAdapter | undefined;
  readonly now?: () => string;
  readonly onError?: (error: unknown, context: string) => void;
}

/** A run whose native side the authority cannot vouch for. `pendingControl`
 * means a cancel or interrupt was recorded durably but never confirmed, so a
 * native session may still be alive. `unstarted` means the run was accepted
 * and never started. Neither is replayed on its own. */
export interface LimboRun {
  readonly run: Run;
  readonly missionId: string;
  readonly reason: "unstarted" | "cancellation_pending" | "interruption_pending" | "start_unknown";
  readonly allowedActions: readonly ReconcileAction[];
}

/** What a restarted process reads back without touching a native agent. */
export interface RecoveryReport {
  readonly unresolvedEffects: readonly UnresolvedEffect[];
  readonly openMissions: readonly Mission[];
  /** Runs accepted but never started. They need an explicit `start`. */
  readonly unstartedRuns: readonly Run[];
  /** Runs interrupted with a native session, resumable by an explicit resume. */
  readonly interruptedRuns: readonly Run[];
  /** Everything a restart must hand to a person or a reconcile command. */
  readonly limboRuns: readonly LimboRun[];
}

/** A committed change identity. Consumers refetch the authority rather than deriving state from this hint. */
export interface MissionChange {
  readonly kind: "mission.updated" | "approval.updated";
  readonly missionId: string;
  readonly runId?: string;
  readonly revision: number;
  readonly eventId: string;
}

export class MissionRuntime {
  readonly store: MissionStore;
  readonly log: EventLog;
  readonly records: RecordStore;
  readonly registry: CommandRegistry;
  readonly snapshots: Snapshots;
  proposalFactory?: (id:string,run:string)=>Promise<{url:string;token:string;revoke():void;close():void}|undefined>;
  private readonly db: Database;
  private readonly options: MissionRuntimeOptions;
  private readonly context: MissionContext;
  private readonly listeners = new Set<(change: MissionChange) => void>();

  constructor(options: MissionRuntimeOptions) {
    this.options = options;
    this.db = openDatabase(options.databasePath);
    this.snapshots = new Snapshots(this.db, options.databasePath);
    this.store = new MissionStore(this.db);
    this.log = new EventLog(this.db);
    this.records = new RecordStore(this.db);
    this.registry = new CommandRegistry(this.db);
    this.context = {
      db: this.db,
      store: this.store,
      log: this.log,
      records: this.records,
      registry: this.registry,
      now: options.now ?? (() => new Date().toISOString()),
      capabilitiesFor,
      resumeSupported: mission => this.adapterFor(mission)?.readOnlyResume === true,
      resolveInstance: (kind, requested) => {
        const id = requested ?? options.defaultInstance?.(kind);
        if (id !== undefined && (!id || options.instanceAdapter?.(kind, id)?.kind !== kind)) {
          throw new CommandError("capability_missing", "agent instance unavailable");
        }
        return id;
      },
    };
    inTransaction(this.db, () => {
      this.db.exec("CREATE TABLE IF NOT EXISTS recovery_checks(run_id TEXT PRIMARY KEY REFERENCES runs(id))");
      this.db.exec("CREATE TABLE IF NOT EXISTS interrupted_on_restart(run_id TEXT PRIMARY KEY REFERENCES runs(id))");
      const rows = this.db.prepare("SELECT id, mission_id FROM runs WHERE status='running'").all();
      for (const row of rows) {
        const mission = this.store.requireMission(String(row.mission_id));
        if (mission.status !== "running" || mission.activeRunId !== row.id) continue;
        const now = this.context.now();
        this.store.updateRun(String(row.id), {status:"interrupted", interruptedAt:now});
        this.store.applyAuthorityStatus(mission.id,"interrupted",now);
        this.db.prepare("INSERT OR IGNORE INTO interrupted_on_restart VALUES (?)").run(String(row.id));
        this.log.appendAuthorityEvent(mission.id,"run.interrupted",{reason:"backend_restart"},now,String(row.id));
      }
    });
  }

  requiresOwner(missionId: string): boolean {
    const run = this.store.latestRun(missionId);
    return !!run && (!!run.resumeOfRunId || !!this.db.prepare("SELECT 1 FROM interrupted_on_restart WHERE run_id=?").get(run.id));
  }

  withRecovery(mission: Mission): Mission {
    if (mission.privateCheck) return mission;
    const settled = isTerminalMissionStatus(mission.status);
    if (mission.status !== "interrupted" && (!settled || mission.parentMissionId)) return mission;
    const run = this.store.latestRun(mission.id);
    if (!run) return mission;
    const check = !!this.db.prepare("SELECT 1 FROM interrupted_on_restart WHERE run_id=?").get(run.id);
    const checked = !!this.db.prepare("SELECT 1 FROM recovery_checks WHERE run_id=?").get(run.id);
    if (settled && ((!run.nativeSessionId && mission.error?.code !== "usage_limit") || run.controlPending || (mission.status === "succeeded" && !checked && !check))) return mission;
    const blocked = run.controlPending ? "有尚未确认的控制操作" : !run.nativeSessionId ? "没有原生会话游标" :
      !this.context.resumeSupported?.(mission) ? "该 Agent 暂不支持安全的只读续接" : undefined;
    return {...mission,recovery:{runId:run.id,normal:settled || !(check || checked),...(blocked ? {blocked} : {})}};
  }

  get contextValue(): MissionContext {
    return this.context;
  }

  /** Runs the command, then starts or controls the native work it accepted.
   * The durable record is already committed, so a native failure is recorded
   * as a typed run failure instead of leaving the mission running forever. */
  async execute(command: MissionCommand): Promise<CommandResult> {
    if (this.db.isTransaction) throw new Error("runtime execution requires its own transaction");
    const result = executeCommand(this.context, command);
    if (result.replayed) return result.nativeDelivery?.status === "pending"
      ? { ...result, nativeDelivery: { status: "indeterminate" }, error: { code: "result_unknown", retryable: false } }
      : result;
    return dispatchEffect(this.db, command.commandId, () => this.deliver(command, result));
  }

  private async deliver(command: MissionCommand, result: CommandResult): Promise<CommandResult> {
    this.publishLatest(result.missionId, result.runId);

    switch (command.type) {
      case "mission.create": {
        const run = this.store.latestRun(result.missionId);
        if (run) await this.startNative(result.missionId, run);
        break;
      }
      case "mission.resume": {
        const run = result.runId ? this.store.getRun(result.runId) : undefined;
        if (run) {
          if (command.restart) await this.startNative(result.missionId, run);
          else await this.resumeNative(result.missionId, run, command.message);
        }
        break;
      }
      case "run.steer": {
        if (result.runId) await this.dispatchSteer(result.runId, command.input, command.commandId);
        break;
      }
      case "approval.resolve":
      case "run.submit_input":
        return this.dispatchResponse(command, result);
      case "run.interrupt": {
        if (result.runId) await this.dispatchInterrupt(result.runId, command.reason);
        break;
      }
      case "mission.cancel": {
        for (const runId of result.affectedRunIds ?? []) await this.dispatchCancel(runId, command.reason);
        break;
      }
      case "run.reconcile": {
        await this.reconcile(command.missionId, command.runId, command.action, command.reason);
        break;
      }
      default:
        break;
    }
    for (const missionId of result.affectedMissionIds ?? [result.missionId]) this.publishLatest(missionId);
    return result;
  }

  ingest(event: AdapterEvent): IngestResult {
    const result = ingestAdapterEvent(this.context, event);
    if (result.applied > 0) {
      this.publishLatest(event.missionId, event.runId);
      const parentId = this.store.getMission(event.missionId)?.parentMissionId;
      if (parentId) this.publishLatest(parentId);
    }
    return result;
  }

  subscribe(listener: (change: MissionChange) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Everything a restarted process can read back. Nothing here is replayed:
   * `limboRuns` names what a caller must reconcile.
   *
   * A pending control is reported for every mission, including one whose
   * durable status already says cancelled: that is exactly the case where a
   * native session may still be alive. */
  recover(): RecoveryReport {
    const all = this.store.listMissions();
    const openMissions = all.filter((mission) => !isTerminalMissionStatus(mission.status));
    const unstartedRuns: Run[] = [];
    const interruptedRuns: Run[] = [];
    const limboRuns: LimboRun[] = [];

    for (const mission of all) {
      const isOpen = !isTerminalMissionStatus(mission.status);
      for (const run of this.store.runsFor(mission.id)) {
        if (run.controlPending === "cancel") {
          limboRuns.push({ run, missionId: mission.id, reason: "cancellation_pending", allowedActions: ["cancel", "abandon"] });
        }
        if (run.controlPending === "interrupt") {
          limboRuns.push({ run, missionId: mission.id, reason: "interruption_pending", allowedActions: ["cancel", "abandon"] });
        }
        if (!isOpen || isTerminalRunStatus(run.status)) continue;
        if (run.status === "accepted" && run.nativeStartedAt === undefined) {
          unstartedRuns.push(run);
          limboRuns.push({ run, missionId: mission.id, reason: "unstarted", allowedActions: ["start", "abandon"] });
        }
        if (run.status === "interrupted" && run.nativeSessionId !== undefined && run.controlPending === undefined) {
          interruptedRuns.push(run);
        }
      }
    }
    return { openMissions, unstartedRuns, interruptedRuns, limboRuns, unresolvedEffects: unresolvedEffects(this.db) };
  }

  /** Reads the whole tree back from disk: missions, runs and the event log. */
  readTree(rootMissionId: string) {
    return {
      tree: this.store.missionTree(rootMissionId),
      runs: this.store.listMissions(rootMissionId).flatMap((mission) => this.store.runsFor(mission.id)),
      events: this.log.treeEvents(rootMissionId, { limit: 10_000 }),
    };
  }

  close(): void {
    this.snapshots.close();
    this.listeners.clear();
    this.store.close();
  }

  private publishLatest(missionId: string, runId?: string): void {
    const mission = this.store.getMission(missionId);
    if (!mission) return;
    this.snapshots.schedule();
    const latest = this.db.prepare("SELECT event_id, type, run_id FROM mission_events WHERE mission_id = ? ORDER BY seq DESC LIMIT 1").get(missionId);
    if (!latest) return;
    const eventId = String(latest.event_id);
    const eventRunId = runId ?? (typeof latest.run_id === "string" ? latest.run_id : undefined);
    const change: MissionChange = {
      kind: String(latest.type).includes("approval") ? "approval.updated" : "mission.updated",
      missionId,
      revision: mission.revision,
      eventId,
      ...(eventRunId !== undefined ? { runId: eventRunId } : {}),
    };
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch (error) {
        this.options.onError?.(error, "mission change listener");
      }
    }
  }

  private async dispatchResponse(command: Extract<MissionCommand, { type: "approval.resolve" | "run.submit_input" }>, accepted: CommandResult): Promise<CommandResult> {
    const runId = accepted.runId!;
    const requestId = accepted.requestId!;
    const mission = this.store.requireMission(accepted.missionId);
    let delivery: NativeResponseDelivery;
    try {
      const adapter = this.adapterFor(mission);
      delivery = command.type === "approval.resolve"
        ? await adapter?.respondApproval?.(runId, requestId, { behavior: command.decision, ...(command.answer !== undefined ? { message: command.answer } : {}) }) ?? { status: "unavailable" }
        : await adapter?.submitInput?.(runId, requestId, command.input) ?? { status: "unavailable" };
    } catch (error) {
      this.options.onError?.(error, `native response ${accepted.commandId}`);
      delivery = { status: "indeterminate" };
    }
    const result: CommandResult = {
      ...accepted,
      nativeDelivery: delivery,
      ...(delivery.status !== "delivered" ? { error: { code: delivery.status === "unavailable" ? "native_unavailable" : "result_unknown", retryable: false } as const } : {}),
    };
    try {
      const committed = inTransaction(this.db, () => {
        const now = this.context.now();
        if (delivery.status === "delivered") {
          if (accepted.approvalId !== undefined) {
            const decision = command.type === "approval.resolve" ? command.decision : "answer";
            this.records.resolveApproval(accepted.approvalId, decision === "allow" ? "allowed" : decision === "deny" ? "denied" : "answered", now, command.type === "approval.resolve" ? command.by : undefined);
          }
          const current = this.store.requireMission(accepted.missionId);
          const pending = this.records.pendingInputFor(runId);
          if (current.activeRunId === runId && current.status === "waiting_input" && pending?.requestId === requestId) {
            this.store.applyAuthorityStatus(current.id, "running", now);
            if (this.store.requireRun(runId).status === "waiting_input") this.store.updateRun(runId, { status: "running" });
          } else {
            this.store.bumpMission(current.id, now);
          }
        }
        this.log.appendAuthorityEvent(accepted.missionId, command.type === "run.submit_input" && delivery.status === "delivered" ? "run.input_delivered" : "approval.response_delivery", {
          commandId: command.commandId, requestId, delivery: delivery.status,
          ...(accepted.approvalId !== undefined ? { approvalId: accepted.approvalId } : {}),
        }, now, runId);
        const saved = { ...result, missionRevision: this.store.requireMission(accepted.missionId).revision };
        this.records.saveCommandResult(saved);
        return saved;
      });
      this.publishLatest(accepted.missionId, runId);
      return committed;
    } catch (error) {
      this.options.onError?.(error, `commit native response ${accepted.commandId}`);
      return {
        ...accepted,
        nativeDelivery: { status: "indeterminate", ...(delivery.status === "delivered" ? { nativeReceived: true } : {}) },
        error: { code: "result_unknown", retryable: false },
      };
    }
  }

  /** The only path that acts on a run a restart left in limbo. `start` and
   * `resume` launch native work the caller explicitly asked for; `cancel`
   * retries a recorded cancellation; `abandon` settles the run as failed so
   * nothing is replayed by accident. */
  private async reconcile(missionId: string, runId: string, action: ReconcileAction, reason?: string): Promise<void> {
    const run = this.store.requireRun(runId);
    const mission = this.store.requireMission(missionId);
    const now = this.context.now();

    switch (action) {
      case "start": {
        if (run.nativeStartedAt !== undefined) {
          throw new CommandError("invalid_request", "the run already started once");
        }
        await this.startNative(missionId, run);
        return;
      }
      case "resume": {
        if (run.nativeSessionId === undefined) {
          throw new CommandError("invalid_request", "the run kept no native session to resume");
        }
        this.store.clearControlPending(run.id);
        this.store.updateRun(run.id, { status: "resuming" });
        this.store.applyAuthorityStatus(mission.id, "resuming", now, { activeRunId: run.id });
        await this.resumeNative(missionId, run);
        return;
      }
      case "cancel": {
        this.store.clearControlPending(run.id);
        this.store.updateRun(run.id, { status: "cancelled", nativeCompletedAt: now, nativeOutcome: "cancelled" });
        this.store.applyAuthorityStatus(mission.id, "cancelled", now, {
          settledAt: now,
          activeRunId: null,
          ...(reason !== undefined ? { cancelReason: reason } : {}),
        });
        this.log.appendAuthorityEvent(mission.id, "run.reconciled", { runId: run.id, action, reason: reason ?? null }, now, run.id);
        await this.dispatchCancel(run.id, reason);
        return;
      }
      case "abandon": {
        this.store.clearControlPending(run.id);
        this.store.updateRun(run.id, {
          status: "failed",
          nativeCompletedAt: now,
          nativeOutcome: "failed",
          error: { code: "abandoned_after_restart", message: reason ?? "a restart abandoned this run" },
        });
        this.store.applyAuthorityStatus(mission.id, "failed", now, {
          settledAt: now,
          activeRunId: null,
          error: { code: "abandoned_after_restart", message: reason ?? "a restart abandoned this run" },
        });
        this.log.appendAuthorityEvent(mission.id, "run.reconciled", { runId: run.id, action, reason: reason ?? null }, now, run.id);
        return;
      }
    }
  }

  private sinkFor(missionId: string): { emit(event: AdapterEvent): void } {
    return {
      emit: (event) => {
        try {
          this.ingest(event);
        } catch (error) {
          this.options.onError?.(error, `ingest ${event.type} for ${missionId}`);
        }
      },
    };
  }

  /** The durable state already says `running`; a failure here is recorded as a
   * typed run and mission failure, never swallowed. */
  private async startNative(missionId: string, run: Run): Promise<void> {
    const mission = this.store.requireMission(missionId);
    const adapter = this.requireAdapter(mission);
    try {
      const policy = this.routing(mission).policy;
      if (policy) {
        await this.snapshots.begin(run.id, policy.workspaceId, policy.cwd);
        if (this.store.requireMission(missionId).activeRunId !== run.id || isTerminalRunStatus(this.store.requireRun(run.id).status)) return;
      }
      const handle = await adapter.start(
        {
          missionId: mission.id,
          runId: run.id,
          prompt: mission.privateCheck ? mission.prompt : botIdentity(this.db, mission.id) + mission.prompt,
          ...(mission.model !== undefined ? { model: mission.model } : {}),
          environmentId: mission.environment.id,
          ...this.routing(mission),
          attempt: run.attempt,
        },
        this.sinkFor(mission.id),
      );
      this.store.updateRun(run.id, {
        status: "running",
        ...(handle.nativeSessionId !== undefined ? { nativeSessionId: handle.nativeSessionId } : {}),
      });
    } catch (error) {
      this.failNativeStart(mission, run, error);
    }
  }

  private async resumeNative(missionId: string, run: Run, message?: string): Promise<void> {
    const mission = this.store.requireMission(missionId);
    const adapter = this.requireAdapter(mission);
    try {
      if (!adapter.readOnlyResume) throw new Error("当前适配器无法安全续接");
      const policy = this.routing(mission).policy;
      if (policy) {
        await this.snapshots.begin(run.id, policy.workspaceId, policy.cwd);
        if (this.store.requireMission(missionId).activeRunId !== run.id || isTerminalRunStatus(this.store.requireRun(run.id).status)) return;
      }
      const readOnlyResume = !!this.db.prepare("SELECT 1 FROM recovery_checks WHERE run_id=?").get(run.id) ||
        !!this.db.prepare("SELECT 1 FROM interrupted_on_restart WHERE run_id=?").get(run.id);
      const handle = await adapter.resume(
        {
          missionId: mission.id,
          runId: run.id,
          readOnlyResume,
          afterSequence: run.lastAdapterSeq,
          prompt: (botContext(this.db, mission.id)?.identity ?? "") + (message?.trim() || (mission.prompt.trim() === RESUME_MESSAGE ? "只汇报当前进展，等待主人指示。" : RESUME_MESSAGE)),
          ...(mission.model !== undefined ? { model: mission.model } : {}),
          environmentId: mission.environment.id,
          ...this.routing(mission),
          attempt: run.attempt,
          ...(run.nativeSessionId !== undefined ? { resumeFromSessionId: run.nativeSessionId } : {}),
          ...(run.resumeOfRunId !== undefined ? { resumeOfRunId: run.resumeOfRunId } : {}),
        },
        this.sinkFor(mission.id),
      );
      this.store.updateRun(run.id, {
        status: "running",
        ...(handle.nativeSessionId !== undefined ? { nativeSessionId: handle.nativeSessionId } : {}),
      });
    } catch (error) {
      this.failNativeStart(mission, run, error);
    }
  }

  private failNativeStart(mission: Mission, run: Run, error: unknown): void {
    const now = this.context.now();
    const message = error instanceof Error ? error.message : String(error);
    this.store.clearControlPending(run.id);
    this.store.updateRun(run.id, {
      status: "failed",
      nativeCompletedAt: now,
      nativeOutcome: "failed",
      error: { code: "native_start_failed", message },
    });
    this.store.applyAuthorityStatus(mission.id, "failed", now, {
      settledAt: now,
      activeRunId: null,
      error: { code: "native_start_failed", message },
    });
    this.log.appendAuthorityEvent(mission.id, "run.start_failed", { runId: run.id, message }, now, run.id);
    this.publishLatest(mission.id, run.id);
    this.options.onError?.(error, `start ${mission.agent} for ${mission.id}`);
  }

  private async dispatchSteer(runId: string, input: string, commandId: string): Promise<void> {
    const run = this.store.requireRun(runId);
    const mission = this.store.requireMission(run.missionId);
    const adapter = this.requireAdapter(mission);
    try {
      const outcome = await adapter.steer(runId, input, commandId);
      if (!outcome.accepted) {
        this.log.appendAuthorityEvent(mission.id, "run.steer_refused", { runId, commandId, reason: outcome.reason ?? null }, this.context.now(), runId);
      }
    } catch (error) {
      this.options.onError?.(error, `steer ${runId}`);
      this.log.appendAuthorityEvent(mission.id, "run.steer_failed", { runId, commandId, message: describe(error) }, this.context.now(), runId);
    }
  }

  private async dispatchInterrupt(runId: string, reason?: string): Promise<void> {
    const run = this.store.requireRun(runId);
    const mission = this.store.requireMission(run.missionId);
    const adapter = this.requireAdapter(mission);
    try {
      await adapter.interrupt(runId, reason);
      this.store.clearControlPending(run.id);
    } catch (error) {
      this.options.onError?.(error, `interrupt ${runId}`);
      this.markControlPending(run, "interrupt", error);
    }
  }

  private async dispatchCancel(runId: string, reason?: string): Promise<void> {
    const run = this.store.getRun(runId);
    if (!run) return;
    const mission = this.store.getMission(run.missionId);
    if (!mission) return;
    try {
      await this.requireAdapter(mission).cancel(run.id, reason);
      this.store.clearControlPending(run.id);
    } catch (error) {
      this.options.onError?.(error, `cancel ${runId}`);
      this.markControlPending(run, "cancel", error);
    }
  }

  /** Records that a control action's native effect is unconfirmed, so a
   * restart reports it instead of forgetting a possibly live session. */
  private markControlPending(run: Run, control: PendingControl, error: unknown): void {
    const now = this.context.now();
    this.store.markControlPending(run.id, control, now);
    this.log.appendAuthorityEvent(run.missionId, "run.control_pending", { runId: run.id, control, message: describe(error) }, now, run.id);
  }

  private routing(mission: Mission) {
    const id = mission.workspaceId;
    const first = this.store.runsFor(mission.id)[0];
    const guest = first?.acceptedCommandId.startsWith("qq-guest:");
    const confidential = mission.privateCheck === true;
    if (guest && mission.agent !== "claudeCode") throw Error("这个 Bot 的引擎不支持访客对话");
    const bot = guest || confidential ? undefined : botContext(this.db, mission.id);
    const worker = !!this.db.prepare("SELECT 1 FROM worker_dispatches WHERE worker=?").get(mission.id);
    return {
      ...(mission.agentInstanceId ? { agentInstanceId: mission.agentInstanceId } : {}),
      ...(bot?.noTools ? {qqGuest:true,guestKey:createHash("sha256").update("archive:"+mission.id).digest("hex")} : {}),
      ...(bot?.configs.length ? {mcpFiles:bot.configs}:{}),
      ...(bot && !bot.noTools && this.proposalFactory && ["claudeCode","codex"].includes(mission.agent) ? {openProposals:this.proposalFactory} : {}),
      worker,
      ...(confidential ? {privateCheck:true} : {}),
      ...(guest ? {qqGuest:true, guestKey:first.acceptedCommandId.split(":")[1]} : {}),
      ...(bot && !bot.noTools ? { policy: bot.policy } : id && id !== "default:" + mission.environment.id
        ? { policy: workspacePolicy(this.db, id, mission.environment, mission.agent) } : {}),
    };
  }

  private adapterFor(mission: Mission) {
    if (mission.environment.kind !== "local" || mission.environment.id !== "local") return undefined;
    const id = mission.agentInstanceId;
    if (id === undefined) return this.options.adapters(mission.agent);
    const adapter = this.options.instanceAdapter?.(mission.agent, id);
    return adapter?.kind === mission.agent ? adapter : undefined;
  }

  private requireAdapter(mission: Mission): AgentAdapter {
    const kind = mission.agent;
    const adapter = this.adapterFor(mission);
    if (!adapter) throw new CommandError("capability_missing", `no adapter registered for ${kind}`);
    return adapter;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
