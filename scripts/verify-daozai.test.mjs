import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { it as test, onTestFinished } from "vitest";
import {
  assertState, createEvidenceManifest, createFixtureEnvironment, decodeNdjsonFrame,
  exitCodeForStatus, maximumFrameBytes, parseVerificationOptions, requireAbsolutePath,
  splitNdjsonFrames, waitFor, workspaceRoot,
} from "./verify-daozai.mjs";
import {
  createProtocolSession, parseNativeOptions, stopOwnedChild, validateNativeBuildInfo,
} from "./verify-daozai-native.mjs";
import { parsePackageOptions, validatePackageManifest } from "./verify-daozai-package.mjs";
import { fakeModes, parseFakeOptions } from "./testing/fake-daozai-child.mjs";

const timestamp = "2026-12-11T00:00:00.000Z";
const fakePath = path.join(workspaceRoot, "scripts", "testing", "fake-daozai-child.mjs");
const fakeRuntime = path.join(workspaceRoot, ".omb-scratch", "daozai-unit-test-no-files");
const hello = { protocol: 1, type: "hello", id: "unit-hello", build: { name: "eacbot", version: "0.0.0", revision: "synthetic-fixture" }, capabilities: ["open", "workspace.snapshot"] };
const build = { name: "eacbot-daozai", version: "0.0.0", revision: "synthetic-fixture", target: "x86_64-pc-windows-msvc" };

function launchFake(context, mode, extra = []) {
  void context;
  const environment = createFixtureEnvironment({}, fakeRuntime, "eacbot-daozai-verify-unit-test");
  const child = spawn(process.execPath, [fakePath, "--mode", mode, ...extra], {
    cwd: workspaceRoot, env: environment, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const session = createProtocolSession(child);
  let diagnostics = "";
  child.stderr.on("data", (chunk) => { diagnostics = `${diagnostics}${chunk}`.slice(-65_536); });
  onTestFinished(async () => { await stopOwnedChild(child); session.dispose(); });
  return { child, session, diagnostics: () => diagnostics };
}

test("frame splitting retains fragmented Unicode bytes and multiple NDJSON frames", () => {
  const encoded = Buffer.from(`${JSON.stringify({ text: "岛 🌏" })}\n${JSON.stringify({ done: true })}\n`);
  const emoji = encoded.indexOf(Buffer.from("🌏"));
  const first = splitNdjsonFrames(Buffer.alloc(0), encoded.subarray(0, emoji + 2));
  assert.equal(first.frames.length, 0);
  const second = splitNdjsonFrames(first.remainder, encoded.subarray(emoji + 2));
  assert.deepEqual(second.frames.map(decodeNdjsonFrame), [{ text: "岛 🌏" }, { done: true }]);
  assert.equal(second.remainder.length, 0);
});

test("frame limits use UTF-8 bytes and reject an oversized fragment before decoding", () => {
  const exact = splitNdjsonFrames(Buffer.alloc(0), Buffer.concat([Buffer.alloc(maximumFrameBytes, 120), Buffer.from("\n")]));
  assert.equal(exact.frames[0].length, maximumFrameBytes);
  assert.throws(() => splitNdjsonFrames(Buffer.alloc(0), Buffer.alloc(maximumFrameBytes + 1, 120)), /frame_too_large/);
  assert.throws(() => splitNdjsonFrames(Buffer.from("岛"), Buffer.from("仔"), { maxBytes: 5 }), /frame_too_large/);
  assert.throws(() => splitNdjsonFrames(Buffer.alloc(0), Buffer.from("{}"), { eof: true }), /incomplete_frame/);
  assert.throws(() => splitNdjsonFrames(Buffer.alloc(0), Buffer.from("{}\n".repeat(129))), /frame_queue_exceeded/);
  assert.equal(splitNdjsonFrames(Buffer.alloc(0), Buffer.from("{}\r\n")).frames[0].toString(), "{}");
});

test("decoding rejects BOM, invalid UTF-8, malformed JSON and non-object frames without payload echo", () => {
  assert.throws(() => decodeNdjsonFrame(Buffer.from([239, 187, 191, 123, 125])), /^Error: invalid_utf8_bom$/);
  assert.throws(() => decodeNdjsonFrame(Buffer.from([255])), /^Error: invalid_utf8$/);
  assert.throws(() => decodeNdjsonFrame(Buffer.from("{private-input")), /^Error: invalid_json$/);
  for (const text of ["null", "[]", "7", '"value"', ""]) assert.throws(() => decodeNdjsonFrame(Buffer.from(text)), /invalid_json/);
});

test("wait helper returns an observed state and rejects timeout, cancellation and unbounded budgets", async () => {
  let observations = 0;
  assert.equal(await waitFor(() => ++observations === 2 && "ready", { timeoutMs: 100, intervalMs: 1 }), "ready");
  await assert.rejects(waitFor(() => false, { timeoutMs: 15, intervalMs: 1 }), /Timed out/);
  const cancellation = new AbortController();
  cancellation.abort();
  await assert.rejects(waitFor(() => true, { signal: cancellation.signal }), /abort/i);
  await assert.rejects(waitFor(() => false, { timeoutMs: 60_001 }), /budgets/);
});

test("state assertions require exact values for supplied fields", () => {
  assertState({ status: "ready", generation: 2 }, { status: "ready" });
  assert.throws(() => assertState({ generation: 1 }, { generation: 2 }), /generation/);
  assert.throws(() => assertState(null, { state: "ready" }), /state/);
});

test("command parsers reject discovery URLs, shell arguments, missing and relative paths, duplicates and conflicting modes", () => {
  assert.equal(parseVerificationOptions([]).mode, "dry-run");
  assert.equal(parseNativeOptions(["--fixture"]).mode, "dry-run");
  assert.equal(parsePackageOptions(["--resources", workspaceRoot]).resources, workspaceRoot);
  assert.equal(parseVerificationOptions(["--binary", process.execPath]).binary, process.execPath);
  for (const args of [["--url", "http://127.0.0.1:19975"], ["--binary", "relative.exe"], ["--binary"],
    ["--run", "--dry-run"], ["--run", "--run"], ["--binary", "--run"], ["--binary=anything"], [";"]]) {
    assert.throws(() => parseVerificationOptions(args));
  }
  assert.throws(() => parseNativeOptions(["--run"]), /--fixture/);
  assert.throws(() => parseNativeOptions(["--run", "--fixture", "--url", "http://127.0.0.1:1"]));
  assert.throws(() => parsePackageOptions([]), /absolute path/);
  assert.throws(() => parsePackageOptions(["--resources", "relative"]), /absolute path/);
  assert.throws(() => requireAbsolutePath(`${workspaceRoot}\0suffix`, "Fixture"), /absolute path/);
});

test("fixture environment seals home, profile, data and dangerous parent variables", () => {
  const environment = createFixtureEnvironment({ SYSTEMROOT: "synthetic-system-root", OPENAI_API_KEY: "synthetic-not-inherited",
    NODE_OPTIONS: "--import=untrusted", EAC_DATA_DIR: "untrusted", FAKE_CLAUDE_MODE: "untrusted" }, fakeRuntime, "eacbot-daozai-verify-unit-test");
  assert.equal(environment.HOME, path.join(fakeRuntime, "home"));
  assert.equal(environment.DAOZAI_DATA_DIR, path.join(fakeRuntime, "native-data"));
  for (const key of ["OPENAI_API_KEY", "NODE_OPTIONS", "EAC_DATA_DIR", "FAKE_CLAUDE_MODE"]) assert.equal(environment[key], undefined);
  assert.equal(environment.EACBOT_DAOZAI_PROFILE_ID, "eacbot-daozai-verify-unit-test");
  assert.deepEqual(Object.values(JSON.parse(environment.EACBOT_DAOZAI_FIXTURE_POLICY)), Array(7).fill(false));
  assert.throws(() => createFixtureEnvironment({}, fakeRuntime, "live-profile"), /identity/);
});

test("manifest structure preserves commands, explicit fixture identity, results and cleanup without claiming dry-run success", () => {
  const fields = { startedAt: timestamp, mode: "dry-run", status: "阻断",
    commands: [{ executable: process.execPath, args: [fakePath, "--mode", "normal"], state: "planned" }],
    fixture: { url: "http://127.0.0.1:49152", pid: 123, dataDir: fakeRuntime, logPath: path.join(fakeRuntime, "server.log") },
    results: [{ scenarioId: "V03", status: "阻断" }], missing: ["unsupported native entry"],
    cleanup: { ownedChildren: [], runtimeRemoved: true, instructions: "No live data touched." } };
  const manifest = createEvidenceManifest(fields);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.protocol, 1);
  assert.equal(manifest.exitCode, 2);
  assert.equal(manifest.fixture.url, fields.fixture.url);
  fields.commands[0].args.push("mutated");
  assert.equal(manifest.commands[0].args.includes("mutated"), false);
  assert.throws(() => createEvidenceManifest({ ...fields, status: "通过" }), /cannot pass/);
  assert.throws(() => createEvidenceManifest({ ...fields, fixture: { ...fields.fixture, url: "http://localhost:49152" } }), /loopback/);
});

test("exit statuses distinguish completed scope, failed assertion and missing evidence", () => {
  assert.equal(exitCodeForStatus("通过"), 0);
  assert.equal(exitCodeForStatus("失败"), 1);
  for (const status of ["阻断", "未执行", "跳过"]) assert.equal(exitCodeForStatus(status), 2);
  assert.throws(() => exitCodeForStatus("accepted"), /Unknown/);
  assert.throws(() => createEvidenceManifest({ startedAt: timestamp, mode: "run", status: "通过", results: [] }), /cannot pass/);
  assert.throws(() => createEvidenceManifest({ startedAt: timestamp, mode: "run", status: "通过", results: [{ status: "未执行" }] }), /cannot pass/);
});

test("native policy requires every collection/network authority disabled and unique profile identities", () => {
  const native = { ...build, protocol: 1, features: [], hosted: true,
    fixturePolicy: { network: false, credentials: false, systemScan: false, pluginNotice: false, mcp: false, updates: false, selfRestart: false },
    identity: { profilePrefix: "EACBot.Daozai.", singleInstance: "Local\\EACBot.Daozai.<profile>.Instance", trayClass: "EACBot.Daozai.<profile>.Tray" } };
  assert.deepEqual(validateNativeBuildInfo(native), []);
  assert.ok(validateNativeBuildInfo({ ...native, fixturePolicy: { ...native.fixturePolicy, network: true } }).length);
  assert.ok(validateNativeBuildInfo({ ...native, identity: { ...native.identity, singleInstance: "Daozai" } }).length);
  assert.ok(validateNativeBuildInfo({ ...native, hosted: false }).length);
});

test("package declarations require protocol, build identity, hashes, resource and license files with contained unique paths", () => {
  const manifest = { protocol: 1, build, features: [], binary: { path: "native/daozai.exe", sha256: "a".repeat(64) },
    resources: [{ path: "native/daozai-build-info.json", sha256: "b".repeat(64) }],
    licenses: [{ path: "licenses/daozai.txt", sha256: "c".repeat(64) }] };
  assert.deepEqual(validatePackageManifest(manifest), []);
  assert.ok(validatePackageManifest({ ...manifest, licenses: [] }).length);
  assert.ok(validatePackageManifest({ ...manifest, protocol: 2 }).length);
  for (const unsafe of ["../outside", "/absolute", "C:/outside", "native\\outside", "native/../outside"]) {
    assert.ok(validatePackageManifest({ ...manifest, binary: { path: unsafe, sha256: "a".repeat(64) } }).length);
  }
  assert.ok(validatePackageManifest({ ...manifest, resources: [manifest.binary] }).length);
  assert.ok(validatePackageManifest({ ...manifest, binary: { ...manifest.binary, sha256: "bad" } }).length);
});

test("fake modes and options are explicit and bounded", () => {
  assert.equal(fakeModes.length, 8);
  assert.equal(parseFakeOptions([]).mode, "normal");
  assert.equal(parseFakeOptions(["--mode", "crash-once", "--attempt", "2"]).attempt, 2);
  for (const args of [["--mode", "unknown"], ["--attempt", "0"], ["--delay-ms", "10001"], ["--url", "http://example.invalid"]]) {
    assert.throws(() => parseFakeOptions(args));
  }
});

test("normal fake completes hello, snapshot, synthetic action refusal, ping and clean shutdown", async (context) => {
  const { child, session } = launchFake(context, "normal", ["--request-open"]);
  session.send(hello);
  const ready = await session.receive("ready", { replyTo: hello.id });
  assert.equal(ready.build.name, "daozai");
  assert.deepEqual(ready.capabilities, ["open", "workspace.snapshot"]);
  const scope = { workspaceId: "synthetic-workspace", generation: 1, sequence: 0 };
  session.send({ protocol: 1, type: "workspace.reset", id: "unit-reset", ...scope, reason: "rebind", at: timestamp });
  const target = { kind: "bot-thread", botId: "synthetic-bot", threadId: "synthetic-thread" };
  session.send({ protocol: 1, type: "workspace.snapshot", id: "unit-snapshot", ...scope, sequence: 1,
    snapshot: { work: { items: [{ target }] } } });
  const request = await session.receive("action.request");
  assert.deepEqual(request.target, target);
  session.send({ protocol: 1, type: "action.result", id: "unit-result", ...scope, sequence: 1,
    actionId: request.actionId, status: "accepted" });
  session.send({ ...request, id: "unit-refusal", actionId: "synthetic-unimplemented" });
  const refusal = await session.receive("action.result");
  assert.equal(refusal.status, "rejected");
  assert.equal(refusal.error.code, "unsupported_capability");
  session.send({ protocol: 1, type: "ping", id: "unit-ping", at: timestamp });
  await session.receive("pong", { replyTo: "unit-ping" });
  session.send({ protocol: 1, type: "shutdown", id: "unit-shutdown", reason: "quit" });
  await waitFor(() => child.exitCode === 0, { timeoutMs: 2_000, label: "fake shutdown" });
});

for (const mode of ["silent", "hang-handshake"]) {
  test(`${mode} fake never provides a ready receipt and remains owned for cleanup`, async (context) => {
    const { session, child } = launchFake(context, mode);
    session.send(hello);
    await assert.rejects(session.receive("ready", { replyTo: hello.id, timeoutMs: 250 }), /Timed out/);
    session.send({ protocol: 1, type: "shutdown", id: "unit-shutdown", reason: "quit" });
    await waitFor(() => child.exitCode === 0, { timeoutMs: 2_000 });
  });
}

test("crash-once uses an explicit launch attempt rather than a persistent marker", async (context) => {
  const first = launchFake(context, "crash-once");
  first.session.send(hello);
  await waitFor(() => first.child.exitCode === 71, { timeoutMs: 2_000 });
  await assert.rejects(first.session.receive("ready", { timeoutMs: 250 }), /exited/);
  const second = launchFake(context, "crash-once", ["--attempt", "2"]);
  second.session.send(hello);
  await second.session.receive("ready", { replyTo: hello.id });
});

for (const [mode, expected] of [["oversized-frame", "frame_too_large"], ["invalid-json", "invalid_json"]]) {
  test(`${mode} fake is rejected by the transport helper`, async (context) => {
    const { session } = launchFake(context, mode);
    session.send(hello);
    await assert.rejects(session.receive("ready", { timeoutMs: 2_000 }), new RegExp(expected));
  });
}

test("slow fake produces a delayed ready receipt", async (context) => {
  const { session } = launchFake(context, "slow", ["--delay-ms", "80"]);
  const started = Date.now();
  session.send(hello);
  await session.receive("ready", { replyTo: hello.id });
  assert.ok(Date.now() - started >= 60);
});

test("exit-after-ready fake exposes readiness followed by an observed exit", async (context) => {
  const { session, child } = launchFake(context, "exit-after-ready");
  session.send(hello);
  await session.receive("ready", { replyTo: hello.id });
  await waitFor(() => child.exitCode === 0, { timeoutMs: 2_000 });
});
