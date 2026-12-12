import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const protocolVersion = 1;
export const maximumFrameBytes = 262_144;
export const evidenceStatuses = Object.freeze(["未执行", "通过", "失败", "阻断", "跳过"]);
export const verificationLimitations = Object.freeze([
  "No live accounts, user data, real collection, network providers, or independent Daozai installation are verified.",
  "No multi-monitor, DPI, IME, screen-reader, real SMTC, audio, hardware, installation, or rollback acceptance is provided.",
  "Synthetic transport receipts do not prove authoritative business completion.",
]);

export function splitNdjsonFrames(pending, chunk, { maxBytes = maximumFrameBytes, maxFrames = 128, eof = false } = {}) {
  if (!Buffer.isBuffer(pending) || !Buffer.isBuffer(chunk)) throw new TypeError("NDJSON input must be buffers.");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError("Invalid frame byte budget.");
  if (!Number.isSafeInteger(maxFrames) || maxFrames < 1 || maxFrames > 128) throw new TypeError("Invalid frame count budget.");
  if (pending.length > maxBytes || pending.includes(10)) throw new Error("Invalid pending NDJSON fragment.");
  const frames = [];
  let fragment = pending;
  let start = 0;
  for (let offset = 0; offset < chunk.length; offset += 1) {
    if (chunk[offset] !== 10) continue;
    const segment = chunk.subarray(start, offset);
    if (fragment.length + segment.length > maxBytes) throw new Error("frame_too_large");
    if (frames.length >= maxFrames) throw new Error("frame_queue_exceeded");
    const frame = Buffer.concat([fragment, segment]);
    frames.push(frame.at(-1) === 13 ? frame.subarray(0, -1) : frame);
    fragment = Buffer.alloc(0);
    start = offset + 1;
  }
  const tail = chunk.subarray(start);
  if (fragment.length + tail.length > maxBytes) throw new Error("frame_too_large");
  const remainder = Buffer.concat([fragment, tail]);
  if (eof && remainder.length) throw new Error("incomplete_frame");
  return { frames, remainder };
}

export function decodeNdjsonFrame(frame) {
  if (!Buffer.isBuffer(frame)) throw new TypeError("A frame must be a buffer.");
  if (frame.length > maximumFrameBytes) throw new Error("frame_too_large");
  if (frame.subarray(0, 3).equals(Buffer.from([239, 187, 191]))) throw new Error("invalid_utf8_bom");
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(frame); }
  catch { throw new Error("invalid_utf8"); }
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new Error("invalid_json"); }
}

export async function waitFor(check, { timeoutMs = 5_000, intervalMs = 20, signal, label = "condition" } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000
    || !Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > timeoutMs) {
    throw new TypeError("Wait budgets must be positive integers no greater than 60 seconds.");
  }
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    const result = await check();
    if (result) return result;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, Math.min(intervalMs, deadline - Date.now())));
  }
}

export function assertState(actual, expected, label = "state") {
  assert.ok(expected && typeof expected === "object" && !Array.isArray(expected), "Expected state must be an object.");
  for (const [key, value] of Object.entries(expected)) {
    assert.deepEqual(actual?.[key], value, `${label}.${key}`);
  }
  return actual;
}

export function parseStrictArguments(argumentsList, { flags = [], values = [] } = {}) {
  const parsed = {};
  const acceptedFlags = new Set(flags);
  const acceptedValues = new Set(values);
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (typeof argument !== "string" || (!acceptedFlags.has(argument) && !acceptedValues.has(argument))) {
      throw new Error(`Unsupported argument: ${String(argument)}`);
    }
    if (Object.hasOwn(parsed, argument)) throw new Error(`Duplicate argument: ${argument}`);
    if (acceptedFlags.has(argument)) parsed[argument] = true;
    else {
      const value = argumentsList[++index];
      if (typeof value !== "string" || !value || value.startsWith("--") || value.includes("\0")) {
        throw new Error(`Missing or invalid value for ${argument}.`);
      }
      parsed[argument] = value;
    }
  }
  return parsed;
}

export function requireAbsolutePath(value, label) {
  if (typeof value !== "string" || value.includes("\0") || !path.isAbsolute(value)) {
    throw new Error(`${label} must be an absolute path.`);
  }
  return path.resolve(value);
}

export function parseVerificationOptions(argumentsList) {
  const parsed = parseStrictArguments(argumentsList, {
    flags: ["--dry-run", "--run", "--help"], values: ["--binary", "--manifest"],
  });
  if (parsed["--run"] && parsed["--dry-run"]) throw new Error("Choose either --dry-run or --run.");
  return {
    mode: parsed["--run"] ? "run" : "dry-run", help: Boolean(parsed["--help"]),
    binary: parsed["--binary"] ? requireAbsolutePath(parsed["--binary"], "Binary") : undefined,
    manifest: parsed["--manifest"] ? requireAbsolutePath(parsed["--manifest"], "Manifest") : undefined,
  };
}

export function exitCodeForStatus(status) {
  if (!evidenceStatuses.includes(status)) throw new Error("Unknown evidence status.");
  return status === "通过" ? 0 : status === "失败" ? 1 : 2;
}

export function createEvidenceManifest({
  startedAt, mode, status, scenarioId = "V03", level = "L1", commands = [], fixture = null,
  results = [], missing = [], cleanup = {}, limitations = verificationLimitations,
}) {
  if (typeof startedAt !== "string" || !Number.isFinite(Date.parse(startedAt))) throw new Error("An evidence timestamp is required.");
  if (!["dry-run", "run", "package"].includes(mode)) throw new Error("Invalid evidence mode.");
  const exitCode = exitCodeForStatus(status);
  if (status === "通过" && (mode === "dry-run" || missing.length || results.length === 0
    || results.some((result) => result.status !== "通过"))) throw new Error("Incomplete evidence cannot pass.");
  for (const command of commands) {
    requireAbsolutePath(command.executable, "Command executable");
    if (!Array.isArray(command.args) || !command.args.every((argument) => typeof argument === "string")) {
      throw new Error("Command arguments must be a string array.");
    }
  }
  if (fixture) {
    const url = new URL(fixture.url);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password) {
      throw new Error("The fixture must have an explicit loopback URL.");
    }
    if (!Number.isSafeInteger(fixture.pid) || fixture.pid < 1) throw new Error("The fixture must have an owned PID.");
    requireAbsolutePath(fixture.dataDir, "Fixture data directory");
    requireAbsolutePath(fixture.logPath, "Fixture log path");
  }
  return structuredClone({
    schemaVersion: 1, protocol: protocolVersion, scenarioId, level, startedAt, mode, status, exitCode,
    commands, fixture, results, missing, cleanup, limitations,
  });
}

export function createFixtureEnvironment(sourceEnvironment, runtimeDirectory, profileId) {
  const runtime = requireAbsolutePath(runtimeDirectory, "Runtime directory");
  if (!/^eacbot-daozai-verify-[a-zA-Z0-9-]+$/.test(profileId)) throw new Error("A unique verification profile identity is required.");
  const environment = {};
  const platformKeys = new Set(["SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "LANG", "LC_ALL", "TZ"]);
  for (const [key, value] of Object.entries(sourceEnvironment)) {
    if (platformKeys.has(key.toUpperCase()) && typeof value === "string") environment[key.toUpperCase()] = value;
  }
  const home = path.join(runtime, "home");
  Object.assign(environment, {
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"), XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_CACHE_HOME: path.join(home, ".cache"), XDG_DATA_HOME: path.join(home, ".local", "share"),
    TEMP: path.join(runtime, "tmp"), TMP: path.join(runtime, "tmp"), TMPDIR: path.join(runtime, "tmp"),
    PATH: path.dirname(process.execPath), DAOZAI_DATA_DIR: path.join(runtime, "native-data"),
    EACBOT_DAOZAI_PROFILE_ID: profileId, EACBOT_DAOZAI_FIXTURE: "1",
    EACBOT_DAOZAI_FIXTURE_POLICY: JSON.stringify({ network: false, credentials: false, systemScan: false,
      pluginNotice: false, mcp: false, updates: false, selfRestart: false }),
    HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", ALL_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost",
  });
  if (process.platform === "win32") {
    const driveRoot = path.parse(home).root;
    environment.HOMEDRIVE = driveRoot.replace(/[\\/]$/, "");
    environment.HOMEPATH = home.slice(driveRoot.length - 1);
  }
  return environment;
}

export function ensureOwnedDirectory(directory, root = workspaceRoot) {
  const absoluteRoot = realpathSync(requireAbsolutePath(root, "Directory root"));
  const absoluteDirectory = requireAbsolutePath(directory, "Owned directory");
  const relative = path.relative(absoluteRoot, absoluteDirectory);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
    throw new Error("Owned directory must stay inside its root.");
  }
  let current = absoluteRoot;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (!existsSync(current)) mkdirSync(current);
    const info = lstatSync(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Owned directory cannot contain links.");
  }
  return realpathSync(absoluteDirectory);
}

export function createEvidenceDirectory(kind = "host") {
  if (!["host", "native", "package"].includes(kind)) throw new Error("Unknown verification kind.");
  const parent = ensureOwnedDirectory(path.join(workspaceRoot, ".omb-scratch", "daozai-verify"));
  return mkdtempSync(path.join(parent, `${new Date().toISOString().replace(/[:.]/g, "-")}-${kind}-`));
}

export function removeOwnedRuntime(runtimeDirectory, evidenceDirectory) {
  const runtime = requireAbsolutePath(runtimeDirectory, "Runtime directory");
  const evidence = realpathSync(requireAbsolutePath(evidenceDirectory, "Evidence directory"));
  if (runtime !== path.join(evidence, "runtime")) throw new Error("Refusing cleanup outside the exact owned runtime.");
  if (!existsSync(runtime)) return;
  const verified = ensureOwnedDirectory(runtime, evidence);
  if (verified !== runtime) throw new Error("Refusing cleanup through a linked runtime.");
  rmSync(runtime, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

export function writeEvidence(evidenceDirectory, manifest) {
  writeFileSync(path.join(evidenceDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(evidenceDirectory, "commands.json"), `${JSON.stringify(manifest.commands, null, 2)}\n`);
  writeFileSync(path.join(evidenceDirectory, "result.json"), `${JSON.stringify({
    status: manifest.status, exitCode: manifest.exitCode, results: manifest.results, missing: manifest.missing,
  }, null, 2)}\n`);
  writeFileSync(path.join(evidenceDirectory, "cleanup.md"), `${manifest.cleanup.instructions ?? "No process or runtime was created."}\n`);
}

export function readBoundedJson(filename) {
  if (!statSync(filename).isFile() || statSync(filename).size > 1_048_576) throw new Error("JSON evidence must be a file no greater than 1 MiB.");
  try { return JSON.parse(readFileSync(filename, "utf8")); }
  catch { throw new Error("Invalid JSON evidence; input was not echoed."); }
}

export async function hashFile(filename) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyDaozai(options) {
  const startedAt = new Date().toISOString();
  const evidenceDirectory = createEvidenceDirectory();
  const runtime = path.join(evidenceDirectory, "runtime");
  const commands = [{ executable: process.execPath, args: [
    ...(options.mode === "run" ? ["--experimental-strip-types"] : []),
    fileURLToPath(import.meta.url), `--${options.mode}`,
    ...(options.binary ? ["--binary", options.binary] : []), ...(options.manifest ? ["--manifest", options.manifest] : []),
  ], state: "executed" }];
  const missing = [];
  const results = [];
  let fixture;
  let preview;
  let fixtureInfo = null;
  let status = "阻断";
  let cleanupError;
  const cleanup = { ownedChildren: [], runtimeDirectory: runtime, runtimeRemoved: false,
    instructions: "No process or runtime was created. Evidence is retained in this exact directory." };
  if (options.mode === "dry-run") {
    const missing = ["未实现/缺证据: dry-run does not launch the fixture, renderer, or native binary."];
    const results = [{ scenarioId: "V01", status: "未执行", check: "dry-run starts no process" }];
    const manifest = createEvidenceManifest({ startedAt, mode: options.mode, status: "未执行", level: "L1",
      commands, fixture: null, results, missing, cleanup });
    writeEvidence(evidenceDirectory, manifest);
    return { ...manifest, evidenceDirectory };
  }
  const cancellation = new AbortController();
  const cancel = () => cancellation.abort();
  try {
    const entry = path.join(workspaceRoot, "scripts", "testing", "daozai-verification-entry.mjs");
    const renderer = path.join(workspaceRoot, "scripts", "testing", "daozai-preview.tsx");
    for (const filename of [entry, renderer, path.join(workspaceRoot, "scripts", "control-omb.ts"),
      path.join(workspaceRoot, "scripts", "testing", "preview-fixture.ts"), path.join(workspaceRoot, "node_modules", "vite", "package.json")]) {
      if (!existsSync(filename)) missing.push(`未实现/缺证据: ${filename}`);
    }
    const { inspectNativePrerequisites } = await import("./verify-daozai-native.mjs");
    const native = await inspectNativePrerequisites(options);
    missing.push(...native.missing);
    results.push({ scenarioId: "V01", status: missing.length ? "阻断" : "未执行", check: "Static prerequisites", native });
    if (options.mode === "dry-run" || missing.length) {
      if (!missing.length) status = "未执行";
    } else {
      if (!process.execArgv.includes("--experimental-strip-types")) {
        missing.push("未实现/缺证据: --run requires node --experimental-strip-types.");
      } else {
        process.once("SIGINT", cancel);
        process.once("SIGTERM", cancel);
        const environment = createFixtureEnvironment(process.env, runtime, `eacbot-daozai-verify-${randomUUID()}`);
        const launcherTemporary = path.join(evidenceDirectory, "launcher-tmp");
        Object.assign(environment, { TEMP: launcherTemporary, TMP: launcherTemporary, TMPDIR: launcherTemporary });
        for (const directory of [runtime, environment.HOME, environment.APPDATA, environment.LOCALAPPDATA,
          environment.TEMP, environment.DAOZAI_DATA_DIR]) ensureOwnedDirectory(directory, evidenceDirectory);
        for (const key of Object.keys(process.env)) delete process.env[key];
        Object.assign(process.env, environment);
        const { launchVerificationServer } = await import("./control-omb.ts");
        const { mountPreview } = await import("./testing/preview-fixture.ts");
        const { runDaozaiVerification } = await import(pathToFileURL(entry).href);
        if (typeof runDaozaiVerification !== "function") throw new Error("未实现/缺证据: entry must export runDaozaiVerification.");
        fixture = await launchVerificationServer(environment, cancellation.signal);
        fixtureInfo = { ...fixture.info };
        cleanup.ownedChildren.push(fixture.info.pid);
        commands.push({ executable: process.execPath, args: ["--experimental-strip-types", path.join(workspaceRoot, "server", "index.ts")],
          state: "executed", fixtureUrl: fixture.info.url, owner: "launchVerificationServer" });
        writeFileSync(path.join(evidenceDirectory, "fixture.json"), `${JSON.stringify(fixtureInfo, null, 2)}\n`);
        preview = await mountPreview(fixture, { entry: "/scripts/testing/daozai-preview.tsx", route: "/__daozai.html",
          title: "Isolated Daozai verification", logLevel: "silent" });
        const verification = await runDaozaiVerification({
          fixture, fixtureUrl: fixture.info.url, previewUrl: preview.previewUrl, native,
          fakeChildPath: path.join(workspaceRoot, "scripts", "testing", "fake-daozai-child.mjs"),
          evidenceDirectory, environment, signal: cancellation.signal,
        });
        if (!Array.isArray(verification?.results) || !verification.results.length) throw new Error("The fixture entry produced no scenario evidence.");
        results.push(...verification.results);
        status = verification.results.every((result) => result.status === "通过") ? "通过" : "失败";
        results[0].status = "通过";
      }
    }
  } catch (error) {
    status = "失败";
    results.push({ scenarioId: "V04", status: "失败", error: error.message });
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    const cleanupFailures = [];
    try { await preview?.close(); }
    catch (error) { cleanupFailures.push(error.message); }
    try { await fixture?.close(); }
    catch (error) { cleanupFailures.push(error.message); }
    try {
      if (fixture && fixture.child.exitCode === null && fixture.child.signalCode === null) {
        cleanupFailures.push("Owned fixture process exit was not observed.");
      } else {
        removeOwnedRuntime(runtime, evidenceDirectory);
        cleanup.runtimeRemoved = true;
        cleanup.instructions = fixture
          ? `Owned fixture PID ${fixture.info.pid} was closed through its handle. Its data directory and the exact runtime were removed; log ${fixture.info.logPath} and this evidence directory are retained.`
          : "No fixture was started. The exact owned runtime, if created, was removed; evidence is retained.";
      }
    } catch (error) { cleanupFailures.push(error.message); }
    if (cleanupFailures.length) {
      cleanupError = cleanupFailures.join("; ");
      status = "失败";
      cleanup.instructions = `Cleanup incomplete: ${cleanupError}. Inspect only owned PID handles and ${runtime}; never kill by process name or remove a shared temporary root.`;
    }
  }
  if (cleanupError) results.push({ scenarioId: "V04", status: "失败", error: cleanupError });
  const manifest = createEvidenceManifest({ startedAt, mode: options.mode, status, level: options.mode === "run" ? "L2" : "L1",
    commands, fixture: fixtureInfo, results, missing, cleanup });
  writeEvidence(evidenceDirectory, manifest);
  return { ...manifest, evidenceDirectory };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseVerificationOptions(process.argv.slice(2));
    if (options.help) console.log("node [--experimental-strip-types] scripts/verify-daozai.mjs [--dry-run | --run] [--binary ABSOLUTE_PATH] [--manifest ABSOLUTE_PATH]");
    else {
      const result = await verifyDaozai(options);
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.exitCode;
    }
  } catch (error) {
    console.error(JSON.stringify({ status: "失败", exitCode: 1, error: error.message }));
    process.exitCode = 1;
  }
}
