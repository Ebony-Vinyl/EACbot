import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeFrame, encodeFrame, FRAME_BYTES, validateDaozaiMessage, validateDaozaiSnapshot } from "./daozai-wire.mjs";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const fixtures = new URL("../shared/daozai-fixtures/", import.meta.url);
const fixture = name => JSON.parse(fs.readFileSync(new URL(name, fixtures), "utf8"));
const sample = fixture("valid-snapshot.json");
const actions = fixture("valid-actions.json");
const scope = { workspaceId: sample.workspaceId, generation: sample.generation, sequence: sample.sequence };
const actionResult = { protocol: 1, type: "action.result", id: "result-frame", ...scope, actionId: "result-action", status: "completed" };
const localResult = { protocol: 1, type: "local.result", id: "local-frame", ...scope, requestId: "local-request", operation: "todo.add" };
const error = code => ({ code, message: "Fixture refusal." });
const refused = (value, code = "invalid_schema") => {
  const expected = { ok: false, error: { code, message: "Desktop bridge request refused." } };
  assert.deepEqual(decodeFrame(JSON.stringify(value)), expected);
  assert.deepEqual(encodeFrame(value), expected);
};

test("generated schema accepts the complete shared snapshot and every action fixture", () => {
  assert.deepEqual(validateDaozaiSnapshot(sample.snapshot), { ok: true, value: sample.snapshot });
  for (const message of [sample, ...actions]) {
    assert.deepEqual(validateDaozaiMessage(message), { ok: true, value: message });
    assert.deepEqual(decodeFrame(JSON.stringify(message)), { ok: true, value: message });
    const encoded = encodeFrame(message);
    assert.equal(encoded.ok, true);
    assert.equal(encoded.bytes.at(-1), 10);
    assert.equal(encoded.bytes.subarray(0, -1).includes(10), false);
  }
});

test("unknown protocol fixture is rejected with its explicit transport code", () => {
  refused(fixture("invalid-unknown-version.json"), "unknown_protocol");
  refused({ protocol: 1, type: "shell.execute", id: "unsafe-type" }, "unknown_type");
});

test("state-conflict fixtures retain their structurally valid messages for stateful authority checks", () => {
  for (const name of ["invalid-stale-generation.json", "invalid-revision-conflict.json"]) {
    const message = fixture(name);
    assert.equal(decodeFrame(JSON.stringify(message)).ok, true, name);
  }
  const duplicates = fixture("invalid-duplicate-action.json");
  assert.equal(duplicates.length, 2);
  for (const message of duplicates) assert.equal(decodeFrame(JSON.stringify(message)).ok, true);
  refused(duplicates);
});

test("oversized fixture and UTF-8 byte overflow are rejected before JSON.parse", context => {
  const oversized = fs.readFileSync(new URL("oversized-frame.txt", fixtures));
  assert.ok(oversized.length > FRAME_BYTES);
  context.mock.method(JSON, "parse", () => assert.fail("Oversized input reached JSON.parse."));
  for (const input of [oversized, oversized.toString("utf8"), "😀".repeat(FRAME_BYTES / 4 + 1)]) {
    assert.equal(decodeFrame(input).error.code, "frame_too_large");
  }
});

test("frame decoding preserves BOM, single-line, UTF-8 and JSON defenses", () => {
  for (const input of [
    `\uFEFF${JSON.stringify(sample)}`, `${JSON.stringify(sample)}\n`, `${JSON.stringify(sample)}\r`,
    Buffer.from([0xc3, 0x28]), "{", undefined,
  ]) assert.equal(decodeFrame(input).error.code, "invalid_json");
});

test("snapshot bodies require the complete shared contract and reject unknown properties", () => {
  for (const snapshot of [{ title: "WIRE_PAYLOAD_SENTINEL" }, {}, null, [], { ...sample.snapshot, extra: "WIRE_PAYLOAD_SENTINEL" }]) {
    refused({ ...sample, snapshot });
    assert.equal(validateDaozaiSnapshot(snapshot).ok, false);
  }
  const nested = structuredClone(sample);
  nested.snapshot.work.items[0].extra = "WIRE_PAYLOAD_SENTINEL";
  refused(nested);
  refused({ ...sample, extra: "WIRE_PAYLOAD_SENTINEL" });
});

test("snapshot connection identifiers and sequence must match the envelope", () => {
  for (const changed of [{ workspaceId: "another-workspace" }, { generation: sample.generation + 1 }, { sequence: sample.sequence + 1 }]) {
    refused({ ...sample, snapshot: { ...sample.snapshot, connection: { ...sample.snapshot.connection, ...changed } } });
  }
});

test("snapshot projections reject duplicate targets and item identities", () => {
  for (const name of ["work", "routines", "tasks", "needsYou", "files", "notifications"]) {
    const changed = structuredClone(sample);
    const original = changed.snapshot[name].items[0];
    assert.ok(original, name);
    const duplicate = structuredClone(original);
    if (duplicate.target) duplicate.target = Object.fromEntries(Object.entries(duplicate.target).reverse());
    changed.snapshot[name] = { state: "ready", items: [original, duplicate], truncated: false, totalCount: 2 };
    assert.equal(validateDaozaiSnapshot(changed.snapshot).ok, false, name);
    refused(changed);
  }
});

test("title and preview budgets count Unicode scalars and reject lone surrogates", () => {
  const boundary = structuredClone(sample);
  boundary.snapshot.work.items[0].title = "😀".repeat(160);
  boundary.snapshot.work.items[0].summary = "😀".repeat(600);
  assert.equal(encodeFrame(boundary).ok, true);
  for (const [field, value] of [
    ["title", "😀".repeat(161)], ["summary", "😀".repeat(601)],
    ["title", ""], ["title", "\ud83d"], ["summary", "\udc00"],
  ]) {
    const changed = structuredClone(sample);
    changed.snapshot.work.items[0][field] = value;
    refused(changed);
  }
  const emptySummary = structuredClone(sample);
  emptySummary.snapshot.work.items[0].summary = "";
  assert.equal(encodeFrame(emptySummary).ok, true);
  refused({ ...sample, snapshot: { ...sample.snapshot, connection: { ...sample.snapshot.connection, label: "😀".repeat(161) } } });
});

test("action requests reject missing targets, missing preconditions and unknown fields", () => {
  const action = actions.find(candidate => candidate.operation === "stop");
  assert.ok(action);
  for (const missing of ["target", "preconditions"]) {
    const changed = structuredClone(action);
    delete changed[missing];
    refused(changed);
  }
  refused({ ...action, preconditions: {} });
  refused({ ...action, target: { ...action.target, secret: "WIRE_PAYLOAD_SENTINEL" } });
  refused({ ...action, preconditions: { ...action.preconditions, secret: "WIRE_PAYLOAD_SENTINEL" } });
});

test("execution-sensitive actions require a nonempty exact execution or a permitted revision precondition", () => {
  for (const operation of ["stop", "cancel", "continue"]) {
    const action = actions.find(candidate => candidate.operation === operation);
    assert.ok(action, operation);
    for (const expectedExecution of [{}, { revision: 0 }]) refused({ ...action, preconditions: { expectedExecution } });
    refused({ ...action, preconditions: {} });
    assert.equal(encodeFrame({ ...action, preconditions: { expectedExecution: { turnId: "fixture-turn" } } }).ok, true);
  }
  const continuation = actions.find(candidate => candidate.operation === "continue");
  assert.equal(encodeFrame({ ...continuation, preconditions: { expectedRevision: 0 } }).ok, true);
});

test("action results reject illegal statuses, fields and error payloads", () => {
  for (const changed of [
    { status: "processing" }, { status: "forged-completed" }, { status: "completed", receipt: {} },
    { status: "failed" }, { status: "rejected" }, { status: "failed", error: error("forged-code") },
    { status: "completed", data: "WIRE_PAYLOAD_SENTINEL" },
  ]) refused({ ...actionResult, ...changed });
  for (const status of ["failed", "rejected"]) {
    assert.equal(encodeFrame({ ...actionResult, status, error: error("desktop_unavailable") }).ok, true);
  }
});

test("unknown action results require a result_unknown error and explicit non-retryability", () => {
  const unknown = { ...actionResult, status: "unknown", retryable: false, error: error("result_unknown") };
  assert.equal(encodeFrame(unknown).ok, true);
  for (const retryable of [true, undefined, "false"]) refused({ ...unknown, retryable });
  refused({ ...unknown, error: error("desktop_unavailable") });
  refused({ ...unknown, error: undefined });
});

test("local completed results require operation-specific data and a complete write receipt", () => {
  for (const outcome of [
    { status: "completed" }, { status: "completed", data: {} },
    { status: "completed", data: { title: "WIRE_PAYLOAD_SENTINEL" } },
    { status: "completed", data: { item: {}, receipt: {} } },
    { status: "completed", data: {}, extra: "WIRE_PAYLOAD_SENTINEL" },
  ]) refused({ ...localResult, outcome });
  const instant = sample.snapshot.connection.observedAt;
  const completed = { ...localResult, outcome: { status: "completed", data: {
    item: { itemId: "todo-fixture", revision: 1, title: "Fixture todo", completed: false, createdAt: instant, updatedAt: instant },
    receipt: { receiptId: "receipt-fixture", itemId: "todo-fixture", revision: 1, at: instant },
  } } };
  assert.equal(encodeFrame(completed).ok, true);
  const missingReceipt = structuredClone(completed);
  delete missingReceipt.outcome.data.receipt;
  refused(missingReceipt);
});

test("local unknown results reject forged errors and retry fields", () => {
  const unknown = { ...localResult, outcome: { status: "unknown", error: error("result_unknown") } };
  assert.equal(encodeFrame(unknown).ok, true);
  refused({ ...unknown, outcome: { status: "unknown", error: error("desktop_unavailable") } });
  refused({ ...unknown, outcome: { ...unknown.outcome, retryable: true } });
});

test("schema enforces number, date-time, enum and collection bounds", () => {
  refused({ ...sample, generation: -1 });
  refused({ ...sample, sequence: Number.MAX_SAFE_INTEGER + 1 });
  const invalidDate = structuredClone(sample);
  invalidDate.snapshot.connection.observedAt = "not-a-date";
  refused(invalidDate);
  const invalidState = structuredClone(sample);
  invalidState.snapshot.connection.state = "forged-ready";
  refused(invalidState);
  const excessive = structuredClone(sample);
  excessive.snapshot.work.items = Array.from({ length: 101 }, () => sample.snapshot.work.items[0]);
  refused(excessive);
});

function isolatedModule(context) {
  const scratch = path.join(root, ".omb-scratch");
  fs.mkdirSync(scratch, { recursive: true });
  const directory = fs.mkdtempSync(path.join(scratch, "daozai-wire-schema-"));
  const electron = path.join(directory, "electron");
  fs.mkdirSync(electron);
  const copied = path.join(electron, "daozai-wire.mjs");
  fs.copyFileSync(new URL("./daozai-wire.mjs", import.meta.url), copied);
  fs.copyFileSync(new URL("./daozai-validators.mjs", import.meta.url), path.join(electron, "daozai-validators.mjs"));
  context.after(() => {
    const resolved = path.resolve(directory);
    assert.ok(resolved.startsWith(`${scratch}${path.sep}`));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const cwd = path.join(directory, "other", "cwd");
  fs.mkdirSync(cwd, { recursive: true });
  const source = `import { validateDaozaiMessage } from ${JSON.stringify(pathToFileURL(copied).href)}; process.exit(validateDaozaiMessage(${JSON.stringify(actionResult)}).ok ? 0 : 2);`;
  return {
    directory,
    start: () => spawnSync(process.execPath, ["--input-type=module"], { cwd, input: source, encoding: "utf8", windowsHide: true, timeout: 15000 }),
  };
}

test("schema lookup works from an unrelated working directory", context => {
  const fixture = isolatedModule(context);
  const shared = path.join(fixture.directory, "shared");
  fs.mkdirSync(shared);
  fs.copyFileSync(new URL("../shared/daozai.schema.json", import.meta.url), path.join(shared, "daozai.schema.json"));
  const result = fixture.start();
  assert.equal(result.status, 0, result.stderr);
});

for (const [name, content, reason] of [
  ["missing", null, /ENOENT.*daozai\.schema\.json/],
  ["malformed", "{", /SyntaxError/],
  ["uncompilable", '{"type":"invalid-type"}', /schema is invalid/],
]) {
  test(`${name} schema fails closed during isolated module initialization`, context => {
    const fixture = isolatedModule(context);
    if (content !== null) {
      const shared = path.join(fixture.directory, "shared");
      fs.mkdirSync(shared);
      fs.writeFileSync(path.join(shared, "daozai.schema.json"), content);
    }
    const result = fixture.start();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, reason);
  });
}
