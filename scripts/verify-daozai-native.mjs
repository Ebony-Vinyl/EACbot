import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  assertState, createEvidenceDirectory, createEvidenceManifest, createFixtureEnvironment, decodeNdjsonFrame,
  ensureOwnedDirectory, hashFile, maximumFrameBytes, parseStrictArguments, readBoundedJson,
  removeOwnedRuntime, requireAbsolutePath, splitNdjsonFrames, waitFor, workspaceRoot, writeEvidence,
} from "./verify-daozai.mjs";
import { inspectPackageResources, validateBuildIdentity } from "./verify-daozai-package.mjs";

export const fixturePolicyKeys = Object.freeze([
  "network", "credentials", "systemScan", "pluginNotice", "mcp", "updates", "selfRestart",
]);

export function parseNativeOptions(argumentsList) {
  const parsed = parseStrictArguments(argumentsList, {
    flags: ["--dry-run", "--run", "--fixture", "--help"], values: ["--binary", "--manifest"],
  });
  if (parsed["--dry-run"] && parsed["--run"]) throw new Error("Choose either --dry-run or --run.");
  if (parsed["--run"] && !parsed["--fixture"]) throw new Error("Native --run requires --fixture.");
  return {
    mode: parsed["--run"] ? "run" : "dry-run", fixture: Boolean(parsed["--fixture"]), help: Boolean(parsed["--help"]),
    binary: parsed["--binary"] ? requireAbsolutePath(parsed["--binary"], "Binary") : undefined,
    manifest: parsed["--manifest"] ? requireAbsolutePath(parsed["--manifest"], "Manifest") : undefined,
  };
}

export function validateNativeBuildInfo(buildInfo) {
  const missing = [];
  if (!validateBuildIdentity(buildInfo) || buildInfo?.protocol !== 1 || buildInfo?.hosted !== true
    || !Array.isArray(buildInfo?.features) || !buildInfo.features.every((feature) => typeof feature === "string")) {
    missing.push("unsupported: hosted protocol-1 build identity is not implemented or lacks evidence.");
  }
  if (!buildInfo?.fixturePolicy || fixturePolicyKeys.some((key) => buildInfo.fixturePolicy[key] !== false)) {
    missing.push("unsupported: every fixturePolicy field must be explicitly false.");
  }
  if (!buildInfo?.identity || typeof buildInfo.identity.profilePrefix !== "string"
    || !/^EACBot\.Daozai\.(?:[A-Za-z0-9_-]+)?$/.test(buildInfo.identity.profilePrefix)
    || !/^Local\\EACBot\.Daozai\.<profile>\.Instance$/.test(buildInfo.identity.singleInstance)
    || !/^EACBot\.Daozai\.<profile>\.Tray$/.test(buildInfo.identity.trayClass)) {
    missing.push("unsupported: identities must use the EACBot.Daozai profile pattern.");
  }
  return missing;
}

export function defaultNativeBinary() {
  const executable = process.platform === "win32" ? "daozai.exe" : "daozai";
  const candidates = [
    path.join(workspaceRoot, ".omb-scratch", "daozai-build", "target", "debug", executable),
    path.join(workspaceRoot, ".omb-scratch", "daozai-build", "target", "x86_64-pc-windows-msvc", "debug", executable),
    path.join(workspaceRoot, ".omb-scratch", "daozai-build", "target", "release", executable),
    path.join(workspaceRoot, "native", "daozai", "target", "debug", executable),
    path.join(workspaceRoot, "native", "daozai", "target", "release", executable),
    path.join(workspaceRoot, "native", "daozai", "target", "x86_64-pc-windows-msvc", "release", executable),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

export async function inspectNativePrerequisites(options = {}) {
  const binary = requireAbsolutePath(options.binary ?? defaultNativeBinary(), "Binary");
  const buildInfoPath = path.join(path.dirname(binary), "daozai-build-info.json");
  const manifestPath = options.manifest ?? path.join(path.dirname(binary), "daozai-manifest.json");
  const inspection = { binary, sha256: null, buildInfoPath, buildInfo: null, manifestPath,
    buildInfoJson: "unsupported", missing: [] };
  if (!existsSync(binary)) inspection.missing.push(`未实现/缺证据: native binary ${binary}`);
  else if (!lstatSync(binary).isFile() || lstatSync(binary).isSymbolicLink()) inspection.missing.push("未实现/缺证据: native binary must be a regular file, not a link.");
  else inspection.sha256 = await hashFile(binary);
  if (!existsSync(buildInfoPath)) inspection.missing.push(`未实现/缺证据: --build-info-json unsupported without ${buildInfoPath}`);
  else {
    try {
      inspection.buildInfo = readBoundedJson(buildInfoPath);
      inspection.missing.push(...validateNativeBuildInfo(inspection.buildInfo).map((issue) => `未实现/缺证据: ${issue}`));
      if (!inspection.missing.length) inspection.buildInfoJson = "not-executed";
    } catch (error) { inspection.missing.push(`未实现/缺证据: ${error.message}`); }
  }
  if (!existsSync(manifestPath)) inspection.missing.push(`未实现/缺证据: binary SHA256 manifest ${manifestPath}`);
  else {
    const packageInspection = await inspectPackageResources(path.dirname(manifestPath), manifestPath);
    inspection.missing.push(...packageInspection.missing, ...packageInspection.failures.map((issue) => `未实现/缺证据: ${issue}`));
    if (packageInspection.binaryPath && path.resolve(packageInspection.binaryPath) !== binary) inspection.missing.push("未实现/缺证据: manifest refers to a different binary.");
    if (inspection.buildInfo && packageInspection.manifest?.build) {
      for (const key of ["name", "version", "revision", "target"]) {
        if (packageInspection.manifest.build[key] !== inspection.buildInfo[key]) inspection.missing.push(`未实现/缺证据: manifest/build-info ${key} mismatch.`);
      }
    }
  }
  return inspection;
}

export function createProtocolSession(child) {
  let pending = Buffer.alloc(0);
  let failure = null;
  let closed = false;
  const messages = [];
  let queuedBytes = 0;
  const onData = (chunk) => {
    if (failure) return;
    try {
      const parsed = splitNdjsonFrames(pending, chunk);
      pending = parsed.remainder;
      for (const frame of parsed.frames) {
        queuedBytes += frame.length;
        if (messages.length >= 128 || queuedBytes > 1_048_576) throw new Error("Protocol receive queue budget exceeded.");
        messages.push({ value: decodeNdjsonFrame(frame), bytes: frame.length });
      }
    } catch (error) { failure = error; }
  };
  const onError = (error) => { failure = error; };
  const onClose = () => {
    closed = true;
    try { splitNdjsonFrames(pending, Buffer.alloc(0), { eof: true }); }
    catch (error) { failure ??= error; }
  };
  child.stdout.on("data", onData);
  child.on("error", onError);
  child.on("close", onClose);
  child.stdin.on("error", onError);
  return {
    get failure() { return failure; },
    get closed() { return closed; },
    send(message) {
      if (failure) throw failure;
      const frame = Buffer.from(JSON.stringify(message));
      if (frame.length > maximumFrameBytes) throw new Error("frame_too_large");
      if (!child.stdin.writable || child.stdin.destroyed) throw new Error("Owned child's stdin is unavailable.");
      if (child.stdin.writableLength + frame.length + 1 > 1_048_576) throw new Error("Protocol write budget exceeded.");
      child.stdin.write(Buffer.concat([frame, Buffer.from("\n")]));
    },
    async receive(type, { replyTo, timeoutMs = 5_000, signal } = {}) {
      return waitFor(() => {
        if (failure) throw failure;
        const index = messages.findIndex((entry) => entry.value.type === type && (replyTo === undefined || entry.value.replyTo === replyTo));
        if (index >= 0) {
          const [entry] = messages.splice(index, 1);
          queuedBytes -= entry.bytes;
          assertState(entry.value, { protocol: 1, type }, "protocol");
          return entry.value;
        }
        if (closed) throw new Error(`Owned child exited before ${type}.`);
        return false;
      }, { timeoutMs, intervalMs: Math.min(20, timeoutMs), signal, label: type });
    },
    dispose() {
      child.stdout.off("data", onData);
      child.off("error", onError);
      child.off("close", onClose);
      child.stdin.off("error", onError);
    },
  };
}

export async function stopOwnedChild(child) {
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (!child.pid || exited()) return;
  child.kill("SIGTERM");
  try { await waitFor(exited, { timeoutMs: 3_000, label: "owned child termination" }); }
  catch {
    child.kill("SIGKILL");
    await waitFor(exited, { timeoutMs: 1_000, label: "owned child forced termination" });
  }
}

async function queryBuildInfo(binary, environment, commands, cleanup, signal) {
  commands.push({ executable: binary, args: ["--build-info-json"], state: "executed" });
  const child = spawn(binary, ["--build-info-json"], { cwd: environment.DAOZAI_DATA_DIR, env: environment,
    shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  if (child.pid) cleanup.ownedChildren.push(child.pid);
  let stdout = Buffer.alloc(0);
  let failure;
  let closed = false;
  child.on("error", (error) => { failure = error; });
  child.stdout.on("data", (chunk) => {
    if (stdout.length + chunk.length > maximumFrameBytes) failure = new Error("Build-info byte budget exceeded.");
    else stdout = Buffer.concat([stdout, chunk]);
  });
  child.stderr.resume();
  child.once("close", () => { closed = true; });
  try {
    await waitFor(() => { if (failure) throw failure; return closed; }, { timeoutMs: 5_000, signal, label: "--build-info-json exit" });
    if (child.exitCode !== 0) throw new Error("unsupported: --build-info-json did not exit successfully.");
    try { return JSON.parse(stdout.toString("utf8")); }
    catch { throw new Error("unsupported: --build-info-json did not produce JSON."); }
  } finally { await stopOwnedChild(child); }
}

export async function verifyDaozaiNative(options) {
  const startedAt = new Date().toISOString();
  const evidenceDirectory = createEvidenceDirectory("native");
  const runtime = path.join(evidenceDirectory, "runtime");
  const commands = [{ executable: process.execPath, args: [fileURLToPath(import.meta.url), `--${options.mode}`,
    ...(options.fixture ? ["--fixture"] : []), ...(options.binary ? ["--binary", options.binary] : []),
    ...(options.manifest ? ["--manifest", options.manifest] : [])], state: "executed" }];
  const inspection = await inspectNativePrerequisites(options);
  const missing = [...inspection.missing];
  const results = [{ scenarioId: "V01", status: missing.length ? "阻断" : "未执行", inspection }];
  const cleanup = { ownedChildren: [], runtimeDirectory: runtime, runtimeRemoved: false,
    instructions: "No native child was started. Evidence is retained in this exact directory." };
  let child;
  let session;
  let status = missing.length ? "阻断" : "未执行";
  const cancellation = new AbortController();
  const cancel = () => cancellation.abort();
  try {
    if (options.mode === "run" && !missing.length) {
      if (!options.fixture) throw new Error("Native launch requires --fixture.");
      process.once("SIGINT", cancel);
      process.once("SIGTERM", cancel);
      const profileId = `eacbot-daozai-verify-${randomUUID()}`;
      const environment = createFixtureEnvironment(process.env, runtime, profileId);
      for (const directory of [runtime, environment.HOME, environment.APPDATA, environment.LOCALAPPDATA,
        environment.TEMP, environment.DAOZAI_DATA_DIR]) ensureOwnedDirectory(directory, evidenceDirectory);
      if (await hashFile(inspection.binary) !== inspection.sha256) throw new Error("Binary changed after SHA256 inspection.");
      const actualBuild = await queryBuildInfo(inspection.binary, environment, commands, cleanup, cancellation.signal);
      const unsupported = validateNativeBuildInfo(actualBuild);
      for (const key of ["name", "version", "revision", "target"]) {
        if (actualBuild[key] !== inspection.buildInfo[key]) unsupported.push(`--build-info-json identity mismatch: ${key}`);
      }
      if (!isDeepStrictEqual(actualBuild, inspection.buildInfo)) unsupported.push("--build-info-json must match its complete sidecar declaration.");
      if (unsupported.length) {
        missing.push(...unsupported.map((issue) => `未实现/缺证据: ${issue}`));
        status = "阻断";
      } else {
        inspection.buildInfoJson = "verified";
        const args = ["--eacbot-hosted", "--eacbot-fixture"];
        commands.push({ executable: inspection.binary, args, state: "executed" });
        child = spawn(inspection.binary, args, { cwd: environment.DAOZAI_DATA_DIR, env: environment,
          shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        child.stderr.resume();
        if (child.pid) cleanup.ownedChildren.push(child.pid);
        session = createProtocolSession(child);
        const hello = { protocol: 1, type: "hello", id: "verify-hello", build: { name: "eacbot", version: "0.0.0", revision: "verification-fixture" }, capabilities: [] };
        session.send(hello);
        const ready = await session.receive("ready", { replyTo: hello.id, signal: cancellation.signal });
        assertState(ready.build, { name: "daozai", version: actualBuild.version, revision: actualBuild.revision }, "ready.build");
        assertState(ready, { capabilities: [] }, "negotiated capabilities");
        const ping = { protocol: 1, type: "ping", id: "verify-ping", at: new Date().toISOString() };
        session.send(ping);
        await session.receive("pong", { replyTo: ping.id, signal: cancellation.signal });
        session.send({ protocol: 1, type: "shutdown", id: "verify-shutdown", reason: "quit" });
        await waitFor(() => session.closed, { timeoutMs: 3_000, signal: cancellation.signal, label: "native shutdown and pipe closure" });
        if (child.exitCode !== 0 || session.failure) throw session.failure ?? new Error("Native shutdown did not exit with code 0.");
        results[0].status = "通过";
        results.push({ scenarioId: "V04", status: "通过", scope: "Owned native hello/ready, ping/pong, shutdown and exit only",
          pid: child.pid, profileId, build: actualBuild, binarySha256: inspection.sha256 });
        status = "通过";
      }
    }
  } catch (error) {
    if (error.message.startsWith("unsupported:")) {
      missing.push(`未实现/缺证据: ${error.message}`);
      status = "阻断";
    } else {
      results.push({ scenarioId: "V04", status: "失败", error: error.message });
      status = "失败";
    }
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    try {
      if (child) await stopOwnedChild(child);
      session?.dispose();
      removeOwnedRuntime(runtime, evidenceDirectory);
      cleanup.runtimeRemoved = true;
      if (cleanup.ownedChildren.length) cleanup.instructions = `Owned native PIDs ${cleanup.ownedChildren.join(", ")} were stopped through their child handles; the exact runtime was removed. Evidence is retained. No process-name kill or shared temporary-root deletion was used.`;
    } catch (error) {
      status = "失败";
      cleanup.instructions = `Cleanup incomplete: ${error.message}. Retain ${runtime}; inspect only this launcher's owned child handle.`;
      results.push({ scenarioId: "V04", status: "失败", error: "Owned native cleanup failed." });
    }
  }
  const manifest = createEvidenceManifest({ startedAt, mode: options.mode, status, scenarioId: "V04", level: "L3", commands, results, missing, cleanup });
  writeEvidence(evidenceDirectory, manifest);
  writeFileSync(path.join(evidenceDirectory, "native.json"), `${JSON.stringify(inspection, null, 2)}\n`);
  return { ...manifest, evidenceDirectory };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseNativeOptions(process.argv.slice(2));
    if (options.help) console.log("node scripts/verify-daozai-native.mjs [--dry-run | --run --fixture] [--binary ABSOLUTE_PATH] [--manifest ABSOLUTE_PATH]");
    else {
      const result = await verifyDaozaiNative(options);
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.exitCode;
    }
  } catch (error) {
    console.error(JSON.stringify({ status: "失败", exitCode: 1, error: error.message }));
    process.exitCode = 1;
  }
}
