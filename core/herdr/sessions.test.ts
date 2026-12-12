import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentRecord } from "../environments/types.ts";
import type { RequestContext, RouteResult } from "../http/context.ts";
import { Router } from "../http/router.ts";
import type { TerminalService } from "../terminal/service.ts";
import type { InterruptResult, SendResult, Terminal } from "../terminal/types.ts";
import { registerHerdrRoutes } from "./routes.ts";
import { HerdrSessions } from "./sessions.ts";

const fixtures: { directory: string; sessions: HerdrSessions }[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const fixture of fixtures.splice(0)) {
    fixture.sessions.close();
    const target = resolve(fixture.directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("eac-herdr-contract-")) throw new Error("invalid fixture cleanup path");
    rmSync(target, { recursive: true, force: true });
  }
});

function fixture(saved?: Record<string, unknown>[]) {
  const directory = mkdtempSync(join(tmpdir(), "eac-herdr-contract-"));
  vi.stubEnv("CODEX_HOME", directory);
  if (saved) writeFileSync(join(directory, "herdr-sessions.json"), JSON.stringify(saved));
  const events = new EventEmitter();
  const terminals = Object.assign(events, {
    nativeAddress: vi.fn(() => "native-terminal"),
    get: vi.fn((_id: string) => ({ id: "terminal-1", closedAt: undefined as string | undefined })),
    start: vi.fn(async () => ({ id: "terminal-1" })),
    inspect: vi.fn(async (): Promise<Terminal> => ({ address: "native-terminal", argv: ["codex"], cwd: directory, state: "live", created_ms: 1, screen: "exact", cols: 80, rows: 24, pid: null, labels: {} })),
    send: vi.fn(async (): Promise<SendResult> => ({ turn: 1 })),
    interrupt: vi.fn(async (): Promise<InterruptResult> => ({ outcome: "stopped", key: "stop" })),
    kill: vi.fn(async () => ({ id: "terminal-1" })),
  });
  const local = { id: "local", capabilities: { homeDir: directory }, tools: [{ name: "codex", status: "installed" }] } as EnvironmentRecord;
  const sessions = new HerdrSessions(terminals as unknown as TerminalService, local, directory);
  fixtures.push({ directory, sessions });
  const router = new Router();
  registerHerdrRoutes(router, sessions);
  return {
    directory, terminals, sessions, router,
    create: () => sessions.create({ project: directory, title: "Fixture", tool: "codex" }),
    restart: () => {
      sessions.close();
      const restarted = new HerdrSessions(terminals as unknown as TerminalService, local, directory);
      fixtures.push({ directory, sessions: restarted });
      return restarted;
    },
  };
}

function savedSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "saved", title: "Fixture", project: "/fixture", tool: "codex", terminalId: "terminal-1", createdAt: "2026-12-10T00:00:00.000Z", conversation: true, ...overrides };
}

async function request(router: Router, method: string, path: string, body?: unknown): Promise<RouteResult> {
  const found = router.match(method, path);
  if (!found || typeof found !== "object") throw new Error("fixture route not found");
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { headers: { "content-type": "application/json" } }) as IncomingMessage;
  const result = await found.route.handler({ req, params: found.params } as RequestContext);
  if (!result) throw new Error("fixture route returned no result");
  return result;
}

describe("Herdr execution and lifecycle contract", () => {
  it("starts one native CLI and advances its persisted sequence only after successful sends", async () => {
    const { sessions, terminals, create, directory, restart } = fixture();
    const session = await create();
    expect(session).toMatchObject({ executionId: 0, executionIdentity: "herdr", status: "unknown", running: false });
    expect(terminals.start).toHaveBeenCalledWith(expect.objectContaining({ cwd: realpathSync(directory), tool: "codex" }));
    expect(terminals.start.mock.calls[0]?.[0]).not.toHaveProperty("args");
    const first = await sessions.send(session.id, "first", { commandId: "first" });
    expect(first).toMatchObject({ executionId: 1, action: "send", accepted: true, outcome: "accepted" });
    terminals.send.mockRejectedValueOnce(new Error("synthetic terminal failure"));
    await expect(sessions.send(session.id, "failed", { commandId: "failed" })).rejects.toThrow("synthetic terminal failure");
    expect(sessions.list()[0]?.executionId).toBe(1);
    expect((await sessions.send(session.id, "second", { commandId: "second" })).executionId).toBe(2);
    expect(restart().list()[0]).toMatchObject({ id: session.id, terminalId: session.terminalId, executionId: 2, status: "unknown" });
    expect(terminals.start).toHaveBeenCalledTimes(1);
  });

  it("rejects a delayed interrupt for an old execution after the next send completes", async () => {
    const { sessions, terminals, create } = fixture();
    const session = await create();
    await sessions.send(session.id, "first", { commandId: "first" });
    const sending = Promise.withResolvers<void>();
    const release = Promise.withResolvers<SendResult>();
    terminals.send.mockImplementationOnce(() => { sending.resolve(); return release.promise; });
    const next = sessions.send(session.id, "second", { commandId: "second" });
    await sending.promise;
    const stale = sessions.interrupt(session.id, { commandId: "old-stop", expectedExecutionId: 1 });
    const rejected = expect(stale).rejects.toMatchObject({ code: "stale_execution", status: 409 });
    release.resolve({ turn: 2 });
    await next;
    await rejected;
    expect(terminals.interrupt).not.toHaveBeenCalled();
    expect(sessions.list()[0]?.executionId).toBe(2);
  });

  it("serializes a new send behind an interrupt already dispatched for the current execution", async () => {
    const { sessions, terminals, create } = fixture();
    const session = await create();
    await sessions.send(session.id, "first", { commandId: "first" });
    const stopping = Promise.withResolvers<void>();
    const release = Promise.withResolvers<InterruptResult>();
    terminals.interrupt.mockImplementationOnce(() => { stopping.resolve(); return release.promise; });
    const stopped = sessions.interrupt(session.id, { commandId: "stop", expectedExecutionId: 1 });
    await stopping.promise;
    const next = sessions.send(session.id, "second", { commandId: "second" });
    expect(terminals.send).toHaveBeenCalledTimes(1);
    release.resolve({ outcome: "stopped", key: "stop" });
    expect((await stopped).executionId).toBe(1);
    expect((await next).executionId).toBe(2);
  });

  it("keeps interrupt separate from explicitly confirmed end and reads ended history", async () => {
    const { sessions, terminals, create } = fixture();
    const session = await create();
    await sessions.send(session.id, "first", { commandId: "send" });
    await sessions.interrupt(session.id, { commandId: "stop", expectedExecutionId: 1 });
    expect(terminals.kill).not.toHaveBeenCalled();
    expect(sessions.list()[0]?.endedAt).toBeUndefined();
    await expect(sessions.end(session.id, { commandId: "end" } as Parameters<HerdrSessions["end"]>[1])).rejects.toMatchObject({ code: "invalid_request", status: 400 });
    expect(terminals.kill).not.toHaveBeenCalled();
    const ended = await sessions.end(session.id, { commandId: "end", confirm: true });
    expect(ended).toMatchObject({ outcome: "ended", executionId: 1 });
    expect(terminals.kill).toHaveBeenCalledExactlyOnceWith(session.terminalId);
    expect(terminals.interrupt).toHaveBeenCalledTimes(1);
    expect(sessions.list()[0]).toMatchObject({ status: "ended", running: false, endedAt: expect.any(String) });
    expect(await sessions.conversation(session.id)).toMatchObject({ messages: [], status: "ended", executionId: 1, approvals: [], approvalsSupported: false });
    expect(terminals.inspect).not.toHaveBeenCalled();
    await expect(sessions.send(session.id, "late", { commandId: "late" })).rejects.toMatchObject({ code: "ended", status: 409 });
    await expect(sessions.interrupt(session.id, { commandId: "late-stop", expectedExecutionId: 1 })).rejects.toMatchObject({ code: "ended", status: 409 });
  });

  it("ends a terminal that already exited without killing or interrupting it again", async () => {
    const { sessions, terminals, create } = fixture();
    const session = await create();
    terminals.get.mockReturnValue({ id: session.terminalId, closedAt: "2026-12-11T00:00:00.000Z" });
    await sessions.end(session.id, { commandId: "end", confirm: true });
    expect(terminals.kill).not.toHaveBeenCalled();
    expect(terminals.interrupt).not.toHaveBeenCalled();
    expect(sessions.list()[0]?.endedAt).toBeTruthy();
  });

  it("keeps original linked transcript readable after end without reconnecting the terminal", async () => {
    const setup = fixture();
    const transcript = join(setup.directory, "fixture-rollout.jsonl");
    const rows = [
      { type: "session_meta", payload: { id: "fixture-thread" } },
      { type: "event_msg", payload: { type: "task_started", turn_id: "fixture-turn" } },
      { type: "event_msg", payload: { type: "user_message", message: "fixture history" } },
      { type: "event_msg", payload: { type: "task_complete" } },
    ];
    writeFileSync(transcript, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    writeFileSync(join(setup.directory, "herdr-sessions.json"), JSON.stringify([savedSession({ transcript, threadId: "fixture-thread", endedAt: "2026-12-11T00:00:00.000Z", executionId: 3 })]));
    const sessions = setup.restart();
    expect(await sessions.conversation("saved")).toMatchObject({ executionId: 3, status: "ended", messages: [{ role: "user", text: "fixture history" }] });
    expect(setup.terminals.inspect).not.toHaveBeenCalled();
    expect(setup.terminals.start).not.toHaveBeenCalled();
  });
});

describe("Herdr bounded command receipts", () => {
  it("replays concurrent and later identical send commands without resending", async () => {
    const { sessions, terminals, create } = fixture();
    const session = await create();
    const release = Promise.withResolvers<SendResult>();
    terminals.send.mockImplementationOnce(() => release.promise);
    const first = sessions.send(session.id, "same", { commandId: "same" });
    const replay = sessions.send(session.id, "same", { commandId: "same" });
    release.resolve({ turn: 1 });
    const receipt = await first;
    expect(await replay).toBe(receipt);
    await sessions.send(session.id, "next", { commandId: "next" });
    expect(await sessions.send(session.id, "same", { commandId: "same" })).toBe(receipt);
    expect(terminals.send).toHaveBeenCalledTimes(2);
    expect(sessions.list()[0]?.executionId).toBe(2);
  });

  it("rejects commandId reuse for changed content, action or session", async () => {
    const { sessions, terminals, create } = fixture();
    const first = await create();
    const second = await create();
    await sessions.send(first.id, "same", { commandId: "used" });
    await expect(sessions.send(first.id, "changed", { commandId: "used" })).rejects.toMatchObject({ code: "conflict", status: 409 });
    await expect(sessions.interrupt(first.id, { commandId: "used", expectedExecutionId: 1 })).rejects.toMatchObject({ code: "conflict", status: 409 });
    await expect(sessions.send(second.id, "same", { commandId: "used" })).rejects.toMatchObject({ code: "conflict", status: 409 });
    expect(terminals.send).toHaveBeenCalledTimes(1);
    expect(terminals.interrupt).not.toHaveBeenCalled();
  });

  it("replays an old interrupt receipt after a later execution without interrupting again", async () => {
    const { sessions, terminals, create } = fixture();
    const session = await create();
    await sessions.send(session.id, "first", { commandId: "first" });
    const receipt = await sessions.interrupt(session.id, { commandId: "stop", expectedExecutionId: 1 });
    await sessions.send(session.id, "second", { commandId: "second" });
    expect(await sessions.interrupt(session.id, { commandId: "stop", expectedExecutionId: 1 })).toBe(receipt);
    await expect(sessions.interrupt(session.id, { commandId: "stop", expectedExecutionId: 2 })).rejects.toMatchObject({ code: "conflict", status: 409 });
    expect(terminals.interrupt).toHaveBeenCalledTimes(1);
  });

  it("replays end after closure and rejects a new end command on the closed session", async () => {
    const { sessions, terminals, create } = fixture();
    const session = await create();
    const receipt = await sessions.end(session.id, { commandId: "end", confirm: true });
    expect(await sessions.end(session.id, { commandId: "end", confirm: true })).toBe(receipt);
    await expect(sessions.end(session.id, { commandId: "another-end", confirm: true })).rejects.toMatchObject({ code: "ended", status: 409 });
    expect(terminals.kill).toHaveBeenCalledTimes(1);
  });

  it("retains only 256 command records and does not persist command payloads", async () => {
    const { sessions, terminals, create, directory } = fixture();
    const session = await create();
    for (let command = 0; command < 257; command += 1) await sessions.send(session.id, "bounded synthetic input", { commandId: `command-${command}` });
    await sessions.send(session.id, "bounded synthetic input", { commandId: "command-256" });
    expect(terminals.send).toHaveBeenCalledTimes(257);
    await sessions.send(session.id, "bounded synthetic input", { commandId: "command-0" });
    expect(terminals.send).toHaveBeenCalledTimes(258);
    expect(readFileSync(join(directory, "herdr-sessions.json"), "utf8")).not.toContain("bounded synthetic input");
  });
});

describe("Herdr summary and unsupported approvals", () => {
  it("migrates legacy sequences and caps summary output without inspecting terminals or transcripts", () => {
    const { sessions, terminals } = fixture(Array.from({ length: 103 }, (_, index) => savedSession({ id: `saved-${index}`, terminalId: `terminal-${index}` })));
    expect(sessions.totalCount).toBe(103);
    expect(sessions.list()).toHaveLength(100);
    expect(sessions.list()[0]).toMatchObject({ executionId: 0, lastActivityAt: "2026-12-10T00:00:00.000Z", status: "unknown", approvalCount: 0, approvalsSupported: false });
    expect(terminals.inspect).not.toHaveBeenCalled();
    expect(terminals.send).not.toHaveBeenCalled();
  });

  it("updates activity and state from terminal events and clears stale state on resync", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T00:00:00.000Z"));
    const { sessions, terminals, create } = fixture();
    const session = await create();
    vi.setSystemTime(new Date("2026-12-11T00:01:00.000Z"));
    terminals.emit("status", { terminalId: session.terminalId, status: { state: "busy" } });
    expect(sessions.list()[0]).toMatchObject({ running: true, needsInput: false, status: "running", lastActivityAt: "2026-12-11T00:01:00.000Z" });
    terminals.emit("status", { terminalId: session.terminalId, status: { state: "blocked" } });
    expect(sessions.list()[0]).toMatchObject({ running: false, needsInput: true, approvalCount: 0, approvalsSupported: false });
    terminals.emit("resync", { terminalId: session.terminalId, reason: "fixture reconnect" });
    expect(sessions.list()[0]).toMatchObject({ status: "unknown", running: false, needsInput: false });
    terminals.emit("exit", { terminalId: session.terminalId });
    expect(sessions.list()[0]?.status).toBe("ended");
    expect(terminals.inspect).not.toHaveBeenCalled();
    sessions.close();
    expect(terminals.listenerCount("status")).toBe(0);
    expect(terminals.listenerCount("exit")).toBe(0);
  });

  it("exposes no fabricated approvals or approval actions when a terminal needs input", async () => {
    const { sessions, terminals, create, router } = fixture();
    const session = await create();
    const terminal = await terminals.inspect();
    terminals.inspect.mockResolvedValue({ ...terminal, status: { state: "needs_input" } });
    const conversation = await sessions.conversation(session.id);
    expect(conversation).toMatchObject({ executionId: 0, status: "needs_input", running: false, needsInput: true, approvals: [], approvalCount: 0, approvalsSupported: false });
    expect(conversation.notice).toContain("原终端处理");
    expect(router.match("POST", `/api/v1/herdr/sessions/${session.id}/approvals`)).toBeUndefined();
    expect(terminals.send).not.toHaveBeenCalled();
    expect(terminals.interrupt).not.toHaveBeenCalled();
  });
});

describe("Herdr routes", () => {
  it("retains device scope for writes and readonly scope for summaries", () => {
    const { router } = fixture();
    for (const path of ["/api/v1/herdr/sessions", "/api/v1/herdr/sessions/one/messages", "/api/v1/herdr/sessions/one/interrupt", "/api/v1/herdr/sessions/one/end"]) {
      const found = router.match("POST", path);
      expect(found && typeof found === "object" && found.route.scope).toBe("device");
    }
    const found = router.match("GET", "/api/v1/herdr/sessions");
    expect(found && typeof found === "object" && found.route.scope).toBe("readonly");
  });

  it("returns bounded list metadata and conversation flags", async () => {
    const { router, create } = fixture();
    const session = await create();
    expect((await request(router, "GET", "/api/v1/herdr/sessions")).body).toMatchObject({ totalCount: 1, truncated: false, sessions: [{ id: session.id, executionId: 0, running: false, approvalCount: 0, approvalsSupported: false }] });
    expect((await request(router, "GET", `/api/v1/herdr/sessions/${session.id}/conversation`)).body).toMatchObject({ executionId: 0, executionIdentity: "herdr", status: "unknown", approvalsSupported: false });
  });

  it("requires command identity, exact execution and explicit end confirmation", async () => {
    const { router, create, terminals } = fixture();
    const session = await create();
    const base = `/api/v1/herdr/sessions/${session.id}`;
    await expect(request(router, "POST", `${base}/messages`, { text: "hello" })).rejects.toMatchObject({ code: "invalid_request", status: 400 });
    await expect(request(router, "POST", `${base}/interrupt`, { commandId: "stop" })).rejects.toMatchObject({ code: "invalid_request", status: 400 });
    await expect(request(router, "POST", `${base}/interrupt`, { commandId: "stop", expectedExecutionId: "0" })).rejects.toMatchObject({ code: "invalid_request", status: 400 });
    await expect(request(router, "POST", `${base}/end`, { commandId: "end" })).rejects.toMatchObject({ code: "invalid_request", status: 400 });
    await expect(request(router, "POST", `${base}/end`, { commandId: "end", confirm: false })).rejects.toMatchObject({ code: "invalid_request", status: 400 });
    expect(terminals.send).not.toHaveBeenCalled();
    expect(terminals.interrupt).not.toHaveBeenCalled();
    expect(terminals.kill).not.toHaveBeenCalled();
  });

  it("maps stale_execution, conflict, ended and not_found without disclosing terminal content", async () => {
    const { router, terminals, create } = fixture();
    const session = await create();
    const base = `/api/v1/herdr/sessions/${session.id}`;
    const first = await request(router, "POST", `${base}/messages`, { commandId: "first", text: "synthetic input" });
    expect(first.body).toMatchObject({ accepted: true, receipt: { executionId: 1 } });
    expect((await request(router, "POST", `${base}/messages`, { commandId: "first", text: "synthetic input" })).body).toEqual(first.body);
    await expect(request(router, "POST", `${base}/interrupt`, { commandId: "stale", expectedExecutionId: 0 })).rejects.toMatchObject({ code: "stale_execution", status: 409 });
    await expect(request(router, "POST", `${base}/messages`, { commandId: "first", text: "changed" })).rejects.toMatchObject({ code: "conflict", status: 409 });
    terminals.send.mockRejectedValueOnce(new Error("private synthetic terminal output"));
    await expect(request(router, "POST", `${base}/messages`, { commandId: "failed", text: "hello" })).rejects.toMatchObject({ code: "herdr_unavailable", status: 502, message: "Herdr 服务不可用" });
    await request(router, "POST", `${base}/end`, { commandId: "end", confirm: true });
    await expect(request(router, "POST", `${base}/messages`, { commandId: "late", text: "hello" })).rejects.toMatchObject({ code: "ended", status: 409 });
    await expect(request(router, "GET", "/api/v1/herdr/sessions/missing/conversation")).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(terminals.interrupt).not.toHaveBeenCalled();
  });
});
