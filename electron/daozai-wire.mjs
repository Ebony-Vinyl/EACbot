import fs from "node:fs";
import { TextDecoder } from "node:util";
import Ajv from "ajv";
import addFormats from "ajv-formats";

const schema = JSON.parse(fs.readFileSync(new URL("../shared/daozai.schema.json", import.meta.url), "utf8"));
const ajv = new Ajv({ strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(schema, "daozai");
const messageValidator = ajv.getSchema("daozai");
const snapshotValidator = ajv.getSchema("daozai#/$defs/snapshot");
if (typeof messageValidator !== "function" || typeof snapshotValidator !== "function") throw new Error("Desktop bridge schema unavailable.");

export const FRAME_BYTES = 262144;
export const MESSAGE_TYPES = new Set([
  "hello", "ready", "workspace.reset", "workspace.snapshot", "action.request", "action.result",
  "local.request", "local.result", "native.event", "ping", "pong", "shutdown",
]);
export const CAPABILITIES = Object.freeze([
  "open", "stop", "resolve", "submit-input", "continue", "cancel", "quick-ask", "music-control", "focus", "todo", "file-handoff",
  "todo.list", "todo.add", "todo.complete", "calendar.list", "focus.status", "focus.start", "focus.pause", "focus.reset",
  "device.summary", "shelf.list-shared", "workspace.snapshot", "native.event",
]);
const PROCESS_TYPES = new Set(["hello", "ready", "ping", "pong", "shutdown"]);
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const isSafeIdentifier = value => typeof value === "string" && value.length > 0 && value.length <= 200
  && ![...value].some(character => character.trim() === "" || character.codePointAt(0) < 32 || character.codePointAt(0) === 127);
const identifier = isSafeIdentifier;
export const safeInteger = value => Number.isSafeInteger(value) && value >= 0;
export const wireError = (code = "invalid_schema") => ({ ok: false, error: { code, message: "Desktop bridge request refused." } });

export function checkEnvelope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return wireError();
  if (value.protocol !== 1) return wireError("unknown_protocol");
  if (!MESSAGE_TYPES.has(value.type)) return wireError("unknown_type");
  if (!identifier(value.id)) return wireError();
  if (!PROCESS_TYPES.has(value.type) && (!identifier(value.workspaceId) || !safeInteger(value.generation) || !safeInteger(value.sequence))) return wireError();
  for (const key of ["actionId", "requestId", "replyTo"]) {
    if (key in value && !identifier(value[key])) return wireError();
  }
  if (value.type.startsWith("action.") && !identifier(value.actionId)) return wireError();
  if (value.type.startsWith("local.") && !identifier(value.requestId)) return wireError();
  return { ok: true, value };
}

export function validateDaozaiSnapshot(value) {
  if (!snapshotValidator(value)) return wireError();
  for (const name of ["work", "routines", "tasks"]) {
    const targets = value[name].items.map(item => JSON.stringify(Object.keys(item.target).sort().map(key => [key, item.target[key]])));
    if (new Set(targets).size !== targets.length) return wireError();
  }
  for (const [name, key] of [["needsYou", "id"], ["files", "ref"], ["notifications", "id"]]) {
    const identities = value[name].items.map(item => item[key]);
    if (new Set(identities).size !== identities.length) return wireError();
  }
  return { ok: true, value };
}

export function validateDaozaiMessage(value) {
  const checked = checkEnvelope(value);
  if (!checked.ok) return checked;
  if (!messageValidator(value)) return wireError();
  if (value.type === "workspace.snapshot") {
    if (!validateDaozaiSnapshot(value.snapshot).ok) return wireError();
    const connection = value.snapshot.connection;
    if (connection.workspaceId !== value.workspaceId || connection.generation !== value.generation || connection.sequence !== value.sequence) return wireError();
  }
  if (value.type === "action.request") {
    const expected = value.preconditions.expectedExecution;
    if (expected && ![expected.turnId, expected.runId, expected.executionToken].some(identifier)) return wireError();
    if (value.operation === "continue" && !expected && value.preconditions.expectedRevision === undefined) return wireError();
  }
  if (value.type === "action.result") {
    if (["failed", "unknown", "rejected"].includes(value.status) && !value.error) return wireError();
    if (value.status === "unknown" && (value.retryable !== false || value.error.code !== "result_unknown")) return wireError();
  }
  if (value.type === "local.result" && value.outcome.status === "unknown" && value.outcome.error.code !== "result_unknown") return wireError();
  return checked;
}

export function decodeFrame(input) {
  if (!Buffer.isBuffer(input) && typeof input !== "string") return wireError("invalid_json");
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input, "utf8");
  if (bytes.length > FRAME_BYTES) return wireError("frame_too_large");
  if (bytes.includes(10) || bytes.includes(13) || (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)) return wireError("invalid_json");
  try { return validateDaozaiMessage(JSON.parse(decoder.decode(bytes))); } catch { return wireError("invalid_json"); }
}

export function encodeFrame(value) {
  try {
    const text = JSON.stringify(value);
    const checked = decodeFrame(text);
    return checked.ok ? { ok: true, value: checked.value, bytes: Buffer.from(`${text}\n`, "utf8") } : checked;
  } catch { return wireError("invalid_json"); }
}
