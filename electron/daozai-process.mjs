import { spawn as nodeSpawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { jsonFile } from "./desktop-prefs.mjs";
import { CAPABILITIES, FRAME_BYTES, decodeFrame, encodeFrame, wireError } from "./daozai-wire.mjs";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIMITS = Object.freeze({ handshake: 5000, heartbeat: 5000, offline: 15000, processing: 2000, unknown: 15000,
  shutdown: 3000, stable: 300000, snapshot: 250, bytes: 1048576, frames: 128, backoff: [1000, 3000, 10000] });
const terminal = new Set(["completed", "failed", "unknown", "rejected"]);
const stamp = () => new Date().toISOString();
const envelope = type => ({ protocol: 1, type, id: randomUUID() });
const sameScope = (message, scope) => scope && message.workspaceId === scope.workspaceId && message.generation === scope.generation;
const genericError = code => ({ code, message: "Desktop bridge request could not be completed." });
const fixturePolicyKeys = ["network", "credentials", "systemScan", "pluginNotice", "mcp", "updates", "selfRestart"];

export function inspectDaozaiExecutable(executable) {
  if (typeof executable !== "string" || !path.isAbsolute(executable)) return { state: "missing" };
  let descriptor;
  try {
    const binary = fs.lstatSync(executable);
    if (!binary.isFile() || binary.isSymbolicLink()) return { state: "unsupported" };
    const declaration = path.join(path.dirname(executable), "daozai-build-info.json");
    const metadata = fs.lstatSync(declaration);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 65536) return { state: "unsupported" };
    const build = JSON.parse(fs.readFileSync(declaration, "utf8"));
    if (build?.protocol !== 1 || build.name !== "eacbot-daozai" || build.hosted !== true
      || fixturePolicyKeys.some(key => build.fixturePolicy?.[key] !== false)
      || typeof build.identity?.profilePrefix !== "string" || !build.identity.profilePrefix.trim()
      || typeof build.binary?.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(build.binary.sha256)) return { state: "unsupported" };
    descriptor = fs.openSync(executable, "r");
    const hash = createHash("sha256"), buffer = Buffer.alloc(65536);
    let length;
    while ((length = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, length));
    if (hash.digest("hex") !== build.binary.sha256) return { state: "unsupported" };
    return { state: "supported", profilePrefix: build.identity.profilePrefix };
  } catch (error) {
    return { state: error?.code === "ENOENT" && !fs.existsSync(executable) ? "missing" : "unsupported" };
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

export function resolveDaozaiExecutable({ packaged = false, resourcesPath = process.resourcesPath, root = repository, exists = fs.existsSync } = {}) {
  const candidates = packaged ? [path.resolve(resourcesPath, "daozai", "daozai.exe")] : [
    path.resolve(root, "native", "daozai", "target", "release", "daozai.exe"),
    path.resolve(root, ".omb-scratch", "daozai-build", "target", "x86_64-pc-windows-msvc", "release", "daozai.exe"),
    path.resolve(root, ".omb-scratch", "daozai-build", "target", "debug", "daozai.exe"),
  ];
  return candidates.find(candidate => exists(candidate)) ?? null;
}

export function daozaiChildEnvironment(userData, profileId, profilePrefix = "EACBot.Daozai.") {
  const data = path.resolve(userData, "daozai-data");
  return {
    DAOZAI_DATA_DIR: data, EACBOT_DAOZAI_PROFILE_ID: `${profilePrefix}${profileId}`,
    TEMP: path.join(data, "tmp"), TMP: path.join(data, "tmp"), USERPROFILE: path.join(data, "profile"),
    LOCALAPPDATA: path.join(data, "local"), APPDATA: path.join(data, "roaming"),
    ...(process.platform === "win32" && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot } : {}),
  };
}

export function createDaozaiProcess({ userData, packaged = false, resourcesPath, version = "0.2.0", spawn = nodeSpawn,
  resolveExecutable = () => resolveDaozaiExecutable({ packaged, resourcesPath }), limits: overrides = {} } = {}) {
  const limits = { ...LIMITS, ...overrides };
  let child = null, desired = false, ready = false, stopPromise = null, stoppingChild = null;
  let state = "stopped", attempts = 0, lastResponse = 0, lastSnapshotAt = 0, scope = null, latestSnapshot = null;
  let queue = [], blocked = false, queuedBytes = 0, input = Buffer.alloc(0), helloId = null, peerCapabilities = [];
  let heartbeatTimer, handshakeTimer, restartTimer, stableTimer, snapshotTimer, shutdownTimer;
  const writes = new Set(), statusListeners = new Set(), messageListeners = new Set(), actionHistory = new Map(), pendingLocal = new Map(), localHistory = new Map();
  let actionHandler = null, requestState = null, stderrBytes = 0;
  const status = () => ({ state, ready: ready && state === "ready", restartAttempts: attempts, pendingFrames: queue.length + writes.size,
    pendingBytes: queuedBytes + [...writes].reduce((sum, entry) => sum + entry.bytes.length, 0), stderrBytes,
    capabilities: [...peerCapabilities], ...(requestState ? { request: { ...requestState } } : {}) });
  const notify = () => { for (const listener of statusListeners) listener(status()); };
  const transition = next => { state = next; notify(); };
  const timer = (handler, duration) => { const handle = setTimeout(handler, duration); handle.unref?.(); return handle; };
  const clearTimers = () => {
    clearInterval(heartbeatTimer); clearTimeout(handshakeTimer); clearTimeout(stableTimer); clearTimeout(snapshotTimer);
    heartbeatTimer = handshakeTimer = stableTimer = snapshotTimer = null;
  };
  const clearRequest = record => { clearTimeout(record.processingTimer); clearTimeout(record.unknownTimer); };
  const clearPending = () => {
    for (const record of actionHistory.values()) clearRequest(record);
    for (const record of pendingLocal.values()) { clearRequest(record); record.resolve(wireError("result_unknown")); }
    pendingLocal.clear(); requestState = null;
  };
  const flush = () => {
    if (!child || child === stoppingChild || blocked || !child.stdin?.writable) return;
    while (queue.length && !blocked) {
      const entry = queue[0];
      if (!ready && !["hello", "ready", "pong", "shutdown"].includes(entry.message.type)) return;
      if (entry.message.type === "workspace.snapshot" && Date.now() - lastSnapshotAt < limits.snapshot) {
        snapshotTimer ??= timer(() => { snapshotTimer = null; flush(); }, limits.snapshot - (Date.now() - lastSnapshotAt));
        return;
      }
      queue.shift(); queuedBytes -= entry.bytes.length; writes.add(entry);
      if (entry.message.type === "workspace.snapshot") lastSnapshotAt = Date.now();
      const held = child;
      try {
        const accepted = held.stdin.write(entry.bytes, error => {
          writes.delete(entry);
          if (held !== child) return;
          if (error) transition("offline");
        });
        if (!accepted) blocked = true;
      } catch { writes.delete(entry); blocked = true; transition("offline"); }
    }
  };
  const send = message => {
    const encoded = encodeFrame(message);
    if (!encoded.ok) return encoded;
    if (!child || child === stoppingChild) return wireError("desktop_unavailable");
    if (message.type === "workspace.snapshot") {
      queue = queue.filter(entry => {
        if (entry.message.type !== "workspace.snapshot") return true;
        queuedBytes -= entry.bytes.length; return false;
      });
    }
    const pendingBytes = queuedBytes + [...writes].reduce((sum, entry) => sum + entry.bytes.length, 0);
    if (pendingBytes + encoded.bytes.length > limits.bytes || queue.length + writes.size >= limits.frames) {
      transition("offline");
      return wireError("desktop_unavailable");
    }
    const entry = { bytes: encoded.bytes, message };
    if (["hello", "ready", "pong", "shutdown"].includes(message.type)) queue.unshift(entry); else queue.push(entry);
    queuedBytes += encoded.bytes.length; flush();
    return { ok: true };
  };
  const actionUnknown = record => {
    clearRequest(record);
    const request = record.request;
    record.result = { ...envelope("action.result"), workspaceId: request.workspaceId, generation: request.generation,
      sequence: scope?.sequence ?? request.sequence, actionId: request.actionId, status: "unknown", retryable: false,
      error: genericError("result_unknown") };
    if (sameScope(request, scope)) {
      send(record.result); requestState = { actionId: request.actionId, status: "unknown" }; notify();
    }
  };
  const rememberAction = request => {
    const { id: _id, sequence: _sequence, ...intent } = request;
    const fingerprint = JSON.stringify(intent), previous = actionHistory.get(request.actionId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) return send({ ...envelope("action.result"), workspaceId: request.workspaceId,
        generation: request.generation, sequence: scope.sequence, actionId: request.actionId, status: "rejected", error: genericError("duplicate_action") });
      if (previous.result) send(previous.result);
      return;
    }
    if (actionHistory.size >= 256) {
      const completed = [...actionHistory].find(([, record]) => terminal.has(record.result?.status));
      if (!completed) return send({ ...envelope("action.result"), workspaceId: request.workspaceId, generation: request.generation,
        sequence: scope.sequence, actionId: request.actionId, status: "rejected", error: genericError("desktop_unavailable") });
      actionHistory.delete(completed[0]);
    }
    const record = { request, fingerprint, result: null };
    actionHistory.set(request.actionId, record);
    record.processingTimer = timer(() => {
      if (!record.result && sameScope(request, scope)) { requestState = { actionId: request.actionId, status: "processing" }; notify(); }
    }, limits.processing);
    record.unknownTimer = timer(() => actionUnknown(record), limits.unknown);
    try { if (actionHandler?.(request) !== true) actionUnknown(record); } catch { actionUnknown(record); }
  };
  const receive = message => {
    lastResponse = Date.now();
    if (message.type === "hello") {
      send({ ...envelope("ready"), replyTo: message.id, build: { name: "eacbot", version, revision: "local" }, capabilities: CAPABILITIES });
      return;
    }
    if (message.type === "ready") {
      if (ready || message.replyTo !== helloId || !Array.isArray(message.capabilities) || message.capabilities.length > 100
        || !["daozai", "eacbot"].includes(message.build?.name)) return;
      peerCapabilities = CAPABILITIES.filter(capability => message.capabilities.includes(capability));
      clearTimeout(handshakeTimer); ready = true; transition("ready");
      stableTimer = timer(() => { attempts = 0; notify(); }, limits.stable);
      flush(); return;
    }
    if (message.type === "ping") { send({ ...envelope("pong"), replyTo: message.id, at: stamp() }); return; }
    if (message.type === "pong") { if (ready && state === "offline") transition("ready"); return; }
    if (!ready || !sameScope(message, scope) || message.sequence > scope.sequence) return;
    if (message.type === "action.request") {
      if (peerCapabilities.includes(message.operation)) rememberAction(message);
      return;
    }
    if (message.type === "local.result") {
      const pending = pendingLocal.get(message.requestId);
      if (!pending || pending.request.operation !== message.operation) return;
      clearRequest(pending); pendingLocal.delete(message.requestId); pending.resolve(message);
    }
    if (message.type === "local.request") {
      send({ ...envelope("local.result"), workspaceId: message.workspaceId, generation: message.generation,
        sequence: scope.sequence, requestId: message.requestId, operation: message.operation,
        outcome: { status: "rejected", error: genericError("unsupported_capability") } });
    }
    if (message.type === "native.event" && peerCapabilities.includes("native.event")) {
      for (const listener of messageListeners) listener(message);
    }
  };
  const receiveBytes = (held, chunk) => {
    if (held !== child || held === stoppingChild) return;
    let bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    while (bytes.length) {
      const newline = bytes.indexOf(10), length = newline < 0 ? bytes.length : newline;
      if (input.length + length > FRAME_BYTES) { input = Buffer.alloc(0); transition("offline"); held.kill(); return; }
      input = Buffer.concat([input, bytes.subarray(0, length)]);
      if (newline < 0) return;
      const decoded = decodeFrame(input); input = Buffer.alloc(0);
      if (!decoded.ok) {
        if (decoded.error.code === "unknown_protocol") { desired = false; transition("incompatible"); held.kill(); return; }
      } else receive(decoded.value);
      bytes = bytes.subarray(newline + 1);
    }
  };
  const start = () => {
    if (stoppingChild) return status();
    desired = true;
    if (child || restartTimer) return status();
    let executable, inspection;
    try { executable = resolveExecutable(); inspection = inspectDaozaiExecutable(executable); }
    catch { inspection = { state: "unsupported" }; }
    if (inspection.state !== "supported") { desired = false; transition(inspection.state); return status(); }
    let profileId;
    try {
      const data = path.resolve(userData, "daozai-data");
      for (const directory of [data, ...["tmp", "profile", "local", "roaming"].map(name => path.join(data, name))]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const profile = jsonFile(path.join(data, "profile.json"));
      try { profileId = profile.read().id; } catch {}
      if (typeof profileId !== "string" || !/^[a-f0-9-]{36}$/.test(profileId)) { profileId = randomUUID(); profile.write({ id: profileId }); }
    } catch { transition("error"); return status(); }
    ready = false; blocked = false; input = Buffer.alloc(0); queue = []; queuedBytes = 0; writes.clear();
    peerCapabilities = []; stderrBytes = 0; lastResponse = Date.now(); lastSnapshotAt = 0; transition("starting");
    let held;
    try { held = spawn(executable, ["--eacbot-hosted"], { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      cwd: path.dirname(executable), env: daozaiChildEnvironment(userData, profileId, inspection.profilePrefix) }); }
    catch { transition("error"); return status(); }
    child = held;
    const exited = () => {
      if (held !== child) return;
      child = null; ready = false; blocked = false; clearTimers(); clearPending(); queue = []; queuedBytes = 0; writes.clear();
      if (held === stoppingChild) return;
      if (!desired || state === "incompatible") { if (state !== "incompatible") transition("stopped"); return; }
      transition("offline");
      if (attempts < limits.backoff.length) {
        const delay = limits.backoff[attempts++]; notify();
        restartTimer = timer(() => { restartTimer = null; if (desired) start(); }, delay);
      }
    };
    held.once("exit", exited);
    held.once("error", () => {
      if (held === stoppingChild) { transition("failed-to-stop"); return; }
      exited();
    });
    held.stdin.on("error", () => { if (held === child && held !== stoppingChild) transition("offline"); });
    held.stdin.on("drain", () => { if (held === child) { blocked = false; flush(); } });
    held.stdout.on("data", chunk => receiveBytes(held, chunk));
    held.stderr.on("data", chunk => { if (held === child) stderrBytes = Math.min(65536, stderrBytes + chunk.length); });
    helloId = randomUUID();
    send({ protocol: 1, type: "hello", id: helloId, build: { name: "eacbot", version, revision: "local" }, capabilities: CAPABILITIES });
    if (scope) {
      send({ ...envelope("workspace.reset"), ...scope, sequence: 0, reason: "rebind", at: stamp() });
      if (latestSnapshot) send(latestSnapshot);
    }
    handshakeTimer = timer(() => { if (held === child && !ready) { transition("offline"); held.kill(); } }, limits.handshake);
    heartbeatTimer = setInterval(() => {
      if (held !== child || held === stoppingChild || !ready) return;
      if (Date.now() - lastResponse >= limits.offline) { transition("offline"); held.kill(); return; }
      send({ ...envelope("ping"), at: stamp() });
    }, limits.heartbeat);
    heartbeatTimer.unref?.();
    return status();
  };
  const stop = (reason = "quit") => {
    if (stopPromise) return stopPromise;
    desired = false; clearTimeout(restartTimer); restartTimer = null; clearTimers(); clearPending();
    const held = child;
    if (!held) { transition("stopped"); return Promise.resolve(status()); }
    stoppingChild = held;
    transition("stopping");
    stopPromise = new Promise(resolve => {
      let finished = false, settled = false;
      const settle = () => { if (!settled) { settled = true; resolve(status()); } };
      const finish = () => {
        if (finished) return; finished = true; clearTimeout(shutdownTimer);
        if (child === held) child = null;
        stoppingChild = null; ready = false; queue = []; queuedBytes = 0; writes.clear(); stopPromise = null;
        transition("stopped"); settle();
      };
      held.once("exit", finish);
      const encoded = encodeFrame({ ...envelope("shutdown"), reason });
      try { if (encoded.ok && held.stdin?.writable) held.stdin.write(encoded.bytes); } catch {}
      shutdownTimer = timer(() => {
        if (child !== held) return;
        try { held.kill(); } catch {}
        if (finished) return;
        shutdownTimer = timer(() => {
          if (child !== held) return;
          try { held.kill("SIGKILL"); } catch {}
          if (finished) return;
          shutdownTimer = timer(() => { if (!finished) { transition("failed-to-stop"); settle(); } }, limits.shutdown);
        }, limits.shutdown);
      }, limits.shutdown);
    });
    return stopPromise;
  };
  return {
    start, stop, status,
    reset: next => {
      clearPending(); scope = { workspaceId: next.workspaceId, generation: next.generation, sequence: 0 }; latestSnapshot = null;
      queue = queue.filter(entry => {
        if (!["hello", "ready", "pong", "shutdown"].includes(entry.message.type)) { queuedBytes -= entry.bytes.length; return false; }
        return true;
      });
      return child ? send({ ...envelope("workspace.reset"), ...scope, reason: ["switched", "disconnected", "signed-out", "disabled", "rebind"].includes(next.reason) ? next.reason : "disconnected", at: stamp() }) : { ok: true };
    },
    publish: message => {
      if (!sameScope(message, scope) || message.type !== "workspace.snapshot" || message.sequence <= scope.sequence) return wireError("stale_generation");
      if (!ready || state !== "ready" || !peerCapabilities.includes("workspace.snapshot")) return wireError("desktop_unavailable");
      const result = send(message);
      if (result.ok) { scope.sequence = message.sequence; latestSnapshot = message; }
      return result;
    },
    actionResult: message => {
      const record = actionHistory.get(message?.actionId);
      if (!sameScope(message, scope) || message.sequence > scope.sequence || !record || !sameScope(record.request, scope)
        || terminal.has(record.result?.status)) return wireError("stale_generation");
      const result = send(message);
      if (result.ok) {
        record.result = message; clearTimeout(record.processingTimer);
        if (terminal.has(message.status)) clearRequest(record);
        requestState = { actionId: message.actionId, status: message.status }; notify();
      }
      return result;
    },
    requestLocal: message => {
      const checked = encodeFrame(message);
      if (!checked.ok || message.type !== "local.request") return Promise.resolve(checked.ok ? wireError() : checked);
      if (!sameScope(message, scope) || message.sequence > scope.sequence || !ready || state !== "ready" || !peerCapabilities.includes(message.operation)) return Promise.resolve(wireError("unsupported_capability"));
      const { id: _id, sequence: _sequence, ...intent } = message;
      const fingerprint = JSON.stringify(intent), previous = localHistory.get(message.requestId);
      if (previous) return previous.fingerprint === fingerprint ? previous.promise : Promise.resolve(wireError("duplicate_action"));
      if (pendingLocal.size >= 128) return Promise.resolve(wireError("desktop_unavailable"));
      if (localHistory.size >= 256) {
        const completed = [...localHistory].find(([requestId]) => !pendingLocal.has(requestId));
        if (!completed) return Promise.resolve(wireError("desktop_unavailable"));
        localHistory.delete(completed[0]);
      }
      const promise = new Promise(resolve => {
        const record = { request: message, resolve };
        pendingLocal.set(message.requestId, record);
        record.unknownTimer = timer(() => { pendingLocal.delete(message.requestId); resolve({ ...envelope("local.result"), workspaceId: message.workspaceId,
          generation: message.generation, sequence: scope?.sequence ?? message.sequence, requestId: message.requestId, operation: message.operation,
          outcome: { status: "unknown", error: genericError("result_unknown") } }); }, limits.unknown);
        const sent = send(message);
        if (!sent.ok) { clearRequest(record); pendingLocal.delete(message.requestId); resolve(sent); }
      });
      localHistory.set(message.requestId, { fingerprint, promise });
      return promise;
    },
    localResult: () => wireError("unsupported_capability"),
    onAction: handler => { actionHandler = handler; return () => { if (actionHandler === handler) actionHandler = null; }; },
    onStatus: listener => { statusListeners.add(listener); return () => statusListeners.delete(listener); },
    onMessage: listener => { messageListeners.add(listener); return () => messageListeners.delete(listener); },
  };
}
