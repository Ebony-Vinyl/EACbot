import {dirname,join,resolve} from "node:path";
import { quotaDeadline, usageLimit } from "../../failure.ts";
import { readdirSync, readFileSync } from "node:fs";
import type {
  AgentAdapter, AgentCapabilities, AgentEvent, AgentImage, AgentSession, ApprovalDecision, ApprovalOutcome,
  ProviderModel, NativeTuiDescriptor, ResumeInput, ResumeOutcome, SessionCreateInput, SteerOutcome,
} from "../../contracts.ts";
import { AgentTransportError, UnsupportedCapabilityError } from "../../errors.ts";
import { eventFactory, EventQueue } from "../../events/queue.ts";
import { readJsonl, type Frame } from "../../transport/jsonl.ts";
import type { ChildLike, SpawnFn } from "../../transport/types.ts";
import { agentDescriptor, type AgentDescriptor } from "../../registry.ts";
import {
  claudeArgs, controlRequest, controlResponse, initSessionId, isResult, resultUsage, streamEventDelta, userFrame,
  type ClaudeControlRequest,
} from "./codec.ts";

export interface ClaudeAdapterOptions {
  spawn: SpawnFn;
  /** Instance HOME so a subscription login belongs to this instance alone. */
  home: string;
  cli?: string;
  handshakeMs?: number;
}

/** Claude Code over stream-json. One process per session: stdin stays open for steers and the
 * next turn, and `--resume` carries the CLI's own session id as the resume cursor. */
export class ClaudeAdapter implements AgentAdapter {
  readonly readOnlyResume = true;
  readonly agentId = "claudeCode" as const;
  readonly transport = "stdio-stream-json" as const;
  readonly capabilities: AgentCapabilities;
  private readonly descriptor: AgentDescriptor;
  private readonly options: ClaudeAdapterOptions;

  constructor(options: ClaudeAdapterOptions) {
    this.options = options;
    this.descriptor = agentDescriptor("claudeCode");
    this.capabilities = this.descriptor.capabilities;
  }

  async create(input: SessionCreateInput): Promise<AgentSession> {
    return new ClaudeSession(this.descriptor, this.options, input).start();
  }
}

class ClaudeSession implements AgentSession {
  readonly agentId = "claudeCode" as const;
  readonly sessionId: string;
  private readonly descriptor: AgentDescriptor;
  private readonly options: ClaudeAdapterOptions;
  private readonly input: SessionCreateInput;
  private readonly emit = eventFactory();
  private readonly queue = new EventQueue();
  private readonly approvals = new Map<string, ClaudeControlRequest>();
  private child: ChildLike | null = null;
  private turnId: string | null = null;
  private nativeId: string | null = null;
  private settled = false;
  private initialized = false;
  private streamed = "";
  private limited = false;
  private deadline: number | undefined;
  private readonly ready = Promise.withResolvers<void>();

  constructor(descriptor: AgentDescriptor, options: ClaudeAdapterOptions, input: SessionCreateInput) {
    this.descriptor = descriptor;
    this.options = options;
    this.input = input;
    this.sessionId = input.sessionId;
    this.nativeId = input.resumeCursor ?? null;
  }

  get nativeSessionId(): string | null {
    return this.nativeId;
  }

  events(): AsyncIterable<AgentEvent> {
    return this.queue;
  }

  async start(): Promise<this> {
    if (this.input.images?.length && !this.descriptor.capabilities.images) {
      throw new UnsupportedCapabilityError(this.agentId, "images");
    }
    const args = claudeArgs({
      ...(this.input.resumeCursor ? { resume: this.input.resumeCursor } : {}),
      ...(this.input.model ? { model: this.modelArg(this.input.model) } : {}),
      permissionMode: this.input.readOnlyResume ? "plan" : "default",
      ...(this.input.system ? { systemPrompt: this.input.system } : {}),
    });
    if (this.input.readOnlyResume) args.push("--strict-mcp-config", "--tools", "Read,Glob,Grep");
    if (this.input.qqGuest || this.input.privateCheck) {
      const verified = this.input.privateCheck ? process.env.EAC_CORE_PRIVATE_CLAUDE_VERIFIED : process.env.EAC_CORE_QQ_GUEST_CLAUDE_VERIFIED;
      if (verified !== "1" || this.input.resumeCursor ||
          this.input.proposals || !this.input.cwd || readdirSync(this.input.cwd).length)
        throw Error("受限回合隔离条件不满足");
      args.push("--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--setting-sources", "", "--no-session-persistence");
    }
    const proposals=this.input.proposals;
    if(this.input.botSession && !proposals && !this.input.readOnlyResume) args.push("--strict-mcp-config");
    if(proposals)args.push("--strict-mcp-config","--mcp-config",JSON.stringify({mcpServers:{eac_proposals:{type:"http",url:proposals.url,headers:{Authorization:"Bearer ${EAC_PROPOSAL_TOKEN}"}}}}));
    if(this.input.mcpFiles?.length && !this.input.readOnlyResume && !this.input.worker && !this.input.qqGuest && !this.input.privateCheck)
      args.push("--mcp-config",...this.input.mcpFiles);
    if (this.input.worker) {
      if (!this.input.readOnlyResume) args.push("--strict-mcp-config");
      args.push("--disallowedTools", "Bash(git push:*)", "Bash(gh:*)");
    }
    if(this.input.persona)args.push("--append-system-prompt",this.input.persona);
    if(process.env.EAC_CORE_CLAUDE_PATH_DENY==="1"&&process.env.EAC_CORE_DATA_DIR){
      const data=resolve(process.env.EAC_CORE_DATA_DIR);
      const parent=dirname(data);
      const paths=[data,join(parent,"legacy-capabilities"),join(parent,"personal-connector-approvals.json")];
      if(paths.some(p=>/[()*?[\]]/.test(p)))throw Error("数据目录不能安全转换为权限规则");
      const deny=paths.flatMap((p,i)=>["Read","Edit"].map(tool=>tool+"(/"+p.replaceAll("\\","/")+(i===2?"":"/**")+")"));
      args.push("--settings",JSON.stringify({permissions:{deny}}));
    }
    const child = this.options.spawn(this.options.cli ?? "claude", args, {
      env: { ...this.input.env, ...(proposals?{EAC_PROPOSAL_TOKEN:proposals.token}:{}), HOME: this.options.home },
      ...(this.input.cwd ? { cwd: this.input.cwd } : {}),
    });
    this.child = child;
    readJsonl(child.stdout, (frame) => this.onFrame(frame));
    child.on("error", (error) => this.fail(error.message));
    child.on("exit", (code, signal) => {
      if (!this.settled) this.fail(`process exited ${code ?? signal ?? "unknown"} before the result`);
    });

    this.turnId = `turn-${Date.now().toString(36)}`;
    this.queue.push(this.emit(this.sessionId, this.turnId, { type: "turn.started" }));
    const timeout = setTimeout(() => this.fail("Claude initialization timed out"), this.options.handshakeMs ?? 30_000);
    try {
      this.write(userFrame(this.promptText(), this.readImages()));
    } catch (error) {
      // A prompt that never left the host must not leave a process behind holding the session.
      this.fail((error as Error).message);
    }
    try {
      await this.ready.promise;
      return this;
    } finally {
      clearTimeout(timeout);
    }
  }

  private promptText(): string {
    return this.input.prompt;
  }

  private modelArg(model: ProviderModel): string {
    return model.variant ? `${model.modelId}` : model.modelId;
  }

  private readImages(): Array<{ mime: string; base64: string }> {
    return (this.input.images ?? []).map((image: AgentImage) => ({
      mime: image.mime,
      base64: readFileSync(image.path).toString("base64"),
    }));
  }

  private write(frame: Record<string, unknown>): void {
    const stdin = this.child?.stdin;
    if (!stdin) throw new AgentTransportError(this.agentId, "process has no stdin");
    stdin.write(`${JSON.stringify(frame)}\n`);
  }

  private onFrame(frame: Frame): void {
    if (this.settled) return;
    const session = initSessionId(frame);
    if (session) {
      if (this.initialized) return;
      this.initialized = true;
      this.ready.resolve();
      const resumed = this.nativeId !== null;
      this.nativeId = session;
      if (resumed) {
        this.queue.push(this.emit(this.sessionId, this.turnId, { type: "session.resumed", nativeSessionId: session }));
      } else {
        this.queue.push(this.emit(this.sessionId, this.turnId, {
          type: "session.started", nativeSessionId: session, model: this.input.model ?? null,
        }));
      }
      return;
    }
    const delta = streamEventDelta(frame);
    if (delta) {
      if (delta.kind === "text") this.streamed += delta.text;
      this.queue.push(this.emit(this.sessionId, this.turnId, {
        type: delta.kind === "text" ? "text.delta" : "reasoning.delta",
        text: delta.text,
      }));
      return;
    }
    const control = controlRequest(frame);
    if (control) {
      if (this.input.privateCheck || this.input.qqGuest) { this.fail("受限回合拒绝工具与控制请求"); return; }
      if (this.settled || this.approvals.has(control.requestId)) return;
      this.approvals.set(control.requestId, control);
      this.queue.push(this.emit(this.sessionId, this.turnId, control.kind === "question"
        ? {
            type: "question.requested",
            requestId: control.requestId,
            title: control.title,
            questions: [{ question: control.detail ?? control.title, options: [], canDecline: true }],
          }
        : {
            type: "approval.requested",
            requestId: control.requestId,
            title: this.input.worker && typeof control.input?.command === "string" ? control.input.command : control.title,
            ...(control.kind === "unsupported" ? { unsupported: true } : {}),
            ...(control.detail ? { detail: control.detail } : {}),
          }));
      return;
    }
    if (isResult(frame)) {
      const usage = resultUsage(frame);
      if (usage) {
        this.queue.push(this.emit(this.sessionId, this.turnId, { type: "usage.updated", ...usage }));
      }
      const ok = frame.is_error !== true && frame.subtype !== "error";
      this.deadline ??= quotaDeadline(frame);
      const limited = this.limited || usageLimit(frame.result) || usageLimit(frame.errors);
      this.finish(ok, ok ? (typeof frame.subtype === "string" ? frame.subtype : "end_turn") : limited ? "usage_limit" : "failed");
      return;
    }
    if (frame.type === "rate_limit_event" && (frame.rate_limit_info as {status?:string})?.status === "rejected") {
      this.limited = true;
      this.deadline = quotaDeadline(frame);
    }
    if (frame.type === "assistant") {
      if (usageLimit(frame.error)) this.deadline ??= quotaDeadline(frame.error);
      this.limited ||= usageLimit(frame.error);
      const message = frame.message as { content?: Array<{ type?: string; text?: string; name?: string; id?: string }> } | undefined;
      for (const block of message?.content ?? []) {
        if (block.type === "text" && typeof block.text === "string" && block.text) {
          const text = block.text;
          if (this.streamed.startsWith(text)) {
            this.streamed = this.streamed.slice(text.length);
            continue;
          }
          const rest = text.startsWith(this.streamed) ? text.slice(this.streamed.length) : text;
          this.streamed = "";
          this.queue.push(this.emit(this.sessionId, this.turnId, { type: "text.delta", text: rest }));
        } else if (block.type === "tool_use" && typeof block.name === "string") {
          this.queue.push(this.emit(this.sessionId, this.turnId, {
            type: "tool.started", itemId: String(block.id ?? block.name), title: block.name,
          }));
        }
      }
    }
  }

  async steer(text: string): Promise<SteerOutcome> {
    if (this.settled || !this.child) return "refused";
    try {
      // A fresh uuid marks the words, so a `result` read while they are in flight can hold for them.
      this.write(userFrame(text, [], crypto.randomUUID()));
      return "steered";
    } catch {
      return "refused";
    }
  }

  async interrupt(): Promise<void> {
    if (this.settled) return;
    // Closing stdin ends the turn but keeps the session resumable through the native id.
    try {
      this.child?.stdin?.end();
    } catch {
      // Already closed.
    }
    this.finish(true, "interrupted");
  }

  async resume(input?: ResumeInput): Promise<ResumeOutcome> {
    if (!input?.cursor) return { resumed: false, nativeSessionId: this.nativeId, rebuilt: false };
    this.nativeId = input.cursor;
    return { resumed: true, nativeSessionId: input.cursor, rebuilt: false };
  }

  async cancel(): Promise<void> {
    if (this.settled) return;
    this.finish(false, "cancelled");
    this.child?.kill("SIGTERM");
  }

  async respondApproval(requestId: string, decision: ApprovalDecision): Promise<ApprovalOutcome> {
    const request = this.approvals.get(requestId);
    if (this.settled || !request || request.kind === "unsupported") return "unavailable";
    if (request.kind === "question"
      ? decision.behavior !== "deny" && (decision.behavior !== "answer" || !decision.message?.trim())
      : decision.behavior !== "allow" && decision.behavior !== "deny") return "invalid_request";
    this.approvals.delete(requestId);
    const response = request.kind === "question" && decision.behavior === "deny"
      ? { action: "decline" }
      : decision.behavior === "answer"
      ? { action: "accept", content: { [request.field!]: decision.message } }
      : decision.behavior === "allow"
        ? { behavior: "allow", updatedInput: request.input ?? {} }
        : { behavior: "deny", message: decision.message ?? "Denied by the person" };
    this.write(controlResponse(requestId, response));
    this.queue.push(this.emit(this.sessionId, this.turnId, {
      type: "approval.resolved", requestId, behavior: decision.behavior,
    }));
    return decision.behavior === "allow" ? "allowed-once" : decision.behavior === "answer" ? "answered" : "rejected";
  }

  nativeTui(): NativeTuiDescriptor {
    return { command: "claude", args: [], env: { HOME: this.options.home } };
  }

  async close(): Promise<void> {
    if (!this.settled) await this.cancel();
    this.queue.close();
    // A closed session releases its process even when the turn had already ended.
    try {
      this.child?.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  }

  private finish(ok: boolean, stopReason: string): void {
    if (this.settled) return;
    this.settled = true;
    this.ready.resolve();
    this.queue.push(this.emit(this.sessionId, this.turnId, {
      type: "turn.completed", ok, stopReason, ...(!ok ? { failure: { ...(stopReason === "usage_limit" && this.deadline ? { resetsAt: this.deadline } : {}), class: stopReason === "usage_limit" ? "usage_limit" as const : "provider" as const } } : {}),
    }));
    this.queue.close();
    this.child?.kill("SIGTERM");
  }

  private fail(message: string): void {
    if (this.settled) return;
    this.settled = true;
    this.ready.reject(new AgentTransportError(this.agentId, message));
    this.queue.push(this.emit(this.sessionId, this.turnId, { type: "error", message, terminal: true }));
    this.queue.push(this.emit(this.sessionId, this.turnId, { type: "turn.completed", ok: false, stopReason: "failed", failure: { class: "transport" } }));
    this.queue.close();
    try {
      this.child?.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  }
}
