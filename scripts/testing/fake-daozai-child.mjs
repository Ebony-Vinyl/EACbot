import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeNdjsonFrame, maximumFrameBytes, parseStrictArguments, splitNdjsonFrames } from "../verify-daozai.mjs";

export const fakeModes = Object.freeze([
  "normal", "silent", "crash-once", "hang-handshake", "oversized-frame", "invalid-json", "slow", "exit-after-ready",
]);

export function parseFakeOptions(argumentsList, environment = {}) {
  const parsed = parseStrictArguments(argumentsList, {
    flags: ["--request-open"], values: ["--mode", "--attempt", "--delay-ms"],
  });
  const mode = parsed["--mode"] ?? environment.FAKE_DAOZAI_MODE ?? "normal";
  if (!fakeModes.includes(mode)) throw new Error("Unsupported fake Daozai mode.");
  const attempt = Number(parsed["--attempt"] ?? environment.FAKE_DAOZAI_ATTEMPT ?? "1");
  const delayMs = Number(parsed["--delay-ms"] ?? "150");
  if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > 100) throw new Error("Invalid fake attempt.");
  if (!Number.isSafeInteger(delayMs) || delayMs < 1 || delayMs > 10_000) throw new Error("Invalid fake delay.");
  return { mode, attempt, delayMs, requestOpen: Boolean(parsed["--request-open"]) };
}

export function runFakeChild(options) {
  let pending = Buffer.alloc(0);
  let ready = false;
  let scope = null;
  let lastResult = null;
  let handledOpen = false;
  let queuedFrames = 0;
  let queuedBytes = 0;
  let sequence = 0;
  let chain = Promise.resolve();
  const diagnostic = (code) => process.stderr.write(`${JSON.stringify({ type: "fixture.diagnostic", code })}\n`);
  const sendRaw = (text) => {
    if (process.stdout.writableLength + Buffer.byteLength(text) > 1_048_576) throw new Error("write_budget_exceeded");
    if (!process.stdout.write(text)) process.stdin.pause();
  };
  const send = (message) => sendRaw(`${JSON.stringify({ protocol: 1, id: `fake-${++sequence}`, ...message })}\n`);
  const exit = (code) => {
    process.stdin.pause();
    process.stdout.end(() => { process.exitCode = code; process.stdin.destroy(); });
  };
  const handle = async (message) => {
    if (message.type === "shutdown") { exit(0); return; }
    if (options.mode === "silent") return;
    if (options.mode === "slow") await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    if (message.protocol !== 1) { diagnostic("unknown_protocol"); exit(65); return; }
    if (message.type === "hello") {
      if (options.mode === "crash-once" && options.attempt === 1) { diagnostic("synthetic_crash"); exit(71); return; }
      if (options.mode === "hang-handshake") { diagnostic("synthetic_handshake_hang"); return; }
      if (options.mode === "oversized-frame") { sendRaw(`${"x".repeat(maximumFrameBytes + 1)}\n`); return; }
      if (options.mode === "invalid-json") { sendRaw("{invalid-json}\n"); return; }
      ready = true;
      send({ type: "ready", replyTo: message.id, build: { name: "daozai", version: "0.0.0", revision: "synthetic-fixture" },
        capabilities: (message.capabilities ?? []).filter((capability) => ["workspace.snapshot", "open"].includes(capability)) });
      if (options.mode === "exit-after-ready") exit(0);
      return;
    }
    if (!ready) { diagnostic("handshake_required"); return; }
    if (message.type === "ping") {
      send({ type: "pong", replyTo: message.id, at: new Date().toISOString() });
    } else if (message.type === "workspace.reset") {
      scope = { workspaceId: message.workspaceId, generation: message.generation, sequence: 0 };
      handledOpen = false;
      lastResult = null;
    } else if (message.type === "workspace.snapshot") {
      if (!scope || message.workspaceId !== scope.workspaceId || message.generation !== scope.generation
        || !Number.isSafeInteger(message.sequence) || message.sequence <= scope.sequence) {
        diagnostic("snapshot_out_of_order");
        return;
      }
      scope = { ...scope, sequence: message.sequence };
      if (options.requestOpen && !handledOpen && message.snapshot?.work?.items?.length) {
        handledOpen = true;
        send({ type: "action.request", ...scope, actionId: "synthetic-open-action", operation: "open",
          target: message.snapshot.work.items[0].target, preconditions: {} });
      }
    } else if (message.type === "action.request") {
      const scoped = scope && message.workspaceId === scope.workspaceId && message.generation === scope.generation;
      send({ type: "action.result", workspaceId: message.workspaceId, generation: message.generation,
        sequence: message.sequence, actionId: message.actionId, status: "rejected", retryable: false,
        error: { code: scoped ? "unsupported_capability" : "stale_generation", message: "Synthetic child does not execute business operations." } });
    } else if (message.type === "action.result") {
      lastResult = message.status;
      diagnostic(lastResult === "completed" ? "synthetic_result_observed" : "synthetic_result_pending_or_refused");
    }
  };
  process.stdout.on("drain", () => { if (queuedFrames < 128) process.stdin.resume(); });
  process.stdout.on("error", () => { process.exitCode = 74; process.stdin.destroy(); });
  process.stdin.on("data", (chunk) => {
    try {
      const parsed = splitNdjsonFrames(pending, chunk);
      pending = parsed.remainder;
      for (const frame of parsed.frames) {
        queuedFrames += 1;
        queuedBytes += frame.length;
        if (queuedFrames > 128 || queuedBytes > 1_048_576) throw new Error("receive_budget_exceeded");
        const message = decodeNdjsonFrame(frame);
        chain = chain.then(() => handle(message)).finally(() => { queuedFrames -= 1; queuedBytes -= frame.length; });
      }
      chain.catch(() => { diagnostic("synthetic_protocol_failure"); exit(65); });
    } catch { diagnostic("synthetic_protocol_failure"); exit(65); }
  });
  process.stdin.on("end", () => {
    try { splitNdjsonFrames(pending, Buffer.alloc(0), { eof: true }); }
    catch { diagnostic("incomplete_frame"); process.exitCode = 65; }
  });
  process.stdin.resume();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { runFakeChild(parseFakeOptions(process.argv.slice(2), process.env)); }
  catch { process.stderr.write(`${JSON.stringify({ type: "fixture.diagnostic", code: "invalid_options" })}\n`); process.exitCode = 64; }
}
