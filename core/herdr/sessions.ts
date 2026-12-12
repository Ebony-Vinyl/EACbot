import { readHerdrImage } from "./images.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { HerdrSession, HerdrConversation, HerdrCommandReceipt, HerdrStatus } from "../../packages/agent-protocol/herdr.ts";
import type { EnvironmentRecord, ToolName } from "../environments/types.ts";
import type { TerminalService } from "../terminal/service.ts";
import type { Status } from "../terminal/types.ts";
import { codexMessages, findCodexTranscript } from "./transcript.ts";

type SessionRecord = Pick<HerdrSession, "id" | "title" | "project" | "tool" | "terminalId" | "createdAt" | "endedAt" | "conversation" | "executionId" | "lastActivityAt"> & {
  transcript?: string;
  threadId?: string;
  socket?: string;
  serverTerminalId?: string;
  runtimeDir?: string;
};
type CommandRecord = { fingerprint: string; result: Promise<HerdrCommandReceipt>; settled: boolean };
type CommandInput = { commandId: string };
type InterruptInput = CommandInput & { expectedExecutionId: number };
type EndInput = CommandInput & { confirm: true };
type HerdrErrorCode = "not_found" | "ended" | "stale_execution" | "conflict" | "invalid_request" | "not_supported";

const MAX_COMMANDS = 256;
const MAX_SESSIONS = 100;
const APPROVAL_NOTICE = "结构化审批暂不可用，请到原终端处理。";

export class HerdrSessionError extends Error {
  readonly code: HerdrErrorCode;
  readonly status: number;

  constructor(code: HerdrErrorCode, message: string, status: number) {
    super(message);
    this.name = "HerdrSessionError";
    this.code = code;
    this.status = status;
  }
}

export class HerdrSessions {
  readonly #records: SessionRecord[];
  readonly #file: string;
  readonly #home: string;
  readonly #states = new Map<string, HerdrStatus>();
  readonly #queues = new Map<string, Promise<void>>();
  readonly #commands = new Map<string, CommandRecord>();
  readonly terminals: TerminalService;
  readonly local: EnvironmentRecord;
  constructor(terminals: TerminalService, local: EnvironmentRecord, directory: string) {
    this.terminals = terminals; this.local = local;
    this.#file = join(directory, "herdr-sessions.json");
    this.#home = process.env.CODEX_HOME || join(local.capabilities.homeDir!, ".codex");
    const saved: unknown = existsSync(this.#file) ? JSON.parse(readFileSync(this.#file, "utf8")) : [];
    if (!Array.isArray(saved)) throw new Error("Herdr 会话文件格式错误");
    this.#records = saved.map(value => {
      if (!value || typeof value !== "object") throw new Error("Herdr 会话记录格式错误");
      for (const field of ["id", "title", "project", "tool", "terminalId", "createdAt"]) if (typeof value[field] !== "string") throw new Error(`Herdr 会话缺少 ${field}`);
      for (const field of ["transcript", "threadId", "socket", "serverTerminalId", "runtimeDir", "endedAt", "lastActivityAt"]) if (value[field] !== undefined && typeof value[field] !== "string") throw new Error(`Herdr 会话 ${field} 格式错误`);
      if (value.executionId !== undefined && (!Number.isSafeInteger(value.executionId) || value.executionId < 0)) throw new Error("Herdr 会话 executionId 格式错误");
      return { ...value, executionId: value.executionId ?? 0, lastActivityAt: value.lastActivityAt ?? value.createdAt } as SessionRecord;
    });
    this.terminals.on("status", this.#onStatus);
    this.terminals.on("exit", this.#onExit);
    this.terminals.on("resync", this.#onResync);
  }

  get totalCount(): number { return this.#records.length; }

  list(): HerdrSession[] {
    return this.#records.slice(0, MAX_SESSIONS).map(record => this.#session(record));
  }
  async create(input: { project: string; tool: ToolName; title: string }): Promise<HerdrSession> {
    const project = realpathSync(input.project);
    if (!statSync(project).isDirectory()) throw new HerdrSessionError("invalid_request", "请选择项目文件夹", 400);
    if (!this.local.tools.some(tool => tool.name === input.tool && tool.status === "installed")) throw new HerdrSessionError("not_supported", "本机尚未安装这个 Agent", 409);
    const id = randomUUID();
    const terminal = await this.terminals.start({ environmentId: this.local.id, tool: input.tool, missionId: `herdr:${id}`, runId: id, cwd: project });
    const now = new Date().toISOString();
    const record: SessionRecord = { id, title: input.title.trim() || `${basename(project)} · ${input.tool}`, project, tool: input.tool, terminalId: terminal.id, createdAt: now, lastActivityAt: now, executionId: 0, conversation: input.tool === "codex" };
    this.#records.unshift(record);
    this.#save();
    return this.#session(record);
  }
  async conversation(id: string): Promise<HerdrConversation> {
    const record = this.#require(id, true);
    if (record.socket) throw new HerdrSessionError("not_supported", "这是旧接入方式的会话，原记录已保留；请新建原生终端会话", 409);
    if (record.tool !== "codex") throw new HerdrSessionError("not_supported", "此 Agent 暂通过原生终端交互", 409);
    if (!record.endedAt && !this.terminals.get(record.terminalId)?.closedAt) {
      const terminal = await this.terminals.inspect(record.terminalId);
      if (!record.transcript) {
        const found = await findCodexTranscript(terminal.pid, this.#home, terminal.labels["alma.session"]);
        if (found) { record.transcript = found.path; record.threadId = found.threadId; this.#save(); }
      }
      this.#observe(record, terminal.state === "finished" ? "ended" : terminalStatus(terminal.status));
    }
    const messages = record.transcript && record.threadId ? await codexMessages(this.#home, record.transcript, record.threadId) : [];
    const session = this.#session(record);
    const notice = session.status === "ended" ? "终端已结束，已关联的历史记录仍保留。"
      : session.needsInput ? "Agent 正等待输入或授权，请到原终端处理。"
      : !record.transcript ? "正在等待原生会话记录。如果终端已有回复，对话记录关联尚未完成；可先在终端继续。" : "";
    return {
      messages, approvals: [], executionId: session.executionId, executionIdentity: session.executionIdentity,
      lastActivityAt: session.lastActivityAt, status: session.status, running: session.running,
      needsInput: session.needsInput, approvalCount: 0, approvalsSupported: false,
      notice: [notice, APPROVAL_NOTICE].filter(Boolean).join(" "),
    };
  }
  async image(id: string, messageId: string, offset: number): Promise<{ dataUrl: string }> {
    const record = this.#require(id, true);
    const message = (await this.conversation(id)).messages.find(message => message.id === messageId && message.role === "assistant");
    if (!message) throw new HerdrSessionError("not_found", "找不到这条原生回复", 404);
    return readHerdrImage(message.text, offset, record.project);
  }
  async send(id: string, text: string, input: CommandInput): Promise<HerdrCommandReceipt> {
    if (typeof text !== "string" || !text.trim() || text.length > 32000) throw new HerdrSessionError("invalid_request", "消息必须是非空且有界的文本", 400);
    return this.#command(id, "send", input, [text], async record => {
      if (record.socket) throw new HerdrSessionError("not_supported", "旧会话只保留查看，请新建原生终端会话", 409);
      if (record.executionId >= Number.MAX_SAFE_INTEGER) throw new HerdrSessionError("conflict", "会话执行序号已用尽", 409);
      const sent = await this.terminals.send(record.terminalId, text);
      record.executionId += 1;
      record.lastActivityAt = new Date().toISOString();
      this.#states.set(record.id, terminalStatus(sent.status ? { state: sent.status } : undefined));
      this.#save();
      return this.#receipt(record, "send", input.commandId, "accepted");
    });
  }

  async interrupt(id: string, input: InterruptInput): Promise<HerdrCommandReceipt> {
    if (!Number.isSafeInteger(input?.expectedExecutionId) || input.expectedExecutionId < 0) throw new HerdrSessionError("invalid_request", "expectedExecutionId 必须是非负整数", 400);
    return this.#command(id, "interrupt", input, [input.expectedExecutionId], async record => {
      if (record.executionId !== input.expectedExecutionId) throw new HerdrSessionError("stale_execution", "会话执行已变化，请刷新后重试", 409);
      const interrupted = await this.terminals.interrupt(record.terminalId);
      const outcome = interruptOutcome(interrupted.outcome);
      record.lastActivityAt = new Date().toISOString();
      this.#states.set(record.id, outcome === "exited" ? "ended" : "unknown");
      this.#save();
      return this.#receipt(record, "interrupt", input.commandId, outcome);
    });
  }

  async end(id: string, input: EndInput): Promise<HerdrCommandReceipt> {
    if (input?.confirm !== true) throw new HerdrSessionError("invalid_request", "结束会话需要 confirm: true", 400);
    return this.#command(id, "end", input, [input.confirm], async record => {
      if (record.endedAt) throw new HerdrSessionError("ended", "会话已经结束", 409);
      if (!this.terminals.get(record.terminalId)?.closedAt) await this.terminals.kill(record.terminalId);
      if (record.serverTerminalId && !this.terminals.get(record.serverTerminalId)?.closedAt) await this.terminals.kill(record.serverTerminalId);
      record.endedAt = new Date().toISOString();
      record.lastActivityAt = record.endedAt;
      this.#save();
      return this.#receipt(record, "end", input.commandId, "ended");
    });
  }

  close(): void {
    this.terminals.off("status", this.#onStatus);
    this.terminals.off("exit", this.#onExit);
    this.terminals.off("resync", this.#onResync);
  }

  #session(record: SessionRecord): HerdrSession {
    const status = record.endedAt || this.terminals.get(record.terminalId)?.closedAt ? "ended" : this.#states.get(record.id) ?? "unknown";
    return {
      id: record.id, title: record.title, project: record.project, tool: record.tool,
      terminalId: record.terminalId, createdAt: record.createdAt,
      ...(record.endedAt ? { endedAt: record.endedAt } : {}),
      nativeAddress: !record.socket && status !== "ended" ? this.terminals.nativeAddress(record.terminalId) : undefined,
      conversation: record.tool === "codex" && !record.socket,
      executionId: record.executionId, executionIdentity: "herdr", lastActivityAt: record.lastActivityAt,
      status, running: status === "running", needsInput: status === "needs_input", approvalCount: 0, approvalsSupported: false,
    };
  }

  #command(id: string, action: HerdrCommandReceipt["action"], input: CommandInput, content: unknown[], run: (record: SessionRecord) => Promise<HerdrCommandReceipt>): Promise<HerdrCommandReceipt> {
    if (typeof input?.commandId !== "string" || !input.commandId.trim() || input.commandId.length > 160) throw new HerdrSessionError("invalid_request", "commandId 必须是非空且不超过 160 字符的字符串", 400);
    const fingerprint = createHash("sha256").update(JSON.stringify([id, action, ...content])).digest("hex");
    const previous = this.#commands.get(input.commandId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new HerdrSessionError("conflict", "commandId 已用于不同的命令", 409);
      return previous.result;
    }
    if (this.#commands.size >= MAX_COMMANDS) {
      const oldest = [...this.#commands].find(([, command]) => command.settled);
      if (!oldest) throw new HerdrSessionError("conflict", "待处理命令数量已达上限", 409);
      this.#commands.delete(oldest[0]);
    }
    const result = this.#enqueue(id, () => run(this.#require(id, action === "end")));
    const command: CommandRecord = { fingerprint, result, settled: false };
    this.#commands.set(input.commandId, command);
    void result.then(() => { command.settled = true; }, () => { command.settled = true; });
    return result;
  }

  #enqueue(id: string, run: () => Promise<HerdrCommandReceipt>): Promise<HerdrCommandReceipt> {
    const result = (this.#queues.get(id) ?? Promise.resolve()).then(run);
    const tail = result.then(() => {}, () => {});
    this.#queues.set(id, tail);
    void tail.then(() => { if (this.#queues.get(id) === tail) this.#queues.delete(id); });
    return result;
  }

  #receipt(record: SessionRecord, action: HerdrCommandReceipt["action"], commandId: string, outcome: HerdrCommandReceipt["outcome"]): HerdrCommandReceipt {
    return Object.freeze({ receiptId: randomUUID(), commandId, sessionId: record.id, action, executionId: record.executionId, accepted: true, at: record.lastActivityAt, outcome });
  }

  #require(id: string, history = false): SessionRecord {
    const record = this.#records.find(session => session.id === id);
    if (!record) throw new HerdrSessionError("not_found", "找不到这个 Herdr 会话", 404);
    if (!history && (record.endedAt || this.terminals.get(record.terminalId)?.closedAt || this.#states.get(id) === "ended")) throw new HerdrSessionError("ended", "会话已经结束", 409);
    return record;
  }

  #observe(record: SessionRecord, status: HerdrStatus): void {
    if (this.#states.get(record.id) === status) return;
    this.#states.set(record.id, status);
    record.lastActivityAt = new Date().toISOString();
    this.#save();
  }

  readonly #onStatus = (event: { terminalId: string; status: Status | null }): void => {
    const record = this.#records.find(session => session.terminalId === event.terminalId);
    if (record && !record.endedAt) this.#observe(record, terminalStatus(event.status));
  };

  readonly #onExit = (event: { terminalId: string }): void => {
    const record = this.#records.find(session => session.terminalId === event.terminalId);
    if (record && !record.endedAt) this.#observe(record, "ended");
  };

  readonly #onResync = (event: { terminalId: string }): void => {
    const record = this.#records.find(session => session.terminalId === event.terminalId);
    if (record && !record.endedAt) this.#observe(record, "unknown");
  };
  #save(): void {
    const temp = `${this.#file}.tmp`;
    writeFileSync(temp, JSON.stringify(this.#records), { mode: 0o600 });
    renameSync(temp, this.#file);
  }
}

function terminalStatus(status: Status | null | undefined): HerdrStatus {
  if (status?.state === "working" || status?.state === "busy") return "running";
  if (status?.state === "needs_input" || status?.state === "blocked") return "needs_input";
  if (status?.state === "idle" || status?.state === "ready") return "idle";
  return "unknown";
}

function interruptOutcome(outcome: string): HerdrCommandReceipt["outcome"] {
  return outcome === "stopped" || outcome === "exited" || outcome === "still_working" ? outcome : "unknown";
}
