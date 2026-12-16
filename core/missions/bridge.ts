import { agentDirectory } from "../bots/protection.ts";
import type {
  AgentAdapter as CoreAgentAdapter,
  AgentEvent as CoreAgentEvent,
  AgentSession,
  SessionCreateInput,
  SteerOutcome,
} from "../agents/contracts.ts";
import type { AgentAdapter as ProtocolAdapter, AdapterHandle, AdapterStartRequest, AdapterSink, NativeApprovalDecision, NativeResponseDelivery } from "../../packages/contracts/adapter.ts";
import { providerModel, modelRef, type ProviderModel } from "../../packages/contracts/model.ts";
import type { AgentDescriptor, AgentKind, ModelRef } from "../../packages/contracts/agents.ts";
import type { AdapterEvent } from "../../packages/contracts/events.ts";
import { capabilitiesFor } from "./capabilities.ts";

/** Compile-time proof that this bridge still speaks core/agents' contract. A
 * change to the adapter interface, a session method or a create input field
 * fails `tsc` here instead of drifting silently at runtime. */
export type BridgeTracksCoreContract = [
  CoreAgentAdapter["agentId"] extends AgentKind ? true : never,
  AgentKind extends CoreAgentAdapter["agentId"] ? true : never,
  CoreAgentAdapter["create"] extends (input: SessionCreateInput) => Promise<AgentSession> ? true : never,
  AgentSession["events"] extends () => AsyncIterable<CoreAgentEvent> ? true : never,
  AgentSession["steer"] extends (text: string) => Promise<SteerOutcome> ? true : never,
  AgentSession["nativeSessionId"] extends string | null ? true : never,
];

/** One event variant without the envelope the bridge stamps itself. Distributing
 * over the union keeps each variant's own fields required. */
type EventBody = AdapterEvent extends infer Variant
  ? Variant extends AdapterEvent
    ? Omit<Variant, "eventId" | "seq" | "missionId" | "runId" | "source">
    : never
  : never;

/** core/agents names its agents exactly as the protocol's `AgentKind` does, so
 * the mapping is identity. Kept as a function so a future divergence has one
 * place to live. */
export function coreAgentId(kind: AgentKind): CoreAgentAdapter["agentId"] {
  return kind;
}

export function agentKindOf(coreId: CoreAgentAdapter["agentId"]): AgentKind {
  return coreId;
}

export function toCoreModel(ref: ModelRef | undefined): SessionCreateInput["model"] {
  return ref && providerModel(ref);
}

export function fromCoreModel(model: ProviderModel | null, agent: AgentKind): ModelRef | undefined {
  return model ? modelRef(agent, model) : undefined;
}

/** The caller's run id is the core session id: one run is one native session,
 * and every core event already carries it back. */
export interface BridgeOptions {
  readonly adapter: CoreAgentAdapter;
  readonly kind: AgentKind;
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly system?: string;
  /** Called for every session the bridge opens, so the runtime can reach the
   * native control methods after `start` returned. */
  readonly onSession?: (runId: string, session: AgentSession) => void;
}

interface LiveSession {
  readonly session: AgentSession;
  readonly pump: AbortController;
  readonly declinable: Set<string>;
  readonly requests: Map<string, "approval" | "question" | "unsupported">;
}

/** Adapts one core/agents adapter to the protocol's start/steer/interrupt/
 * resume/cancel surface. It imports core/agents types only and never modifies
 * that slice. */
export class CoreAgentBridge implements ProtocolAdapter {
  readonly kind: AgentKind;
  get readOnlyResume() { return this.options.adapter.readOnlyResume === true; }
  private readonly options: BridgeOptions;
  private readonly sessions = new Map<string, LiveSession>();
  private readonly seq = new Map<string, number>();

  constructor(options: BridgeOptions) {
    this.options = options;
    this.kind = options.kind;
  }

  describe(): AgentDescriptor {
    const capabilities = this.options.adapter.capabilities;
    const protocolCapabilities = capabilitiesFor(this.kind);
    return {
      kind: this.kind,
      label: this.kind,
      authModes: ["subscription", "apiKey", "compatibleEndpoint", "local"],
      capabilities: {
        ...protocolCapabilities,
        events: true,
        steer: capabilities.steer,
        interrupt: capabilities.interrupt,
        resume: capabilities.resume,
        cancel: capabilities.cancel,
        approval: capabilities.approvals,
        questions: capabilities.questions,
        nativeTui: capabilities.nativeTui,
        images: capabilities.images,
        usage: capabilities.usage,
      },
      models: [],
    };
  }

  async start(request: AdapterStartRequest, sink: AdapterSink): Promise<AdapterHandle> {
    return this.open(request, sink, {});
  }

  async resume(request: AdapterStartRequest, sink: AdapterSink): Promise<AdapterHandle> {
    if (request.afterSequence !== undefined) this.seq.set(request.runId, request.afterSequence);
    const cursor = request.resumeFromSessionId;
    if (!cursor) throw new Error(`resume of ${request.runId} has no native session to reattach`);
    return this.open(request, sink, { resumeCursor: cursor, readOnlyResume: request.readOnlyResume === true });
  }

  async steer(runId: string, input: string, commandId: string): Promise<{ accepted: boolean; reason?: string }> {
    const live = this.sessions.get(runId);
    if (!live) return { accepted: false, reason: `no live session for ${runId}` };
    const outcome: SteerOutcome = await live.session.steer(input);
    return steerResult(outcome, commandId);
  }

  async interrupt(runId: string, _reason?: string): Promise<{ resumable: boolean }> {
    const live = this.sessions.get(runId);
    if (!live) return { resumable: false };
    await live.session.interrupt();
    return { resumable: this.options.adapter.capabilities.resume };
  }

  async cancel(runId: string, _reason?: string): Promise<void> {
    const live = this.sessions.get(runId);
    if (!live) return;
    try {
      await live.session.cancel();
    } finally {
      await this.closeSession(runId);
    }
  }

  async dispose(): Promise<void> {
    for (const runId of this.sessions.keys()) await this.closeSession(runId);
  }

  sessionOf(runId: string): AgentSession | undefined {
    return this.sessions.get(runId)?.session;
  }

  async respondApproval(runId: string, requestId: string, decision: NativeApprovalDecision): Promise<NativeResponseDelivery> {
    const live = this.sessions.get(runId);
    const session = this.sessionOf(runId);
    const kind = live?.requests.get(requestId);
    if (!session || !kind || kind === "unsupported") return { status: "unavailable" };
    const decline = kind === "question" && decision.behavior === "deny" && live?.declinable.has(requestId);
    if (!decline && (kind === "question") !== (decision.behavior === "answer")) return { status: "unavailable" };
    live!.requests.delete(requestId);
    try {
      const outcome = await session.respondApproval(requestId, decision);
      if (outcome === "unavailable" || outcome === "invalid_request") {
        live!.requests.set(requestId, kind);
        return { status: "unavailable" };
      }
      const expected = decision.behavior === "allow" ? "allowed-once" : decision.behavior === "deny" ? "rejected" : "answered";
      return { status: outcome === expected ? "delivered" : "indeterminate" };
    } catch {
      return { status: "indeterminate" };
    }
  }

  async submitInput(runId: string, requestId: string, input: string): Promise<NativeResponseDelivery> {
    return this.respondApproval(runId, requestId, { behavior: "answer", message: input });
  }

  private async open(
    request: AdapterStartRequest,
    sink: AdapterSink,
    extra: Pick<SessionCreateInput, "resumeCursor" | "readOnlyResume">,
  ): Promise<AdapterHandle> {
    const model = toCoreModel(request.model);
    if (request.qqGuest && (this.kind !== "claudeCode" || extra.resumeCursor || request.openProposals ||
        !request.guestKey || !/^[a-f0-9]{64}$/.test(request.guestKey))) throw Error("访客回合不可用");
    if (request.privateCheck && (this.kind !== "claudeCode" || extra.resumeCursor || request.openProposals))
      throw Error("私人检查不能使用此引擎或续接");
    const cwd = request.privateCheck ? agentDirectory(undefined,"private:"+request.missionId) : request.qqGuest ? agentDirectory(undefined,"qq:"+request.guestKey)
      : agentDirectory(request.policy?.cwd ?? this.options.cwd, request.missionId);
    const proposals = extra.readOnlyResume || request.worker ? undefined : await request.openProposals?.(request.missionId,request.runId);
    let session: AgentSession;
    try {
    const nativePersona=process.env.EAC_CORE_NATIVE_PERSONA==="1"&&!request.privateCheck&&!request.qqGuest&&(this.kind==="claudeCode"||this.kind==="codex");
    session = await this.options.adapter.create({
      ...(proposals ? {proposals} : {}),
      sessionId: request.runId,
      botSession: !!request.openProposals || !!request.mcpFiles,
      ...(!extra.readOnlyResume && !request.privateCheck && !request.qqGuest && !request.worker && request.mcpFiles?.length ? {mcpFiles:request.mcpFiles}:{}),
      privateCheck: request.privateCheck === true,
      qqGuest: request.qqGuest === true,
      worker: request.worker === true,
      prompt: (nativePersona?"":request.persona??"")+request.prompt,
      ...(nativePersona&&request.persona?{persona:request.persona}:{}),
      cwd,
      ...(this.options.env !== undefined ? { env: this.options.env } : {}),
      ...(!request.privateCheck && !request.qqGuest && this.options.system !== undefined ? { system: this.options.system } : {}),
      ...(model !== undefined ? { model } : {}),
      ...extra,
    });
    } catch(error) {
      proposals?.close();
      if(proposals) throw Error("无法启动 Bot 会话");
      throw error;
    }
    const pump = new AbortController();
    if(proposals)pump.signal.addEventListener("abort",()=>proposals.close(),{once:true});
    this.sessions.set(request.runId, { session, pump, declinable: new Set(), requests: new Map() });
    this.options.onSession?.(request.runId, session);
    void this.pump(request, session, sink, pump.signal,proposals);
    return { runId: request.runId, ...(session.nativeSessionId !== null ? { nativeSessionId: session.nativeSessionId } : {}) };
  }

  /** Drains the session's async event iterator into protocol events. A failure
   * of the iterator is a typed run failure, never a silent stop. */
  private async pump(request: AdapterStartRequest, session: AgentSession, sink: AdapterSink, signal: AbortSignal, proposals?:{token:string;revoke():void;close():void}): Promise<void> {
    try {
      for await (const event of session.events()) {
        if (signal.aborted) break;
        if (event.type === "error" && event.terminal !== true && this.kind === "codex") continue;
        let safeEvent = event;
        if (proposals) {
          const serialized = JSON.stringify(event);
          if (serialized.includes(proposals.token)) {
            proposals.revoke();
            safeEvent = JSON.parse(serialized.replaceAll(proposals.token, "[已隐藏]"));
          }
        }
        for (const mapped of this.map(safeEvent, request)) {
          sink.emit(mapped);
          if (["run.completed","run.failed","run.cancelled"].includes(mapped.type)) proposals?.close();
        }
        if (event.type === "error" && event.terminal === true) break;
      }
    } catch (error) {
      if (signal.aborted) return;
      sink.emit(this.next(request, {
        type: "run.failed",
        at: new Date().toISOString(),
        code: "event_stream_failed",
        message: proposals ? "Bot 会话事件异常" : error instanceof Error ? error.message : String(error),
      }));
    } finally {
      proposals?.close();
      if (this.sessions.get(request.runId)?.session === session) this.sessions.delete(request.runId);
    }
  }

  /** One core event may need more than one protocol event, so the mapping
   * returns a list. `turn.completed` ends the run; `session.exited` alone does
   * not, because an interrupted session exits resumably. */
  private map(event: CoreAgentEvent, request: AdapterStartRequest): AdapterEvent[] {
    const at = event.at;
    switch (event.type) {
      case "session.started":
        return [
          this.next(request, {
            type: "run.started",
            at,
            ...(event.nativeSessionId !== null ? { nativeSessionId: event.nativeSessionId } : {}),
            ...(event.rebuilt === true ? { rebuilt: true } : {}),
          }),
        ];
      case "session.resumed":
        return [
          this.next(request, {
            type: "run.resumed",
            at,
            ...(event.nativeSessionId !== null ? { nativeSessionId: event.nativeSessionId } : {}),
            fromRunId: request.resumeOfRunId ?? request.runId,
          }),
        ];
      case "session.exited":
        this.sessions.get(request.runId)?.requests.clear();
        return [];
      case "turn.started":
        return [];
      case "text.delta":
      case "reasoning.delta":
        return [this.next(request, { type: "run.output", at, text: event.text, stream: "assistant" })];
      case "tool.started":
        return [this.next(request, { type: "run.tool_call", at, callId: event.itemId, tool: event.title, input: event.summary ?? null })];
      case "tool.output":
        return [this.next(request, { type: "run.output", at, text: event.text, stream: "stdout" })];
      case "tool.completed":
        return [
          this.next(request, {
            type: "run.tool_result",
            at,
            callId: event.itemId,
            tool: event.itemId,
            ok: event.ok,
            ...(event.output !== undefined ? { output: event.output } : {}),
          }),
        ];
      case "approval.requested":
        this.sessions.get(request.runId)?.requests.set(event.requestId, event.unsupported || event.choices && event.choices.some((choice) => !["allow", "allow_once", "allow-once", "deny", "reject"].includes(choice)) ? "unsupported" : "approval");
        return [
          this.next(request, {
            type: "run.approval_requested",
            at,
            approvalId: `${request.runId}:${event.requestId}`,
            requestId: event.requestId,
            kind: this.sessions.get(request.runId)!.requests.get(event.requestId)!,
            action: event.title,
            detail: event.detail ?? "",
            ...(event.choices !== undefined ? { choices: event.choices } : {}),
          }),
        ];
      case "question.requested":
        if (event.questions[0]?.canDecline) this.sessions.get(request.runId)?.declinable.add(event.requestId);
        else this.sessions.get(request.runId)?.declinable.delete(event.requestId);
        this.sessions.get(request.runId)?.requests.set(event.requestId, event.questions.length === 1 && event.questions[0]?.multiple !== true ? "question" : "unsupported");
        return [
          this.next(request, {
            type: "run.approval_requested",
            at,
            approvalId: `${request.runId}:${event.requestId}`,
            requestId: event.requestId,
            kind: this.sessions.get(request.runId)!.requests.get(event.requestId)!,
            action: event.title,
            detail: event.questions.map((question) => question.question).join("\n"),
            questions: event.questions,
          }),
          this.next(request, {
            type: "run.waiting_input",
            at,
            requestId: event.requestId,
            approvalId: `${request.runId}:${event.requestId}`,
            question: event.title,
          }),
        ];
      case "approval.resolved":
        this.sessions.get(request.runId)?.requests.delete(event.requestId);
        return [
          this.next(request, {
            type: "run.approval_resolved",
            at,
            approvalId: `${request.runId}:${event.requestId}`,
            decision: event.behavior,
          }),
        ];
      case "usage.updated":
        return [
          this.next(request, {
            type: "run.usage",
            at,
            inputTokens: event.input,
            outputTokens: event.output,
          }),
        ];
      case "turn.completed":
        this.sessions.get(request.runId)?.requests.clear();
        return event.ok
          ? [this.next(request, { type: "run.completed", at, outcome: "succeeded" })]
          : [this.next(request, { type: "run.failed", at, code: event.stopReason, message: event.stopReason, ...(event.failure?.resetsAt ? { resetsAt: event.failure.resetsAt } : {}) })];
      case "notice":
        return [this.next(request, { type: "run.output", at, text: event.message, stream: "stdout" })];
      case "error":
        return [
          this.next(request, {
            type: "run.failed",
            at,
            code: event.setup === true ? "setup_failed" : "agent_error",
            message: event.message,
          }),
        ];
    }
  }

  private next(request: AdapterStartRequest, body: EventBody): AdapterEvent {
    const seq = (this.seq.get(request.runId) ?? 0) + 1;
    this.seq.set(request.runId, seq);
    return {
      source: "adapter",
      eventId: `${request.runId}-${seq}`,
      seq,
      missionId: request.missionId,
      runId: request.runId,
      ...body,
    } as AdapterEvent;
  }

  private async closeSession(runId: string): Promise<void> {
    const live = this.sessions.get(runId);
    if (!live) return;
    this.sessions.delete(runId);
    live.pump.abort();
    try {
      await live.session.close();
    } catch {
      // A session that failed to close has already lost its native process;
      // the durable record is what a caller reads.
    }
  }
}

function steerResult(outcome: SteerOutcome, commandId: string): { accepted: boolean; reason?: string } {
  switch (outcome) {
    case "steered":
      return { accepted: true };
    case "refused":
      return { accepted: false, reason: `steer ${commandId} was refused` };
    case "indeterminate":
      return { accepted: false, reason: `steer ${commandId} delivery is indeterminate` };
  }
}
