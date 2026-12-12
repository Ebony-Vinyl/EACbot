import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createDaozaiProcess, resolveDaozaiExecutable } from "./daozai-process.mjs";
import { CAPABILITIES, decodeFrame, encodeFrame } from "./daozai-wire.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scratch = path.join(root, ".omb-scratch");
const fixtureChild = path.join(root, "electron", "fixtures", "daozai-fake-child.mjs");
const sample = JSON.parse(fs.readFileSync(path.join(root, "shared", "daozai-fixtures", "valid-snapshot.json"), "utf8"));
const delay = duration => new Promise(resolve => setTimeout(resolve, duration));
async function until(check, duration = 3500) {
  const end = Date.now() + duration;
  while (!check()) { if (Date.now() >= end) assert.fail("Fixture condition timed out."); await delay(10); }
}
function declaredExecutable(directory, patch = {}) {
  const executable = path.join(directory, "daozai.exe"), bytes = Buffer.from("synthetic daozai fixture binary");
  fs.writeFileSync(executable, bytes);
  const build = { protocol: 1, name: "eacbot-daozai", hosted: true,
    fixturePolicy: { network: false, credentials: false, systemScan: false, pluginNotice: false, mcp: false, updates: false, selfRestart: false },
    identity: { profilePrefix: "EACBot.Daozai." }, binary: { sha256: createHash("sha256").update(bytes).digest("hex") }, ...patch };
  fs.writeFileSync(path.join(directory, "daozai-build-info.json"), JSON.stringify(build));
  return executable;
}
function setup(context, mode = "normal", overrides = {}) {
  fs.mkdirSync(scratch, { recursive: true });
  const userData = fs.mkdtempSync(path.join(scratch, "daozai-node-")), launches = [], children = [];
  const executable = declaredExecutable(userData);
  const manager = createDaozaiProcess({ userData, resolveExecutable: () => executable,
    limits: { heartbeat: 35, offline: 500, processing: 30, unknown: 140, shutdown: 250, snapshot: 45, backoff: [], ...overrides },
    spawn: (executable, args, options) => {
      launches.push({ executable, args, options });
      const child = spawn(process.execPath, [fixtureChild, `--mode=${mode}`], options);
      children.push(child); return child;
    } });
  context.after(async () => {
    await manager.stop();
    const resolved = path.resolve(userData);
    assert.ok(resolved.startsWith(`${scratch}${path.sep}`));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return { manager, launches, children, userData };
}
const reset = manager => manager.reset({ workspaceId: sample.workspaceId, generation: sample.generation, reason: "rebind" });
const snapshot = sequence => ({ ...sample, sequence, snapshot: { ...sample.snapshot, connection: { ...sample.snapshot.connection, sequence } } });

test("wire refuses size, BOM, multiline, malformed UTF-8, versions and unsafe identifiers before dispatch", () => {
  assert.equal(decodeFrame(Buffer.alloc(262145, 120)).error.code, "frame_too_large");
  assert.equal(decodeFrame(`\uFEFF${JSON.stringify(sample)}`).ok, false);
  assert.equal(decodeFrame(`${JSON.stringify(sample)}\n`).ok, false);
  assert.equal(decodeFrame(Buffer.from([0xc3, 0x28])).ok, false);
  assert.equal(decodeFrame(JSON.stringify({ ...sample, protocol: 2 })).error.code, "unknown_protocol");
  assert.equal(encodeFrame({ ...sample, generation: NaN }).ok, false);
  assert.equal(encodeFrame({ ...sample, workspaceId: " " }).ok, false);
  assert.equal(encodeFrame(sample).ok, true);
});

test("resolver uses only fixed absolute packaged and developer executable candidates", () => {
  const visited = [];
  const resolved = resolveDaozaiExecutable({ root, exists: candidate => { visited.push(candidate); return visited.length === 2; } });
  assert.ok(path.isAbsolute(resolved));
  assert.ok(resolved.endsWith(path.join("x86_64-pc-windows-msvc", "release", "daozai.exe")));
  assert.equal(resolveDaozaiExecutable({ packaged: true, resourcesPath: scratch, exists: () => false }), null);
  assert.equal(resolveDaozaiExecutable({ root, exists: candidate => candidate === path.join(root, ".omb-scratch", "daozai-build", "target", "debug", "daozai.exe") }), path.join(root, ".omb-scratch", "daozai-build", "target", "debug", "daozai.exe"));
});

test("binary identity gate refuses absent, unsafe and hash-mismatched declarations before spawn or profile writes", context => {
  fs.mkdirSync(scratch, { recursive: true });
  const directory = fs.mkdtempSync(path.join(scratch, "daozai-identity-"));
  context.after(() => { assert.ok(path.resolve(directory).startsWith(`${scratch}${path.sep}`)); fs.rmSync(directory, { recursive: true, force: true }); });
  const fixtures = [null, { binary: { sha256: "0".repeat(64) } }, { hosted: false }, { protocol: 2 }, { name: "daozai" }, { identity: { profilePrefix: " " } },
    ...["network", "credentials", "systemScan", "pluginNotice", "mcp", "updates", "selfRestart"].flatMap(key => [
      { fixturePolicy: { network: false, credentials: false, systemScan: false, pluginNotice: false, mcp: false, updates: false, selfRestart: false, [key]: true } },
      { fixturePolicy: { network: false, credentials: false, systemScan: false, pluginNotice: false, mcp: false, updates: false, selfRestart: false, [key]: undefined } },
    ])];
  let launches = 0;
  for (const patch of fixtures) {
    const executable = declaredExecutable(directory, patch ?? {});
    if (patch === null) fs.unlinkSync(path.join(directory, "daozai-build-info.json"));
    const manager = createDaozaiProcess({ userData: directory, resolveExecutable: () => executable, spawn: () => { launches += 1; throw new Error("must not launch"); } });
    const state = manager.start();
    assert.equal(state.state, "unsupported"); assert.equal(state.ready, false);
    assert.equal(JSON.stringify(state).includes(directory), false); assert.equal(JSON.stringify(state).includes("sha256"), false);
    assert.equal(fs.existsSync(path.join(directory, "daozai-data")), false);
  }
  assert.equal(launches, 0);
  const missing = createDaozaiProcess({ userData: directory, resolveExecutable: () => path.join(directory, "absent.exe"), spawn: () => { launches += 1; } });
  assert.equal(missing.start().state, "missing"); assert.equal(launches, 0);
});

function memoryChild({ activeHello = false, ignoreShutdown = false, ignoreKill = false } = {}) {
  const held = new EventEmitter(), sent = [], kills = [];
  let hostHello = null, acknowledged = false;
  held.stdout = new PassThrough(); held.stderr = new PassThrough();
  const output = message => held.stdout.write(`${JSON.stringify(message)}\n`);
  held.stdin = new Writable({ write(chunk, _encoding, callback) {
    const message = JSON.parse(chunk.toString()); sent.push(message); callback();
    if (message.type === "hello") hostHello = message;
    if (message.type === "ready" && message.replyTo === "active-native-hello") acknowledged = true;
    if (hostHello && (!activeHello || acknowledged) && message.type !== "shutdown") {
      const replyTo = hostHello.id; hostHello = null;
      queueMicrotask(() => output({ protocol: 1, type: "ready", id: "native-ready", replyTo, build: { name: "daozai", version: "0.2.0", revision: "fixture" }, capabilities: CAPABILITIES }));
    }
    if (message.type === "shutdown" && !ignoreShutdown) queueMicrotask(() => held.emit("exit", 0));
  } });
  held.kill = signal => { kills.push(signal ?? "SIGTERM"); if (!ignoreKill) queueMicrotask(() => held.emit("exit", 0)); return true; };
  if (activeHello) queueMicrotask(() => output({ protocol: 1, type: "hello", id: "active-native-hello", build: { name: "daozai", version: "0.2.0", revision: "fixture" }, capabilities: CAPABILITIES }));
  return { held, sent, kills };
}

test("active-hello native child receives ready before queued snapshots and cannot deadlock the handshake", async context => {
  fs.mkdirSync(scratch, { recursive: true });
  const userData = fs.mkdtempSync(path.join(scratch, "daozai-active-hello-"));
  const executable = declaredExecutable(userData);
  let transport;
  const manager = createDaozaiProcess({ userData, resolveExecutable: () => executable, limits: { shutdown: 30, backoff: [] },
    spawn: () => { transport = memoryChild({ activeHello: true }); return transport.held; } });
  context.after(async () => { await manager.stop(); assert.ok(path.resolve(userData).startsWith(`${scratch}${path.sep}`)); fs.rmSync(userData, { recursive: true, force: true }); });
  reset(manager); manager.start();
  assert.equal(manager.status().ready, false);
  await until(() => manager.status().ready);
  assert.equal(transport.sent.filter(message => message.type === "ready").length, 1);
  assert.equal(transport.sent.find(message => message.type === "ready").replyTo, "active-native-hello");
  assert.ok(transport.sent.findIndex(message => message.type === "ready") < transport.sent.findIndex(message => message.type === "workspace.reset"));
});

test("shutdown retains exact-child ownership after bounded kill escalation until its exit is observed", async context => {
  fs.mkdirSync(scratch, { recursive: true });
  const userData = fs.mkdtempSync(path.join(scratch, "daozai-stop-owner-"));
  const executable = declaredExecutable(userData);
  let transport, launches = 0;
  const manager = createDaozaiProcess({ userData, resolveExecutable: () => executable, limits: { shutdown: 15, backoff: [] },
    spawn: () => { launches += 1; transport = memoryChild({ ignoreShutdown: true, ignoreKill: true }); return transport.held; } });
  context.after(() => { transport?.held.emit("exit", 0); assert.ok(path.resolve(userData).startsWith(`${scratch}${path.sep}`)); fs.rmSync(userData, { recursive: true, force: true }); });
  manager.start(); await until(() => manager.status().ready);
  const stopping = manager.stop();
  assert.equal(manager.status().state, "stopping");
  await until(() => manager.status().state === "failed-to-stop");
  assert.equal((await stopping).state, "failed-to-stop");
  assert.deepEqual(transport.kills, ["SIGTERM", "SIGKILL"]);
  manager.start(); assert.equal(launches, 1);
  assert.equal(await manager.stop(), await stopping);
  transport.held.emit("error", new Error("synthetic error without exit"));
  assert.equal(manager.status().state, "failed-to-stop");
  transport.held.emit("exit", 0);
  assert.equal(manager.status().state, "stopped");
});

test("fake child handshake, heartbeat, isolated stable profile and redacted bounded stderr", async context => {
  const { manager, launches, children, userData } = setup(context);
  const messages = [];
  manager.onMessage(message => messages.push(message));
  reset(manager); manager.start(); manager.start();
  await until(() => manager.status().ready);
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].args, ["--eacbot-hosted"]);
  assert.equal(launches[0].options.shell, false);
  assert.equal(launches[0].options.windowsHide, true);
  const environment = launches[0].options.env;
  assert.ok(environment.EACBOT_DAOZAI_PROFILE_ID.startsWith("EACBot.Daozai."));
  assert.deepEqual(Object.keys(environment).sort(), ["APPDATA", "DAOZAI_DATA_DIR", "EACBOT_DAOZAI_PROFILE_ID", "LOCALAPPDATA", "TEMP", "TMP", "USERPROFILE", ...(process.platform === "win32" && process.env.SystemRoot ? ["SystemRoot", "WINDIR"] : [])].sort());
  for (const key of ["APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "USERPROFILE", "DAOZAI_DATA_DIR"]) assert.ok(environment[key].startsWith(path.join(userData, "daozai-data")));
  assert.equal(manager.publish(snapshot(1)).ok, true);
  await until(() => messages.some(message => message.event.eventId === "snapshot-1"));
  await delay(120);
  assert.equal(manager.status().state, "ready");
  assert.ok(manager.status().stderrBytes > 0 && manager.status().stderrBytes <= 65536);
  assert.equal(JSON.stringify(manager.status()).includes("DAOZAI_SENSITIVE_SENTINEL"), false);
  const firstStop = manager.stop(), secondStop = manager.stop();
  assert.equal(firstStop, secondStop);
  await firstStop;
  assert.equal(children[0].exitCode, 0);
  manager.start(); await until(() => manager.status().ready);
  assert.equal(launches[1].options.env.EACBOT_DAOZAI_PROFILE_ID, environment.EACBOT_DAOZAI_PROFILE_ID);
});

test("snapshot bursts coalesce latest while preserving action results", async context => {
  const { manager } = setup(context, "action");
  const messages = [], actions = [];
  manager.onMessage(message => messages.push(message));
  manager.onAction(request => { actions.push(request); return true; });
  reset(manager); manager.start(); await until(() => manager.status().ready);
  manager.publish(snapshot(1)); await until(() => actions.length === 1);
  for (let sequence = 2; sequence <= 25; sequence += 1) assert.equal(manager.publish(snapshot(sequence)).ok, true);
  assert.equal(manager.actionResult({ protocol: 1, type: "action.result", id: "fixture-result", workspaceId: sample.workspaceId,
    generation: sample.generation, sequence: 25, actionId: actions[0].actionId, status: "completed" }).ok, true);
  await until(() => messages.some(message => message.event.eventId === "result-completed"));
  await until(() => messages.some(message => message.event.eventId === "snapshot-25"));
  assert.ok(messages.filter(message => message.event.eventId.startsWith("snapshot-")).length < 25);
});

test("unacknowledged action becomes processing then unknown without being sent twice", async context => {
  const { manager } = setup(context, "action");
  const states = [], actions = [];
  manager.onStatus(state => states.push(state)); manager.onAction(request => { actions.push(request); return true; });
  reset(manager); manager.start(); await until(() => manager.status().ready);
  manager.publish(snapshot(1));
  await until(() => states.some(state => state.request?.status === "unknown"));
  assert.ok(states.some(state => state.request?.status === "processing"));
  assert.equal(actions.length, 1);
});

test("local writes are deduplicated and old asynchronous results cannot survive reset", async context => {
  const { manager } = setup(context);
  reset(manager); manager.start(); await until(() => manager.status().ready);
  manager.publish(snapshot(1));
  const request = { protocol: 1, type: "local.request", id: "local-frame", workspaceId: sample.workspaceId,
    generation: sample.generation, sequence: 1, requestId: "local-write", operation: "todo.add", title: "Fixture todo" };
  const first = await manager.requestLocal(request);
  const duplicate = await manager.requestLocal({ ...request, id: "new-frame" });
  assert.equal(first.outcome.status, "completed");
  assert.deepEqual(duplicate, first);
  assert.equal((await manager.requestLocal({ ...request, title: "Different" })).error.code, "duplicate_action");
  manager.reset({ workspaceId: "next-fixture", generation: sample.generation + 1, reason: "switched" });
  assert.equal(manager.publish(snapshot(2)).ok, false);
});

test("local timeout returns unknown without automatically replaying the write", async context => {
  const { manager } = setup(context, "no-local");
  reset(manager); manager.start(); await until(() => manager.status().ready);
  const request = { protocol: 1, type: "local.request", id: "local-timeout-frame", workspaceId: sample.workspaceId,
    generation: sample.generation, sequence: 0, requestId: "local-timeout", operation: "todo.add", title: "Fixture" };
  const result = await manager.requestLocal(request);
  assert.equal(result.outcome.status, "unknown");
  assert.equal(result.outcome.error.code, "result_unknown");
  assert.deepEqual(await manager.requestLocal(request), result);
});

for (const [mode, limits] of [["no-ready", { handshake: 160 }], ["no-pong", { offline: 160 }]]) {
  test(`${mode} marks the bridge offline and closes only its held child`, async context => {
    const { manager, children } = setup(context, mode, limits);
    manager.start();
    await until(() => manager.status().state === "offline");
    await until(() => children[0].exitCode !== null || children[0].signalCode !== null);
    assert.equal(manager.status().ready, false);
  });
}

test("incompatible protocol disables restart", async context => {
  const { manager, launches } = setup(context, "incompatible", { backoff: [10, 15, 20] });
  manager.start(); await until(() => manager.status().state === "incompatible"); await delay(100);
  assert.equal(launches.length, 1);
});

test("crashes use three bounded backoff retries and stop cancels pending restarts", async context => {
  const { manager, launches } = setup(context, "crash", { backoff: [15, 25, 35] });
  manager.start(); await until(() => launches.length === 4 && manager.status().state === "offline", 7000);
  assert.equal(manager.status().restartAttempts, 3);
  await manager.stop(); await delay(100); assert.equal(launches.length, 4);
});

test("graceful shutdown escalates after its deadline and repeated quit is idempotent", async context => {
  const { manager, children } = setup(context, "stubborn", { shutdown: 55 });
  manager.start(); await until(() => manager.status().ready);
  await Promise.all([manager.stop(), manager.stop()]);
  await until(() => children[0].signalCode !== null || children[0].exitCode !== null);
  assert.equal(manager.status().state, "stopped");
});

test("backpressure counts actual UTF-8 bytes, caps frames and preserves the queued latest snapshot", async context => {
  fs.mkdirSync(scratch, { recursive: true });
  const userData = fs.mkdtempSync(path.join(scratch, "daozai-node-pressure-"));
  let held, paused = false;
  const callbacks = [], sent = [];
  const manager = createDaozaiProcess({ userData, resolveExecutable: () => declaredExecutable(userData),
    limits: { frames: 4, bytes: 3500, snapshot: 0, heartbeat: 9999, shutdown: 20 },
    spawn: () => {
      held = new EventEmitter(); held.stdout = new PassThrough(); held.stderr = new PassThrough();
      held.stdin = new Writable({ highWaterMark: 1, write(chunk, _encoding, callback) {
        const message = JSON.parse(chunk.toString()); sent.push(message);
        if (message.type === "hello") queueMicrotask(() => held.stdout.write(`${JSON.stringify({ protocol: 1, type: "ready", id: "ready", replyTo: message.id, build: { name: "daozai", version: "0.2.0", revision: "fixture" }, capabilities: CAPABILITIES })}\n`));
        if (paused) callbacks.push(callback); else callback();
      } });
      held.kill = () => { held.emit("exit", 0); return true; };
      return held;
    } });
  context.after(async () => {
    await manager.stop();
    assert.ok(path.resolve(userData).startsWith(`${scratch}${path.sep}`)); fs.rmSync(userData, { recursive: true, force: true });
  });
  manager.start(); await until(() => manager.status().ready);
  manager.reset({ workspaceId: "pressure", generation: 1 }); await delay(5); paused = true;
  assert.deepEqual(manager.publish({ protocol: 1, type: "workspace.snapshot", id: "invalid-snapshot", workspaceId: "pressure", generation: 1,
    sequence: 1, snapshot: { title: "😀".repeat(50) } }), { ok: false, error: { code: "invalid_schema", message: "Desktop bridge request refused." } });
  const emptyDomains = Object.fromEntries(Object.entries(sample.snapshot).map(([name, domain]) => [name,
    domain && Array.isArray(domain.items) ? { state: "empty", items: [] } : domain]));
  const small = sequence => ({ ...sample, id: `snapshot-${sequence}`, workspaceId: "pressure", generation: 1, sequence,
    snapshot: { ...emptyDomains, connection: { ...sample.snapshot.connection, workspaceId: "pressure", generation: 1, sequence,
      label: "😀".repeat(50), sources: [] } } });
  assert.equal(manager.publish(small(1)).ok, true);
  for (let sequence = 2; sequence <= 15; sequence += 1) assert.equal(manager.publish(small(sequence)).ok, true);
  assert.ok(manager.status().pendingFrames <= 2);
  assert.ok(manager.status().pendingBytes <= 3500);
  const pending = [];
  for (let request = 0; request < 8; request += 1) pending.push(manager.requestLocal({ protocol: 1, type: "local.request", id: `local-${request}`, workspaceId: "pressure", generation: 1, sequence: 15, requestId: `request-${request}`, operation: "todo.add", title: "😀".repeat(150) }));
  assert.ok(manager.status().pendingFrames <= 4); assert.ok(manager.status().pendingBytes <= 3500);
  paused = false; while (callbacks.length) callbacks.shift()();
  await delay(20);
  assert.ok(sent.some(message => message.type === "workspace.snapshot" && message.sequence === 15));
  await manager.stop(); await Promise.all(pending);
});
