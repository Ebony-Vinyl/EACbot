import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  actionPreconditionMatches, boundedList, checkDaozaiActionDuplicate, DAOZAI_ACTION_OPERATIONS, DAOZAI_LIMITS,
  DAOZAI_LOCAL_OPERATIONS, DAOZAI_PROTOCOL, daozaiActionRequestSchema, daozaiLocalRequestSchema,
  daozaiMessageSchema, daozaiSnapshotSchema, daozaiTargetsEqual, DaozaiProtocolError, encodeDaozaiMessage,
  parseDaozaiFrame, truncateText, type DaozaiActionRequest, type DaozaiMessage, type DaozaiSnapshot,
} from "./daozai.ts";

const fixtures = join(import.meta.dirname, "daozai-fixtures");
const fixtureText = (name: string) => readFileSync(join(fixtures, name), "utf8");
const snapshotMessage = parsed(fixtureText("valid-snapshot.json"));
if (snapshotMessage.type !== "workspace.snapshot") throw new Error("Expected the snapshot fixture.");
const snapshot = snapshotMessage.snapshot;
const actions = z.array(daozaiActionRequestSchema).parse(JSON.parse(fixtureText("valid-actions.json")));
const at = snapshot.connection.observedAt;
const scope = { workspaceId: snapshot.connection.workspaceId, generation: snapshot.connection.generation, sequence: snapshot.connection.sequence };
const localBase = { protocol: DAOZAI_PROTOCOL, type: "local.request", id: "local-frame", ...scope, requestId: "local-request" };
const localResultBase = { ...localBase, type: "local.result" };
const botTarget = { kind: "bot-thread", botId: "bot-research", threadId: "thread-research" } as const;

function parsed(frame: string | Uint8Array): DaozaiMessage {
  const result = parseDaozaiFrame(frame);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.message;
}

function parsedAction(name: string): DaozaiActionRequest {
  const message = parsed(fixtureText(name));
  if (message.type !== "action.request") throw new Error("Expected an action fixture.");
  return message;
}

function actionFor<Operation extends DaozaiActionRequest["operation"]>(operation: Operation) {
  const action = actions.find((candidate): candidate is Extract<DaozaiActionRequest, { operation: Operation }> => candidate.operation === operation);
  if (!action) throw new Error(`Missing ${operation} action fixture.`);
  return action;
}

function changedSnapshot(change: (value: DaozaiSnapshot) => void): DaozaiSnapshot {
  const value = structuredClone(snapshot);
  change(value);
  return daozaiSnapshotSchema.parse(value);
}

function rejectsSchema(value: unknown) {
  expect(parseDaozaiFrame(JSON.stringify(value))).toMatchObject({ ok: false, error: { code: "invalid_schema" } });
}

afterEach(() => vi.restoreAllMocks());

describe("shared TypeScript/Rust fixtures", () => {
  it("accepts valid-snapshot.json as a bounded Unicode summary with distinct counters", () => {
    expect(parsed(new TextEncoder().encode(fixtureText("valid-snapshot.json")))).toEqual(snapshotMessage);
    expect(snapshot.connection.label).toBe("本地工作区 🌏");
    expect(new Set(snapshot.work.items.map((item) => item.target.kind)).size).toBeGreaterThanOrEqual(3);
    expect(snapshot.needsYou.items).toHaveLength(2);
    expect(snapshot.music.items[0]?.revision).toBe(8);
    expect(snapshot.files.items[0]?.ref).toBe("file-ref-report-1");
    expect(snapshot.usage.items[0]?.used).toBe(12345);
    expect(snapshot.counts).toEqual({ rootWorkCount: 7, runningExecutionCount: 4, needsDecisionCount: 2, unreadResultCount: 1 });
    expect(parsed(encodeDaozaiMessage(snapshotMessage))).toEqual(snapshotMessage);
  });

  it("accepts every operation in valid-actions.json and its exact projection preconditions", () => {
    expect(new Set(actions.map((action) => action.operation))).toEqual(new Set(DAOZAI_ACTION_OPERATIONS));
    for (const action of actions) {
      expect(parsed(encodeDaozaiMessage(action)), action.actionId).toEqual(action);
      expect(actionPreconditionMatches(action, snapshot), action.actionId).toEqual({ ok: true });
    }
  });

  it("rejects invalid-unknown-version.json with unknown_protocol", () => {
    expect(parseDaozaiFrame(fixtureText("invalid-unknown-version.json"))).toMatchObject({ ok: false, error: { code: "unknown_protocol" } });
  });

  it("decodes invalid-stale-generation.json but rejects its stale workspace scope", () => {
    expect(actionPreconditionMatches(parsedAction("invalid-stale-generation.json"), snapshot))
      .toMatchObject({ ok: false, error: { code: "stale_generation" } });
  });

  it("decodes invalid-duplicate-action.json but rejects its reuse for a different intent", () => {
    const duplicate = z.array(daozaiActionRequestSchema).length(2).parse(JSON.parse(fixtureText("invalid-duplicate-action.json")));
    expect(checkDaozaiActionDuplicate(duplicate[0]!, [])).toEqual({ ok: true, replay: false });
    expect(checkDaozaiActionDuplicate(duplicate[1]!, [duplicate[0]!])).toMatchObject({ ok: false, error: { code: "duplicate_action" } });
  });

  it("decodes invalid-revision-conflict.json but rejects its old music revision", () => {
    expect(actionPreconditionMatches(parsedAction("invalid-revision-conflict.json"), snapshot))
      .toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
  });

  it("rejects oversized-frame.txt before invoking JSON.parse", () => {
    const oversized = fixtureText("oversized-frame.txt");
    expect(new TextEncoder().encode(oversized).byteLength).toBeGreaterThan(DAOZAI_LIMITS.frameBytes);
    const parse = vi.spyOn(JSON, "parse");
    expect(parseDaozaiFrame(oversized)).toMatchObject({ ok: false, error: { code: "frame_too_large" } });
    expect(parse).not.toHaveBeenCalled();
  });
});

describe("frame safety and budgets", () => {
  it("freezes all transport and lifecycle budgets", () => {
    expect(DAOZAI_PROTOCOL).toBe(1);
    expect(DAOZAI_LIMITS).toEqual({
      frameBytes: 262144, listItems: 100, titleCharacters: 160, previewCharacters: 600, inputCharacters: 8000,
      snapshotsPerSecond: 4, pendingWriteBytes: 1048576, pendingWriteFrames: 128,
      handshakeMs: 5000, heartbeatMs: 5000, offlineMs: 15000, actionProcessingMs: 2000, actionUnknownMs: 15000,
      shutdownMs: 3000, restartAttempts: 3, restartBackoffMs: [1000, 3000, 10000], restartStableMs: 300000,
    });
  });

  it("limits UTF-8 bytes before parsing for string and byte inputs", () => {
    const oversized = "🚀".repeat(65537);
    expect(oversized.length).toBeLessThan(DAOZAI_LIMITS.frameBytes);
    const parse = vi.spyOn(JSON, "parse");
    for (const value of [oversized, new TextEncoder().encode(oversized)]) {
      expect(parseDaozaiFrame(value)).toMatchObject({ ok: false, error: { code: "frame_too_large" } });
    }
    expect(parse).not.toHaveBeenCalled();
    expect(parseDaozaiFrame(" ".repeat(DAOZAI_LIMITS.frameBytes))).toMatchObject({ ok: false, error: { code: "invalid_json" } });
    expect(parse).toHaveBeenCalledOnce();
  });

  it.each(["{", "null", "[]", "{}", '{"protocol":1,"type":5}'])("rejects malformed envelopes without payload disclosure: %s", (value) => {
    expect(parseDaozaiFrame(value).ok).toBe(false);
    expect(JSON.stringify(parseDaozaiFrame(value))).not.toContain(value.length > 2 ? value : "never-echo-sentinel");
  });

  it("rejects invalid UTF-8 and unsupported message types explicitly", () => {
    expect(parseDaozaiFrame(new Uint8Array([0xc3, 0x28]))).toMatchObject({ ok: false, error: { code: "invalid_json" } });
    expect(parseDaozaiFrame('{"protocol":1,"type":"shell.execute","id":"bad"}'))
      .toMatchObject({ ok: false, error: { code: "unknown_type" } });
    expect(parseDaozaiFrame('{"protocol":1,"type":"ping","id":"ping","at":"2026-12-11T03:04:05.000Z"}\n{}'))
      .toMatchObject({ ok: false, error: { code: "invalid_json" } });
  });

  it("encodes one physical line and refuses invalid outbound fields", () => {
    const action = { ...actionFor("quick-ask"), text: "第一行\n第二行\r\n🚀" };
    const frame = encodeDaozaiMessage(action);
    expect(frame).not.toMatch(/[\r\n]/);
    expect(parsed(frame)).toEqual(action);
    expect(() => encodeDaozaiMessage({ ...action, text: "🚀".repeat(8001) })).toThrow(DaozaiProtocolError);
  });

  it("rejects an individually valid set of summaries that exceeds the aggregate frame budget", () => {
    const large = changedSnapshot((value) => {
      const original = value.work.items[0]!;
      value.work = { state: "ready", truncated: false, totalCount: 100, items: Array.from({ length: 100 }, (_, index) => ({
        ...original, target: { kind: "bot-thread", botId: "bot-budget", threadId: `thread-${index}` },
        title: "🚀".repeat(160), summary: "🚀".repeat(600),
      })) };
    });
    expect(() => encodeDaozaiMessage({ ...snapshotMessage, snapshot: large })).toThrowError(expect.objectContaining({ code: "frame_too_large" }));
  });

  it("truncates complete Unicode scalars and bounds lists without mutating them", () => {
    expect(truncateText("A🚀B", 2)).toBe("A🚀");
    expect(truncateText("🚀🌏", 1)).toBe("🚀");
    expect(truncateText("🚀", 0)).toBe("");
    const original = Array.from({ length: 101 }, (_, index) => index);
    expect(boundedList(original)).toEqual({ items: original.slice(0, 100), totalCount: 101, truncated: true });
    expect(original).toHaveLength(101);
    expect(boundedList(original, 0)).toEqual({ items: [], totalCount: 101, truncated: true });
    expect(() => boundedList(original, 101)).toThrow(RangeError);
    expect(() => truncateText("test", -1)).toThrow(RangeError);
    expect(() => truncateText("test", 1.5)).toThrow(RangeError);
  });

  it("counts title, preview and input budgets as Unicode scalars", () => {
    const work = snapshot.work.items[0]!;
    const value = { ...snapshot, work: { state: "ready", items: [{ ...work, title: "🚀".repeat(160), summary: "🌏".repeat(600) }], truncated: false } };
    expect(daozaiSnapshotSchema.safeParse(value).success).toBe(true);
    expect(daozaiSnapshotSchema.safeParse({ ...value, work: { ...value.work, items: [{ ...work, title: "🚀".repeat(161) }] } }).success).toBe(false);
    expect(daozaiSnapshotSchema.safeParse({ ...value, work: { ...value.work, items: [{ ...work, summary: "🌏".repeat(601) }] } }).success).toBe(false);
    expect(daozaiSnapshotSchema.safeParse({ ...value, work: { ...value.work, items: [{ ...work, title: "\ud83d" }] } }).success).toBe(false);
    expect(daozaiActionRequestSchema.safeParse({ ...actionFor("quick-ask"), text: "🚀".repeat(8000) }).success).toBe(true);
    expect(daozaiActionRequestSchema.safeParse({ ...actionFor("quick-ask"), text: "🚀".repeat(8001) }).success).toBe(false);
  });
});

describe("snapshot domain and privacy contract", () => {
  it.each(["loading", "empty", "forbidden", "unsupported", "error", "stale"] as const)("preserves %s without impersonating readable empty data", (state) => {
    const domain = state === "error" ? { state, items: [], error: { code: "desktop_unavailable", message: "Unavailable" } }
      : state === "stale" ? { state, items: [], truncated: false, totalCount: 0 } : { state, items: [] };
    const value = daozaiSnapshotSchema.parse({ ...snapshot, routines: domain });
    expect(value.routines.state).toBe(state);
    if (state !== "stale") expect(daozaiSnapshotSchema.safeParse({ ...snapshot, routines: { ...domain, items: snapshot.routines.items } }).success).toBe(false);
  });

  it("rejects hidden unreadable rows, false empty-ready states and contradictory truncation", () => {
    for (const name of ["work", "needsYou", "routines", "tasks", "music", "files", "usage", "notifications", "focus"] as const) {
      expect(daozaiSnapshotSchema.safeParse({ ...snapshot, [name]: { state: "forbidden", items: snapshot[name].items } }).success, name).toBe(false);
      expect(daozaiSnapshotSchema.safeParse({ ...snapshot, [name]: { state: "ready", items: [], truncated: false } }).success, name).toBe(false);
    }
    expect(daozaiSnapshotSchema.safeParse({ ...snapshot, routines: { state: "ready", items: snapshot.routines.items, truncated: false, totalCount: 200 } }).success).toBe(false);
    expect(daozaiSnapshotSchema.safeParse({ ...snapshot, routines: { state: "ready", items: Array.from({ length: 101 }, () => snapshot.routines.items[0]), truncated: false } }).success).toBe(false);
  });

  it("rejects transcripts, tool inputs, credentials, attachment URLs and filesystem handles at every boundary", () => {
    const work = snapshot.work.items[0]!;
    for (const extra of [{ transcript: [] }, { toolInput: {} }, { credential: "synthetic-sensitive-value" }, { attachmentUrl: "https://invalid.test/file" }]) {
      rejectsSchema({ ...snapshotMessage, snapshot: { ...snapshot, work: { ...snapshot.work, totalCount: 1, items: [{ ...work, ...extra }] } } });
    }
    for (const ref of ["https://invalid.test/file", "file:///test/report", "D:\\test\\report", "/tmp/report", "../report"]) {
      rejectsSchema({ ...actionFor("file-handoff"), refs: [ref] });
      rejectsSchema({ ...actionFor("quick-ask"), attachments: [ref] });
    }
  });

  it("rejects duplicate source states, duplicate target rows and mismatched source kinds", () => {
    expect(daozaiSnapshotSchema.safeParse({ ...snapshot, connection: { ...snapshot.connection, sources: [snapshot.connection.sources[0], snapshot.connection.sources[0]] } }).success).toBe(false);
    expect(daozaiSnapshotSchema.safeParse({ ...snapshot, work: { ...snapshot.work, totalCount: 2, items: [snapshot.work.items[0], snapshot.work.items[0]] } }).success).toBe(false);
    expect(daozaiSnapshotSchema.safeParse({ ...snapshot, work: { ...snapshot.work, totalCount: 1, items: [{ ...snapshot.work.items[0], source: "mission" }] } }).success).toBe(false);
  });

  it("requires envelope and connection to agree and reset to start at sequence zero", () => {
    rejectsSchema({ ...snapshotMessage, generation: 4 });
    rejectsSchema({ ...snapshotMessage, sequence: 22 });
    rejectsSchema({ ...snapshotMessage, workspaceId: "another-workspace" });
    rejectsSchema({ ...snapshotMessage, sequence: 0, snapshot: { ...snapshot, connection: { ...snapshot.connection, sequence: 0 } } });
    rejectsSchema({ protocol: 1, type: "workspace.reset", id: "reset", ...scope, reason: "switched", at });
  });

  it("permits only authoritative pending requests and keeps secret/sign-in/complex review in the original interface", () => {
    const pending = snapshot.needsYou.items[0]!;
    for (const request of [{ ...pending.request, authoritative: false }, { ...pending.request, state: "resolved" }, {}]) {
      expect(daozaiSnapshotSchema.safeParse({ ...snapshot, needsYou: { ...snapshot.needsYou, totalCount: 1, items: [{ ...pending, request }] } }).success).toBe(false);
    }
    for (const kind of ["secret", "sign-in", "complex-review"]) {
      const item = { ...pending, kind, actions: ["open"] };
      expect(daozaiSnapshotSchema.safeParse({ ...snapshot, needsYou: { ...snapshot.needsYou, totalCount: 1, items: [item] } }).success).toBe(true);
      expect(daozaiSnapshotSchema.safeParse({ ...snapshot, needsYou: { ...snapshot.needsYou, totalCount: 1, items: [{ ...item, actions: ["resolve"] }] } }).success).toBe(false);
    }
  });
});

describe("exact action identity and preconditions", () => {
  it("rejects string targets and mixed bot/group identifiers", () => {
    rejectsSchema({ ...actionFor("stop"), target: "thread-research" });
    rejectsSchema({ ...actionFor("stop"), target: { ...botTarget, groupId: "group-design" } });
    rejectsSchema({ ...actionFor("stop"), target: { kind: "group-thread", botId: "bot-designer", threadId: "thread-design" } });
    const group = actions.find((action) => action.target.kind === "group-thread")!;
    expect(actionPreconditionMatches({ ...group, target: { kind: "group-thread", groupId: "group-design", threadId: "thread-design" } }, snapshot))
      .toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    expect(daozaiTargetsEqual(botTarget, { threadId: "thread-research", botId: "bot-research", kind: "bot-thread" })).toBe(true);
  });

  it("requires execution identity for stop/cancel and explicit revisions for decisions and music", () => {
    for (const operation of ["stop", "cancel", "resolve", "music-control"] as const) rejectsSchema({ ...actionFor(operation), preconditions: {} });
    rejectsSchema({ ...actionFor("stop"), preconditions: { expectedExecution: { revision: 5 } } });
    rejectsSchema({ ...actionFor("resolve"), decision: "allow-always" });
    rejectsSchema({ ...actionFor("resolve"), decision: "answer" });
    rejectsSchema({ ...actionFor("resolve"), decision: "deny", answer: "unnecessary" });
    rejectsSchema({ ...actionFor("music-control"), control: { operation: "volume", value: 2 } });
    rejectsSchema({ ...actionFor("continue"), preconditions: {} });
  });

  it("rejects old execution identities, revisions, future sequences and wrong targets", () => {
    const stop = actionFor("stop");
    for (const expectedExecution of [{ turnId: "old-turn" }, { runId: "wrong-run" }, { executionToken: "old-token" }, { turnId: "turn-bot-7", revision: 999 }]) {
      expect(actionPreconditionMatches({ ...stop, preconditions: { expectedExecution } }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    }
    expect(actionPreconditionMatches({ ...stop, target: { ...botTarget, botId: "wrong-bot" } }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    expect(actionPreconditionMatches({ ...stop, sequence: 22 }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    expect(actionPreconditionMatches({ ...stop, workspaceId: "wrong-workspace" }, snapshot)).toMatchObject({ ok: false, error: { code: "stale_generation" } });
    expect(actionPreconditionMatches({ ...stop, sequence: 20 }, snapshot)).toEqual({ ok: true });
    expect(actionPreconditionMatches({ ...actionFor("continue"), preconditions: { expectedRevision: 99 } }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
  });

  it.each(["offline", "binding", "needs-auth", "stale"] as const)("refuses writes while the connection is %s", (state) => {
    const unavailable = changedSnapshot((value) => { value.connection.state = state; });
    expect(actionPreconditionMatches(actionFor("stop"), unavailable)).toMatchObject({ ok: false, error: { code: "desktop_unavailable" } });
    expect(actionPreconditionMatches(actionFor("open"), unavailable)).toEqual({ ok: true });
  });

  it("rejects unadvertised operations and stale source/domain capabilities", () => {
    for (const unavailable of [
      changedSnapshot((value) => { value.capabilities = value.capabilities.filter((capability) => capability !== "stop"); }),
      changedSnapshot((value) => { value.connection.sources.find((source) => source.source === "bot")!.state = "stale"; }),
      changedSnapshot((value) => { value.work = { ...value.work, state: "stale", truncated: false }; }),
      changedSnapshot((value) => { value.work.items[0]!.capabilities = ["open"]; }),
    ]) expect(actionPreconditionMatches(actionFor("stop"), unavailable)).toMatchObject({ ok: false, error: { code: "unsupported_capability" } });
  });

  it("exposes only open for Herdr without execution tokens and pins tokens when present", () => {
    const herdr = actions.find((action) => action.operation === "stop" && action.target.kind === "herdr")!;
    const unavailable = changedSnapshot((value) => {
      const work = value.work.items.find((item) => item.target.kind === "herdr")!;
      delete work.execution.executionToken;
      work.capabilities = ["open"];
    });
    expect(actionPreconditionMatches({ ...actionFor("open"), target: herdr.target }, unavailable)).toEqual({ ok: true });
    expect(actionPreconditionMatches({ ...herdr, preconditions: { expectedExecution: { turnId: "herdr-turn-9" } } }, unavailable))
      .toMatchObject({ ok: false, error: { code: "unsupported_capability" } });
    expect(actionPreconditionMatches({ ...herdr, preconditions: { expectedExecution: { turnId: "herdr-turn-9" } } }, snapshot))
      .toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
  });

  it("checks pending request identity, revision, expiry and answering budgets", () => {
    const resolve = actionFor("resolve");
    expect(actionPreconditionMatches({ ...resolve, approvalId: "another-approval" }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    expect(actionPreconditionMatches({ ...resolve, preconditions: { ...resolve.preconditions, expectedRevision: 11 } }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    expect(actionPreconditionMatches({ ...resolve, preconditions: { ...resolve.preconditions, requestId: "wrong-request" } }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    const expired = changedSnapshot((value) => { value.needsYou.items[0]!.expiresAt = "2026-12-11T03:04:05.000Z"; });
    expect(actionPreconditionMatches(resolve, expired)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    const absent = changedSnapshot((value) => { value.needsYou = { state: "empty", items: [] }; });
    expect(actionPreconditionMatches(resolve, absent)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    const shortAnswer = changedSnapshot((value) => { value.needsYou.items[1]!.answer!.maxCharacters = 2; });
    expect(actionPreconditionMatches(actionFor("submit-input"), shortAnswer)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
  });

  it("resolves an authoritative inbox request without a matching active work row", () => {
    const inbox = changedSnapshot((value) => {
      const decision = value.needsYou.items[0]!;
      decision.target = { kind: "inbox", rowId: "inbox-approval-row", botId: "bot-research", threadId: "thread-research" };
      decision.source = "inbox";
    });
    const action = daozaiActionRequestSchema.parse({
      ...actionFor("resolve"), target: inbox.needsYou.items[0]!.target,
      preconditions: { expectedRevision: 12, expectedExecution: { executionToken: inbox.needsYou.items[0]!.request.executionToken } },
    });
    expect(actionPreconditionMatches(action, inbox)).toEqual({ ok: true });
  });

  it("requires question semantics for answer decisions and validates their authoritative revision", () => {
    const question = changedSnapshot((value) => {
      const item = value.needsYou.items[0]!;
      item.kind = "question";
      item.answer = { format: "text", maxCharacters: 100 };
    });
    const answer = daozaiActionRequestSchema.parse({ ...actionFor("resolve"), decision: "answer", answer: "请继续" });
    expect(actionPreconditionMatches(answer, question)).toEqual({ ok: true });
    expect(actionPreconditionMatches(answer, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    expect(actionPreconditionMatches(actionFor("resolve"), question)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
  });

  it("checks supplied execution and revision preconditions even for navigation", () => {
    const open = daozaiActionRequestSchema.parse({ ...actionFor("open"), target: botTarget, preconditions: { expectedRevision: 4 } });
    expect(actionPreconditionMatches(open, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    const staleExecution = daozaiActionRequestSchema.parse({ ...open, preconditions: { expectedExecution: { turnId: "old-turn" } } });
    expect(actionPreconditionMatches(staleExecution, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
  });

  it("rejects absent/expired file handles and unsupported or out-of-track music controls", () => {
    expect(actionPreconditionMatches({ ...actionFor("file-handoff"), refs: ["missing-ref"] }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    expect(actionPreconditionMatches({ ...actionFor("quick-ask"), attachments: ["missing-ref"] }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    const expired = changedSnapshot((value) => { value.files.items[0]!.expiresAt = at; });
    expect(actionPreconditionMatches(actionFor("file-handoff"), expired)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    expect(actionPreconditionMatches({ ...actionFor("music-control"), source: "system" }, snapshot)).toMatchObject({ ok: false, error: { code: "unsupported_capability" } });
    expect(actionPreconditionMatches({ ...actionFor("music-control"), control: { operation: "seek", value: 181 } }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
  });

  it("rejects wrong focus/todo identities and permits initial focus/todo creation", () => {
    expect(actionPreconditionMatches({ ...actionFor("focus"), sessionId: "wrong-session" }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    const complete = actions.find((action) => action.operation === "todo" && action.command === "complete")!;
    expect(actionPreconditionMatches({ ...complete, operation: "todo", command: "complete", itemId: "wrong-item" }, snapshot)).toMatchObject({ ok: false, error: { code: "precondition_mismatch" } });
    const empty = changedSnapshot((value) => { value.focus = { state: "empty", items: [] }; value.tasks = { state: "empty", items: [] }; });
    const start = daozaiActionRequestSchema.parse({ ...actionFor("focus"), command: "start", sessionId: undefined, durationSeconds: 1500, preconditions: { expectedRevision: 0 } });
    const add = daozaiActionRequestSchema.parse({ ...actionFor("todo"), target: botTarget });
    expect(actionPreconditionMatches(start, empty)).toEqual({ ok: true });
    expect(actionPreconditionMatches(add, empty)).toEqual({ ok: true });
  });

  it("deduplicates only one intent and rejects cross-workspace/generation actionId reuse", () => {
    const action = actionFor("quick-ask");
    expect(checkDaozaiActionDuplicate({ ...action, id: "new-transport-id", sequence: 22, target: { threadId: "thread-research", botId: "bot-research", kind: "bot-thread" } }, [action]))
      .toEqual({ ok: true, replay: true });
    for (const changed of [{ ...action, workspaceId: "different" }, { ...action, generation: 4 }, { ...action, text: "different" }]) {
      expect(checkDaozaiActionDuplicate(changed, [action])).toMatchObject({ ok: false, error: { code: "duplicate_action" } });
    }
  });
});

describe("handshake, local services, results and events", () => {
  it("round-trips every non-business envelope with build identities and capabilities", () => {
    const build = { name: "daozai", version: "0.6.76", revision: "b3df39ee", target: "x86_64-pc-windows-msvc" };
    const messages = [
      { protocol: 1, type: "hello", id: "hello-1", build, capabilities: ["open", "workspace.snapshot"] },
      { protocol: 1, type: "ready", id: "ready-1", replyTo: "hello-1", build: { ...build, name: "eacbot", version: "0.2.0" }, capabilities: ["open"] },
      { protocol: 1, type: "workspace.reset", id: "reset", ...scope, sequence: 0, reason: "switched", at },
      { protocol: 1, type: "ping", id: "ping", at },
      { protocol: 1, type: "pong", id: "pong", replyTo: "ping", at },
      { protocol: 1, type: "shutdown", id: "shutdown", reason: "quit" },
    ];
    for (const value of messages) {
      const message = daozaiMessageSchema.parse(value);
      expect(parsed(encodeDaozaiMessage(message))).toEqual(message);
    }
    rejectsSchema({ ...messages[0], build: undefined });
    rejectsSchema({ ...messages[0], capabilities: ["shell.execute"] });
  });

  it("distinguishes accepted, queued, completed and negative results without retrying unknown", () => {
    const base = { protocol: 1, type: "action.result", id: "action-result", ...scope, actionId: "action-stop" };
    for (const status of ["accepted", "queued", "completed"]) {
      expect(parsed(JSON.stringify({ ...base, status }))).toMatchObject({ status });
    }
    for (const status of ["failed", "rejected"]) {
      expect(parsed(JSON.stringify({ ...base, status, error: { code: "precondition_mismatch", message: "Changed" }, retryable: false }))).toMatchObject({ status });
      rejectsSchema({ ...base, status });
    }
    const unknown = { ...base, status: "unknown", retryable: false, error: { code: "result_unknown", message: "Reconcile with the source." } };
    expect(parsed(JSON.stringify(unknown))).toMatchObject({ status: "unknown", retryable: false });
    rejectsSchema({ ...unknown, retryable: true });
    rejectsSchema({ ...unknown, retryable: undefined });
  });

  it("validates every local request and requires revisions for writes to existing objects", () => {
    const requests = [
      { ...localBase, operation: "todo.list" },
      { ...localBase, operation: "todo.add", title: "本地待办" },
      { ...localBase, operation: "todo.complete", itemId: "todo-42", expectedRevision: 2 },
      { ...localBase, operation: "calendar.list", from: at, to: "2026-12-12T03:04:05.000Z" },
      { ...localBase, operation: "focus.status" },
      { ...localBase, operation: "focus.start", title: "专注", durationSeconds: 1500, expectedRevision: 0 },
      { ...localBase, operation: "focus.pause", sessionId: "focus-session-1", expectedRevision: 2 },
      { ...localBase, operation: "focus.reset", sessionId: "focus-session-1", expectedRevision: 2 },
      { ...localBase, operation: "device.summary" },
      { ...localBase, operation: "shelf.list-shared" },
    ];
    expect(new Set(requests.map((request) => request.operation))).toEqual(new Set(DAOZAI_LOCAL_OPERATIONS));
    for (const request of requests) {
      const decoded = daozaiLocalRequestSchema.parse(request);
      expect(parsed(encodeDaozaiMessage(decoded))).toEqual(decoded);
      rejectsSchema({ ...request, requestId: undefined });
      if (["todo.complete", "focus.start", "focus.pause", "focus.reset"].includes(request.operation)) rejectsSchema({ ...request, expectedRevision: undefined });
    }
    rejectsSchema({ ...localBase, operation: "calendar.list", from: "2026-12-12T03:04:05.000Z", to: at });
  });

  it("returns stable item IDs and matching receipts for local writes", () => {
    const todo = { itemId: "todo-42", revision: 3, title: "完成的待办", completed: true, createdAt: at, updatedAt: at };
    const receipt = { receiptId: "receipt-42", itemId: "todo-42", revision: 3, at };
    for (const operation of ["todo.add", "todo.complete"]) {
      const value = { ...localResultBase, operation, outcome: { status: "completed", data: { item: todo, receipt } } };
      expect(parsed(JSON.stringify(value))).toMatchObject({ operation, outcome: { status: "completed", data: { receipt } } });
      rejectsSchema({ ...value, outcome: { status: "completed", data: { item: todo } } });
      rejectsSchema({ ...value, outcome: { status: "completed", data: { item: todo, receipt: { ...receipt, itemId: "another-todo" } } } });
      rejectsSchema({ ...value, outcome: { status: "completed", data: { item: todo, receipt: { ...receipt, revision: 2 } } } });
    }
    const focus = snapshot.focus.items[0]!;
    for (const operation of ["focus.start", "focus.pause", "focus.reset"]) {
      const value = { ...localResultBase, operation, outcome: { status: "completed", data: { item: focus, receipt: { ...receipt, itemId: focus.itemId, revision: focus.revision } } } };
      expect(parsed(JSON.stringify(value))).toMatchObject({ operation, outcome: { status: "completed" } });
    }
  });

  it("validates successful local read payloads rather than accepting generic JSON", () => {
    const item = { itemId: "todo-42", revision: 3, title: "本地待办", completed: false, createdAt: at, updatedAt: at };
    const reads = [
      { operation: "todo.list", item },
      { operation: "calendar.list", item: { uid: "calendar-uid-1", source: "calendar-local", title: "测试日程", startsAt: at, endsAt: "2026-12-11T04:04:05.000Z" } },
      { operation: "focus.status", item: snapshot.focus.items[0] },
      { operation: "device.summary", item: { observedAt: at, batteryPercent: 75, charging: false, memoryUsedBytes: 100, memoryTotalBytes: 200 } },
      { operation: "shelf.list-shared", item: snapshot.files.items[0] },
    ];
    for (const read of reads) {
      const value = { ...localResultBase, operation: read.operation, outcome: { status: "completed", data: { state: "ready", items: [read.item], truncated: false, totalCount: 1 } } };
      expect(parsed(JSON.stringify(value))).toMatchObject({ operation: read.operation, outcome: { status: "completed" } });
      rejectsSchema({ ...value, outcome: { status: "completed", data: { state: "ready", items: [{ arbitrary: true }], truncated: false } } });
    }
  });

  it("keeps local read permission states explicit and validates result payloads by operation", () => {
    for (const operation of ["todo.list", "calendar.list", "focus.status", "device.summary", "shelf.list-shared"]) {
      const value = { ...localResultBase, operation, outcome: { status: "completed", data: { state: "forbidden", items: [] } } };
      expect(parsed(JSON.stringify(value))).toMatchObject({ outcome: { data: { state: "forbidden" } } });
      expect(parsed(JSON.stringify({ ...value, outcome: { status: "unknown", error: { code: "result_unknown", message: "Check the local service." } } })))
        .toMatchObject({ outcome: { status: "unknown" } });
    }
    rejectsSchema({ ...localResultBase, operation: "shelf.list-shared", outcome: { status: "completed", data: { state: "ready", truncated: false, items: [{ path: "D:\\private" }] } } });
    rejectsSchema({ ...localResultBase, operation: "todo.list", outcome: { status: "unknown", error: { code: "desktop_unavailable", message: "Wrong code" } } });
  });

  it("allows only whitelisted completion events with stable event, session and item IDs", () => {
    const base = { protocol: 1, type: "native.event", id: "event-frame", ...scope };
    for (const kind of ["focus.completed", "todo.completed"]) {
      const event = { kind, eventId: `event-${kind}`, at, sessionId: "local-session", itemId: "local-item", target: botTarget };
      expect(parsed(JSON.stringify({ ...base, event }))).toMatchObject({ event });
      rejectsSchema({ ...base, event: { ...event, eventId: undefined } });
      rejectsSchema({ ...base, event: { ...event, itemId: undefined } });
    }
    rejectsSchema({ ...base, event: { kind: "shell.execute", eventId: "forged-event", at, sessionId: "local-session", itemId: "local-item" } });
  });
});
