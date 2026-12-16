import { z } from "zod";

/** EACbot's local desktop protocol; independent of the upstream MCP interface. */
export const DAOZAI_PROTOCOL = 1;

export const DAOZAI_LIMITS = {
  frameBytes: 256 * 1024,
  listItems: 100,
  titleCharacters: 160,
  previewCharacters: 600,
  inputCharacters: 8000,
  snapshotsPerSecond: 4,
  pendingWriteBytes: 1024 * 1024,
  pendingWriteFrames: 128,
  handshakeMs: 5000,
  heartbeatMs: 5000,
  offlineMs: 15000,
  actionProcessingMs: 2000,
  actionUnknownMs: 15000,
  shutdownMs: 3000,
  restartAttempts: 3,
  restartBackoffMs: [1000, 3000, 10000],
  restartStableMs: 5 * 60 * 1000,
} as const;

export const DAOZAI_ERROR_CODES = [
  "frame_too_large", "invalid_json", "unknown_protocol", "invalid_schema", "stale_generation", "unknown_type",
  "duplicate_action", "precondition_mismatch", "unsupported_capability", "desktop_unavailable", "result_unknown",
] as const;
export const daozaiErrorCodeSchema = z.enum(DAOZAI_ERROR_CODES);
export type DaozaiErrorCode = z.infer<typeof daozaiErrorCodeSchema>;

/** Text budgets count Unicode scalar values, including each emoji once, rather than UTF-16 code units. */
export function truncateText(text: string, limit: number = DAOZAI_LIMITS.previewCharacters): string {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("Invalid text budget.");
  const characters: string[] = [];
  for (const character of text) {
    if (characters.length === limit) break;
    characters.push(character);
  }
  return characters.join("");
}

export function boundedList<Item>(items: readonly Item[], limit: number = DAOZAI_LIMITS.listItems) {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > DAOZAI_LIMITS.listItems) throw new RangeError("Invalid list budget.");
  return { items: items.slice(0, limit), totalCount: items.length, truncated: items.length > limit };
}

function unicodeText(limit: number, nonempty = false) {
  return z.string().refine((text) => {
    let count = 0;
    for (const character of text) {
      const point = character.codePointAt(0)!;
      if ((point >= 0xd800 && point <= 0xdfff) || ++count > limit) return false;
    }
    return !nonempty || count > 0;
  }, `Expected ${nonempty ? "1" : "0"}–${limit} Unicode scalar values.`);
}

function hasUnsafeIdentifierCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (character.trim() === "" || code < 32 || code === 127) return true;
  }
  return false;
}
const identifier = unicodeText(200, true).refine((value) => !hasUnsafeIdentifierCharacter(value), "Invalid identifier.");
const opaqueRef = z.string().min(1).max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const instant = z.string().datetime({ offset: true });
const title = unicodeText(DAOZAI_LIMITS.titleCharacters, true);
const preview = unicodeText(DAOZAI_LIMITS.previewCharacters);
const input = unicodeText(DAOZAI_LIMITS.inputCharacters, true);

export const daozaiErrorSchema = z.object({ code: daozaiErrorCodeSchema, message: preview }).strict();
export type DaozaiError = z.infer<typeof daozaiErrorSchema>;
export type DaozaiCheck = { ok: true } | { ok: false; error: DaozaiError };

function refusal(code: DaozaiErrorCode, message: string): { ok: false; error: DaozaiError } {
  return { ok: false, error: { code, message } };
}

export class DaozaiProtocolError extends Error {
  readonly code: DaozaiErrorCode;

  constructor(code: DaozaiErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "DaozaiProtocolError";
  }
}

export const daozaiBotThreadTargetSchema = z.object({ kind: z.literal("bot-thread"), botId: identifier, threadId: identifier }).strict();
export const daozaiGroupThreadTargetSchema = z.object({
  kind: z.literal("group-thread"), groupId: identifier, threadId: identifier, speakerBotId: identifier.optional(),
}).strict();
export const daozaiMissionTargetSchema = z.object({ kind: z.literal("mission"), missionId: identifier, runId: identifier.optional() }).strict();
export const daozaiHerdrTargetSchema = z.object({ kind: z.literal("herdr"), sessionId: identifier, executionId: identifier.optional() }).strict();
export const daozaiRoutineTargetSchema = z.object({ kind: z.literal("routine"), routineId: identifier, runId: identifier.optional() }).strict();
export const daozaiTaskTargetSchema = z.object({ kind: z.literal("task"), boardId: identifier, taskId: identifier }).strict();
export const daozaiInboxTargetSchema = z.object({
  kind: z.literal("inbox"), rowId: identifier, botId: identifier.optional(), threadId: identifier.optional(),
}).strict();
export const daozaiTargetSchema = z.discriminatedUnion("kind", [
  daozaiBotThreadTargetSchema, daozaiGroupThreadTargetSchema, daozaiMissionTargetSchema, daozaiHerdrTargetSchema,
  daozaiRoutineTargetSchema, daozaiTaskTargetSchema, daozaiInboxTargetSchema,
]);
export type DaozaiTarget = z.infer<typeof daozaiTargetSchema>;

export const DAOZAI_SOURCES = [
  "bot", "group", "mission", "herdr", "routine", "task", "inbox", "eacbot-music", "system-music",
  "files", "usage", "notifications", "focus", "todo", "calendar", "device", "shelf",
] as const;
export const daozaiSourceSchema = z.enum(DAOZAI_SOURCES);
export type DaozaiSource = z.infer<typeof daozaiSourceSchema>;
export const DAOZAI_DOMAIN_STATES = ["ready", "loading", "empty", "forbidden", "unsupported", "error", "stale"] as const;
export const daozaiDomainStateSchema = z.enum(DAOZAI_DOMAIN_STATES);
export const DAOZAI_ACTION_OPERATIONS = [
  "open", "stop", "resolve", "submit-input", "continue", "cancel", "quick-ask", "music-control", "focus", "todo", "file-handoff",
] as const;
export const daozaiActionOperationSchema = z.enum(DAOZAI_ACTION_OPERATIONS);
export const DAOZAI_LOCAL_OPERATIONS = [
  "todo.list", "todo.add", "todo.complete", "calendar.list", "focus.status", "focus.start", "focus.pause", "focus.reset",
  "device.summary", "shelf.list-shared",
] as const;
export const daozaiLocalOperationSchema = z.enum(DAOZAI_LOCAL_OPERATIONS);
export const daozaiCapabilitySchema = z.enum([
  ...DAOZAI_ACTION_OPERATIONS, ...DAOZAI_LOCAL_OPERATIONS, "workspace.snapshot", "native.event",
]);
export type DaozaiCapability = z.infer<typeof daozaiCapabilitySchema>;

function uniqueList<Schema extends z.ZodType>(schema: Schema) {
  return z.array(schema).max(DAOZAI_LIMITS.listItems).refine((items) => new Set(items).size === items.length, "Duplicate entry.");
}

const capabilities = uniqueList(daozaiCapabilitySchema);
const actionCapabilities = uniqueList(daozaiActionOperationSchema);
export const daozaiExecutionSchema = z.object({
  turnId: identifier.optional(), runId: identifier.optional(), revision: integer.optional(), executionToken: opaqueRef.optional(),
}).strict();
export type DaozaiExecution = z.infer<typeof daozaiExecutionSchema>;
const expectedExecution = daozaiExecutionSchema.refine(
  (execution) => Boolean(execution.turnId || execution.runId || execution.executionToken),
  "An exact turnId, runId or executionToken is required.",
);

/** Domain state remains explicit even when there are no readable items. */
function domainSchema<Schema extends z.ZodType>(item: Schema, limit: number = DAOZAI_LIMITS.listItems) {
  const entries = z.array(item).max(limit);
  const unavailable = z.array(item).length(0);
  const budget = { truncated: z.boolean(), totalCount: integer.optional() };
  return z.discriminatedUnion("state", [
    z.object({ state: z.literal("ready"), items: entries.min(1), ...budget }).strict(),
    z.object({ state: z.literal("stale"), items: entries, ...budget, message: preview.optional() }).strict(),
    z.object({ state: z.literal("empty"), items: unavailable }).strict(),
    z.object({ state: z.literal("loading"), items: unavailable }).strict(),
    z.object({ state: z.literal("forbidden"), items: unavailable, message: preview.optional() }).strict(),
    z.object({ state: z.literal("unsupported"), items: unavailable, message: preview.optional() }).strict(),
    z.object({ state: z.literal("error"), items: unavailable, error: daozaiErrorSchema }).strict(),
  ]).superRefine((domain, context) => {
    if ((domain.state === "ready" || domain.state === "stale") && domain.totalCount !== undefined
      && (domain.totalCount < domain.items.length || domain.truncated !== (domain.totalCount > domain.items.length))) {
      context.addIssue({ code: "custom", message: "List count and truncation disagree.", path: ["totalCount"] });
    }
  });
}

export const daozaiWorkItemSchema = z.object({
  target: daozaiTargetSchema, source: daozaiSourceSchema, title, rawStatus: title,
  displayStatus: z.enum(["idle", "queued", "running", "waiting", "completed", "failed", "cancelled", "unknown"]),
  summary: preview, startedAt: instant.optional(), updatedAt: instant,
  execution: daozaiExecutionSchema, capabilities: actionCapabilities,
}).strict().superRefine((item, context) => {
  const expectedSource = item.target.kind === "bot-thread" ? "bot" : item.target.kind === "group-thread" ? "group" : item.target.kind;
  if (item.source !== expectedSource) context.addIssue({ code: "custom", message: "Work source and target kind disagree." });
  if (item.target.kind === "herdr" && !item.execution.executionToken && item.capabilities.some((capability) => capability !== "open")) {
    context.addIssue({ code: "custom", message: "Herdr without an execution token can only advertise open." });
  }
});
export type DaozaiWorkItem = z.infer<typeof daozaiWorkItemSchema>;

export const daozaiPendingRequestSchema = z.object({
  requestId: identifier.optional(), approvalId: identifier.optional(), revision: integer.optional(), executionToken: opaqueRef.optional(),
  state: z.literal("pending"), authoritative: z.literal(true),
}).strict().refine((request) => Boolean(request.requestId || request.approvalId), "An authoritative request identifier is required.");

export const daozaiNeedsYouItemSchema = z.object({
  id: identifier, source: daozaiSourceSchema, target: daozaiTargetSchema,
  kind: z.enum(["approval", "question", "sign-in", "secret", "complex-review"]), title, summary: preview,
  createdAt: instant, expiresAt: instant.optional(), request: daozaiPendingRequestSchema,
  actions: actionCapabilities,
  answer: z.object({
    format: z.enum(["text", "single-choice", "multiple-choice"]),
    options: z.array(z.object({ id: identifier, label: title }).strict()).max(DAOZAI_LIMITS.listItems).optional(),
    maxCharacters: integer.max(DAOZAI_LIMITS.inputCharacters),
  }).strict().optional(),
}).strict().superRefine((item, context) => {
  if (["sign-in", "secret", "complex-review"].includes(item.kind) && (item.actions.some((action) => action !== "open") || item.answer)) {
    context.addIssue({ code: "custom", message: "Sensitive or complex requests can only open their authoritative interface." });
  }
  if (item.actions.includes("resolve") && (!item.request.approvalId || item.request.revision === undefined)) {
    context.addIssue({ code: "custom", message: "Resolving requires the pending approval identity and revision." });
  }
  if (item.actions.includes("submit-input") && (!item.request.requestId || item.request.revision === undefined)) {
    context.addIssue({ code: "custom", message: "Submitting input requires the pending request identity and revision." });
  }
});
export type DaozaiNeedsYouItem = z.infer<typeof daozaiNeedsYouItemSchema>;

export const daozaiRoutineItemSchema = z.object({
  target: daozaiRoutineTargetSchema, source: z.literal("routine"), title, summary: preview, enabled: z.boolean(),
  revision: integer, nextRunAt: instant.optional(), updatedAt: instant, execution: daozaiExecutionSchema, capabilities: actionCapabilities,
}).strict();
export const daozaiTaskItemSchema = z.object({
  target: daozaiTaskTargetSchema, source: z.enum(["task", "todo"]), title, summary: preview,
  status: z.enum(["open", "in-progress", "completed", "cancelled"]), revision: integer,
  itemId: identifier.optional(), updatedAt: instant, capabilities: actionCapabilities,
}).strict().refine((item) => item.source !== "todo" || (item.itemId !== undefined && item.target.taskId === item.itemId),
  "A todo projection requires its stable itemId as taskId.");
export const daozaiMusicItemSchema = z.object({
  source: z.enum(["eacbot", "system"]), revision: integer, title, artist: title.optional(),
  playback: z.enum(["playing", "paused", "stopped", "unknown"]), positionSeconds: z.number().finite().min(0),
  durationSeconds: z.number().finite().min(0).optional(), volume: z.number().finite().min(0).max(1),
  confirmed: z.boolean(), lyric: preview.optional(), updatedAt: instant,
  controls: uniqueList(z.enum(["play", "pause", "toggle", "next", "previous", "seek", "volume"])),
}).strict();
/** File references are opaque handles, never filesystem paths or attachment URLs. */
export const daozaiFileItemSchema = z.object({
  ref: opaqueRef, title, mediaType: z.string().min(1).max(120).regex(/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/), sizeBytes: integer, updatedAt: instant,
  expiresAt: instant.optional(), target: daozaiTargetSchema.optional(),
}).strict();
export const daozaiUsageItemSchema = z.object({
  source: daozaiSourceSchema, label: title, used: z.number().finite().min(0), limit: z.number().finite().min(0).optional(),
  unit: z.enum(["tokens", "requests", "seconds", "bytes", "currency"]), currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  observedAt: instant,
}).strict();
export const daozaiNotificationItemSchema = z.object({
  id: identifier, title, summary: preview, createdAt: instant, read: z.boolean(), target: daozaiTargetSchema.optional(),
}).strict();
export const daozaiFocusItemSchema = z.object({
  sessionId: identifier, itemId: identifier, revision: integer, title,
  status: z.enum(["idle", "running", "paused", "completed"]), durationSeconds: integer.max(86400),
  remainingSeconds: integer.max(86400), updatedAt: instant, target: daozaiTargetSchema.optional(),
}).strict().refine((focus) => focus.remainingSeconds <= focus.durationSeconds, "Remaining focus time exceeds its duration.");
export const daozaiTodoItemSchema = z.object({
  itemId: identifier, revision: integer, title, completed: z.boolean(), createdAt: instant, updatedAt: instant,
  target: daozaiTargetSchema.optional(),
}).strict();
export const daozaiCalendarItemSchema = z.object({
  uid: identifier, source: identifier, title, startsAt: instant, endsAt: instant,
}).strict();
export const daozaiDeviceSummarySchema = z.object({
  observedAt: instant, batteryPercent: z.number().finite().min(0).max(100).optional(),
  charging: z.boolean().optional(), cpuPercent: z.number().finite().min(0).max(100).optional(),
  memoryUsedBytes: integer.optional(), memoryTotalBytes: integer.optional(),
}).strict();

export const daozaiSourceStateSchema = z.object({
  source: daozaiSourceSchema, state: daozaiDomainStateSchema, observedAt: instant,
  error: daozaiErrorSchema.optional(),
}).strict().refine((source) => source.state !== "error" || source.error !== undefined, "An error state requires an explicit error.");
export const daozaiConnectionSchema = z.object({
  state: z.enum(["binding", "ready", "offline", "needs-auth", "stale"]), workspaceId: identifier,
  generation: integer, sequence: integer, observedAt: instant, label: title,
  sources: z.array(daozaiSourceStateSchema).max(DAOZAI_LIMITS.listItems)
    .refine((sources) => new Set(sources.map((source) => source.source)).size === sources.length, "Duplicate source state."),
}).strict();
export const daozaiSnapshotSchema = z.object({
  connection: daozaiConnectionSchema, capabilities,
  counts: z.object({ rootWorkCount: integer, runningExecutionCount: integer, needsDecisionCount: integer, unreadResultCount: integer }).strict(),
  work: domainSchema(daozaiWorkItemSchema), needsYou: domainSchema(daozaiNeedsYouItemSchema),
  routines: domainSchema(daozaiRoutineItemSchema), tasks: domainSchema(daozaiTaskItemSchema),
  music: domainSchema(daozaiMusicItemSchema, 2), files: domainSchema(daozaiFileItemSchema),
  usage: domainSchema(daozaiUsageItemSchema), notifications: domainSchema(daozaiNotificationItemSchema),
  focus: domainSchema(daozaiFocusItemSchema, 1),
}).strict().superRefine((snapshot, context) => {
  if (new Set(snapshot.music.items.map((music) => music.source)).size !== snapshot.music.items.length) {
    context.addIssue({ code: "custom", message: "Duplicate music source.", path: ["music", "items"] });
  }
  for (const name of ["work", "routines", "tasks"] as const) {
    const targets = snapshot[name].items.map((item) => canonicalJson(item.target));
    if (new Set(targets).size !== targets.length) context.addIssue({ code: "custom", message: "Duplicate target.", path: [name, "items"] });
  }
  for (const [name, keys] of [
    ["needsYou", snapshot.needsYou.items.map((item) => item.id)],
    ["files", snapshot.files.items.map((item) => item.ref)],
    ["notifications", snapshot.notifications.items.map((item) => item.id)],
  ] as const) {
    if (new Set(keys).size !== keys.length) context.addIssue({ code: "custom", message: "Duplicate item identity.", path: [name, "items"] });
  }
});
export type DaozaiSnapshot = z.infer<typeof daozaiSnapshotSchema>;

const envelope = { protocol: z.literal(DAOZAI_PROTOCOL), id: identifier };
const scope = { workspaceId: identifier, generation: integer, sequence: integer };
export const daozaiBuildIdentitySchema = z.object({
  name: z.enum(["eacbot", "daozai"]), version: z.string().min(1).max(64).regex(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/), revision: opaqueRef,
  target: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/).optional(),
}).strict();
export const daozaiHelloSchema = z.object({
  ...envelope, type: z.literal("hello"), build: daozaiBuildIdentitySchema, capabilities,
}).strict();
export const daozaiReadySchema = z.object({
  ...envelope, type: z.literal("ready"), replyTo: identifier, build: daozaiBuildIdentitySchema, capabilities,
}).strict();
export const daozaiWorkspaceResetSchema = z.object({
  ...envelope, ...scope, type: z.literal("workspace.reset"), sequence: z.literal(0),
  reason: z.enum(["switched", "disconnected", "signed-out", "disabled", "rebind"]), at: instant,
}).strict();
export const daozaiWorkspaceSnapshotSchema = z.object({
  ...envelope, ...scope, type: z.literal("workspace.snapshot"), sequence: integer.min(1), snapshot: daozaiSnapshotSchema,
}).strict().superRefine((message, context) => {
  const connection = message.snapshot.connection;
  if (connection.workspaceId !== message.workspaceId || connection.generation !== message.generation || connection.sequence !== message.sequence) {
    context.addIssue({ code: "custom", message: "Snapshot connection must match its envelope.", path: ["snapshot", "connection"] });
  }
});

export const daozaiPreconditionsSchema = z.object({
  expectedExecution: expectedExecution.optional(), expectedRevision: integer.optional(), requestId: identifier.optional(),
}).strict();
const actionBase = {
  ...envelope, ...scope, type: z.literal("action.request"), actionId: identifier,
  target: daozaiTargetSchema, preconditions: daozaiPreconditionsSchema,
};
const executionPreconditions = daozaiPreconditionsSchema.extend({ expectedExecution });
const revisionPreconditions = daozaiPreconditionsSchema.extend({ expectedRevision: integer });
const musicControlSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.enum(["play", "pause", "toggle", "next", "previous"]) }).strict(),
  z.object({ operation: z.literal("seek"), value: z.number().finite().min(0) }).strict(),
  z.object({ operation: z.literal("volume"), value: z.number().finite().min(0).max(1) }).strict(),
]);
export const daozaiActionRequestSchema = z.discriminatedUnion("operation", [
  z.object({ ...actionBase, operation: z.literal("open") }).strict(),
  z.object({ ...actionBase, operation: z.literal("stop"), preconditions: executionPreconditions }).strict(),
  z.object({
    ...actionBase, operation: z.literal("resolve"), preconditions: revisionPreconditions, approvalId: identifier,
    decision: z.enum(["allow-once", "deny", "answer"]), answer: input.optional(),
  }).strict().refine((action) => action.decision === "answer" ? action.answer !== undefined : action.answer === undefined,
    "Only an answer decision carries an answer."),
  z.object({
    ...actionBase, operation: z.literal("submit-input"), preconditions: revisionPreconditions, requestId: identifier, text: input,
  }).strict(),
  z.object({ ...actionBase, operation: z.literal("continue") }).strict().refine(
    (action) => action.preconditions.expectedExecution !== undefined || action.preconditions.expectedRevision !== undefined,
    "Continuing requires an execution or revision precondition.",
  ),
  z.object({ ...actionBase, operation: z.literal("cancel"), preconditions: executionPreconditions }).strict(),
  z.object({
    ...actionBase, operation: z.literal("quick-ask"), mode: z.enum(["new", "continue", "queue"]), text: input,
    attachments: z.array(opaqueRef).max(DAOZAI_LIMITS.listItems).optional(),
  }).strict().refine((action) => action.mode !== "continue" || action.preconditions.expectedExecution !== undefined
    || action.preconditions.expectedRevision !== undefined, "Continuing input requires an execution or revision precondition."),
  z.object({
    ...actionBase, operation: z.literal("music-control"), source: z.enum(["eacbot", "system"]),
    preconditions: revisionPreconditions, control: musicControlSchema,
  }).strict(),
  z.object({
    ...actionBase, operation: z.literal("focus"), command: z.enum(["start", "pause", "reset", "status"]),
    sessionId: identifier.optional(), durationSeconds: integer.min(1).max(86400).optional(),
  }).strict().superRefine((action, context) => {
    if (action.command !== "status" && action.preconditions.expectedRevision === undefined) {
      context.addIssue({ code: "custom", message: "Focus writes require expectedRevision." });
    }
    if (action.command === "start" ? action.durationSeconds === undefined : action.durationSeconds !== undefined) {
      context.addIssue({ code: "custom", message: "Only start requires durationSeconds." });
    }
    if (["pause", "reset"].includes(action.command) && !action.sessionId) {
      context.addIssue({ code: "custom", message: "An existing focus session is required." });
    }
  }),
  z.object({
    ...actionBase, operation: z.literal("todo"), command: z.enum(["add", "complete", "list"]),
    itemId: identifier.optional(), text: title.optional(),
  }).strict().superRefine((action, context) => {
    if (action.command === "complete" && (!action.itemId || action.preconditions.expectedRevision === undefined)) {
      context.addIssue({ code: "custom", message: "Completing an existing todo requires itemId and expectedRevision." });
    }
    if (action.command === "add" ? !action.text : action.text !== undefined) {
      context.addIssue({ code: "custom", message: "Only add requires text." });
    }
    if (action.command !== "complete" && action.itemId !== undefined) {
      context.addIssue({ code: "custom", message: "Only complete names an existing item." });
    }
  }),
  z.object({ ...actionBase, operation: z.literal("file-handoff"), refs: z.array(opaqueRef).min(1).max(DAOZAI_LIMITS.listItems) }).strict(),
]);
export type DaozaiActionRequest = z.infer<typeof daozaiActionRequestSchema>;

export const daozaiReceiptSchema = z.object({ receiptId: identifier, itemId: identifier, revision: integer, at: instant }).strict();
export type DaozaiReceipt = z.infer<typeof daozaiReceiptSchema>;
export const daozaiActionResultSchema = z.object({
  ...envelope, ...scope, type: z.literal("action.result"), actionId: identifier,
  status: z.enum(["accepted", "queued", "completed", "failed", "unknown", "rejected"]),
  resultRef: opaqueRef.optional(), message: preview.optional(), retryable: z.boolean().optional(),
  receipt: daozaiReceiptSchema.optional(), error: daozaiErrorSchema.optional(),
}).strict().superRefine((result, context) => {
  if (["failed", "unknown", "rejected"].includes(result.status) && !result.error) {
    context.addIssue({ code: "custom", message: "A negative result requires an explicit error." });
  }
  if (result.status === "unknown" && (result.retryable !== false || result.error?.code !== "result_unknown")) {
    context.addIssue({ code: "custom", message: "An unknown result is never automatically retryable." });
  }
});
export type DaozaiActionResult = z.infer<typeof daozaiActionResultSchema>;

const localBase = { ...envelope, ...scope, type: z.literal("local.request"), requestId: identifier };
export const daozaiLocalRequestSchema = z.discriminatedUnion("operation", [
  z.object({ ...localBase, operation: z.literal("todo.list") }).strict(),
  z.object({ ...localBase, operation: z.literal("todo.add"), title, target: daozaiTargetSchema.optional() }).strict(),
  z.object({ ...localBase, operation: z.literal("todo.complete"), itemId: identifier, expectedRevision: integer }).strict(),
  z.object({ ...localBase, operation: z.literal("calendar.list"), from: instant, to: instant }).strict()
    .refine((request) => Date.parse(request.from) <= Date.parse(request.to), "Calendar range is reversed."),
  z.object({ ...localBase, operation: z.literal("focus.status") }).strict(),
  z.object({
    ...localBase, operation: z.literal("focus.start"), expectedRevision: integer, title,
    durationSeconds: integer.min(1).max(86400), target: daozaiTargetSchema.optional(),
  }).strict(),
  z.object({ ...localBase, operation: z.literal("focus.pause"), sessionId: identifier, expectedRevision: integer }).strict(),
  z.object({ ...localBase, operation: z.literal("focus.reset"), sessionId: identifier, expectedRevision: integer }).strict(),
  z.object({ ...localBase, operation: z.literal("device.summary") }).strict(),
  z.object({ ...localBase, operation: z.literal("shelf.list-shared") }).strict(),
]);
export type DaozaiLocalRequest = z.infer<typeof daozaiLocalRequestSchema>;

function localOutcome<Schema extends z.ZodType>(data: Schema) {
  return z.discriminatedUnion("status", [
    z.object({ status: z.literal("completed"), data }).strict(),
    z.object({ status: z.literal("failed"), error: daozaiErrorSchema }).strict(),
    z.object({ status: z.literal("rejected"), error: daozaiErrorSchema }).strict(),
    z.object({ status: z.literal("unknown"), error: daozaiErrorSchema }).strict()
      .refine((result) => result.error.code === "result_unknown", "Unknown results require result_unknown."),
  ]);
}

const localResultBase = { ...envelope, ...scope, type: z.literal("local.result"), requestId: identifier };
const focusWriteResult = localOutcome(z.object({ item: daozaiFocusItemSchema, receipt: daozaiReceiptSchema }).strict()
  .refine((data) => data.item.itemId === data.receipt.itemId && data.item.revision === data.receipt.revision, "Receipt does not match the focus item."));
const todoWriteResult = localOutcome(z.object({ item: daozaiTodoItemSchema, receipt: daozaiReceiptSchema }).strict()
  .refine((data) => data.item.itemId === data.receipt.itemId && data.item.revision === data.receipt.revision, "Receipt does not match the todo item."));
export const daozaiLocalResultSchema = z.discriminatedUnion("operation", [
  z.object({ ...localResultBase, operation: z.literal("todo.list"), outcome: localOutcome(domainSchema(daozaiTodoItemSchema)) }).strict(),
  z.object({ ...localResultBase, operation: z.literal("todo.add"), outcome: todoWriteResult }).strict(),
  z.object({ ...localResultBase, operation: z.literal("todo.complete"), outcome: todoWriteResult }).strict(),
  z.object({ ...localResultBase, operation: z.literal("calendar.list"), outcome: localOutcome(domainSchema(daozaiCalendarItemSchema)) }).strict(),
  z.object({ ...localResultBase, operation: z.literal("focus.status"), outcome: localOutcome(domainSchema(daozaiFocusItemSchema, 1)) }).strict(),
  z.object({ ...localResultBase, operation: z.literal("focus.start"), outcome: focusWriteResult }).strict(),
  z.object({ ...localResultBase, operation: z.literal("focus.pause"), outcome: focusWriteResult }).strict(),
  z.object({ ...localResultBase, operation: z.literal("focus.reset"), outcome: focusWriteResult }).strict(),
  z.object({ ...localResultBase, operation: z.literal("device.summary"), outcome: localOutcome(domainSchema(daozaiDeviceSummarySchema, 1)) }).strict(),
  z.object({ ...localResultBase, operation: z.literal("shelf.list-shared"), outcome: localOutcome(domainSchema(daozaiFileItemSchema)) }).strict(),
]);
export type DaozaiLocalResult = z.infer<typeof daozaiLocalResultSchema>;

export const daozaiNativeEventSchema = z.object({
  ...envelope, ...scope, type: z.literal("native.event"),
  event: z.object({
    kind: z.enum(["focus.completed", "todo.completed"]), eventId: identifier, at: instant,
    sessionId: identifier, itemId: identifier, target: daozaiTargetSchema.optional(),
  }).strict(),
}).strict();
export type DaozaiNativeEvent = z.infer<typeof daozaiNativeEventSchema>;
export const daozaiPingSchema = z.object({ ...envelope, type: z.literal("ping"), at: instant }).strict();
export const daozaiPongSchema = z.object({ ...envelope, type: z.literal("pong"), replyTo: identifier, at: instant }).strict();
export const daozaiShutdownSchema = z.object({
  ...envelope, type: z.literal("shutdown"), reason: z.enum(["quit", "disabled", "upgrade", "incompatible", "host-unavailable"]),
}).strict();
export const DAOZAI_MESSAGE_TYPES = [
  "hello", "ready", "workspace.reset", "workspace.snapshot", "action.request", "action.result", "local.request", "local.result",
  "native.event", "ping", "pong", "shutdown",
] as const;
export const daozaiMessageSchema = z.discriminatedUnion("type", [
  daozaiHelloSchema, daozaiReadySchema, daozaiWorkspaceResetSchema, daozaiWorkspaceSnapshotSchema,
  daozaiActionRequestSchema, daozaiActionResultSchema, daozaiLocalRequestSchema, daozaiLocalResultSchema,
  daozaiNativeEventSchema, daozaiPingSchema, daozaiPongSchema, daozaiShutdownSchema,
]);
export type DaozaiMessage = z.infer<typeof daozaiMessageSchema>;
export type DaozaiParseResult = { ok: true; message: DaozaiMessage } | { ok: false; error: DaozaiError };

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const headerSchema = z.object({ protocol: z.number(), type: z.string() }).passthrough();

/** The byte budget applies before UTF-8 decoding and JSON parsing; errors never echo an inbound payload. */
export function parseDaozaiFrame(frame: Uint8Array | string): DaozaiParseResult {
  const byteLength = typeof frame === "string" ? utf8Encoder.encode(frame).byteLength : frame.byteLength;
  if (byteLength > DAOZAI_LIMITS.frameBytes) return refusal("frame_too_large", "The frame exceeds the UTF-8 byte budget.");
  let value: unknown;
  try {
    value = JSON.parse(typeof frame === "string" ? frame : utf8Decoder.decode(frame));
  } catch {
    return refusal("invalid_json", "The frame must contain valid UTF-8 JSON.");
  }
  const header = headerSchema.safeParse(value);
  if (!header.success) return refusal("invalid_schema", "The frame envelope is invalid.");
  if (header.data.protocol !== DAOZAI_PROTOCOL) return refusal("unknown_protocol", "The desktop protocol version is incompatible.");
  if (!DAOZAI_MESSAGE_TYPES.some((type) => type === header.data.type)) return refusal("unknown_type", "The message type is unsupported.");
  const result = daozaiMessageSchema.safeParse(value);
  return result.success ? { ok: true, message: result.data } : refusal("invalid_schema", "The message does not match the desktop contract.");
}

/** Returns one NDJSON frame without a delimiter. Callers append exactly one LF when writing the pipe. */
export function encodeDaozaiMessage(message: DaozaiMessage): string {
  const validated = daozaiMessageSchema.safeParse(message);
  if (!validated.success) throw new DaozaiProtocolError("invalid_schema", "The outbound message does not match the desktop contract.");
  const frame = JSON.stringify(validated.data);
  if (utf8Encoder.encode(frame).byteLength > DAOZAI_LIMITS.frameBytes) {
    throw new DaozaiProtocolError("frame_too_large", "The outbound frame exceeds the UTF-8 byte budget.");
  }
  return frame;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function daozaiTargetsEqual(left: DaozaiTarget, right: DaozaiTarget): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

/** Replaying one intent can reuse its cached result; reuse across an intent, workspace or generation is rejected. */
export function checkDaozaiActionDuplicate(action: DaozaiActionRequest, previous: readonly DaozaiActionRequest[]):
  { ok: true; replay: boolean } | { ok: false; error: DaozaiError } {
  const matches = previous.filter((prior) => prior.actionId === action.actionId);
  const intent = ({ id: _id, sequence: _sequence, ...business }: DaozaiActionRequest) => canonicalJson(business);
  if (matches.some((prior) => intent(prior) !== intent(action))) {
    return refusal("duplicate_action", "The actionId already belongs to a different intent or workspace generation.");
  }
  return { ok: true, replay: matches.length > 0 };
}

function matchesExecution(expected: DaozaiExecution, actual: DaozaiExecution | undefined): boolean {
  return actual !== undefined && Object.entries(expected).every(([key, value]) => key in actual && Reflect.get(actual, key) === value);
}

/** A projection preflight is not authorization: the source must atomically recheck identity, permission and execution. */
export function actionPreconditionMatches(action: DaozaiActionRequest, snapshot: DaozaiSnapshot): DaozaiCheck {
  const connection = snapshot.connection;
  if (action.workspaceId !== connection.workspaceId || action.generation !== connection.generation) {
    return refusal("stale_generation", "The action belongs to a different workspace generation.");
  }
  if (action.sequence > connection.sequence) return refusal("precondition_mismatch", "The action references an unseen snapshot.");
  const work = snapshot.work.items.find((item) => daozaiTargetsEqual(item.target, action.target));
  const routine = snapshot.routines.items.find((item) => daozaiTargetsEqual(item.target, action.target));
  const task = snapshot.tasks.items.find((item) => daozaiTargetsEqual(item.target, action.target));
  const decisions = snapshot.needsYou.items.filter((item) => daozaiTargetsEqual(item.target, action.target));
  const referenced = [...snapshot.files.items, ...snapshot.notifications.items, ...snapshot.focus.items]
    .some((item) => item.target && daozaiTargetsEqual(item.target, action.target));
  if (!work && !routine && !task && !decisions.length && !referenced) {
    return refusal("precondition_mismatch", "The exact target is absent from the current projection.");
  }
  if (!snapshot.capabilities.includes(action.operation)) return refusal("unsupported_capability", "The operation was not negotiated.");
  const preconditions = action.preconditions;
  const pending = decisions.find((item) => action.operation === "resolve" ? item.request.approvalId === action.approvalId
    : action.operation === "submit-input" && item.request.requestId === action.requestId);
  const execution = work?.execution ?? routine?.execution ?? (pending?.request.executionToken
    ? { executionToken: pending.request.executionToken, revision: pending.request.revision } : undefined);
  if (preconditions.expectedExecution && !matchesExecution(preconditions.expectedExecution, execution)) {
    return refusal("precondition_mismatch", "The execution has changed.");
  }
  if (action.operation === "open") {
    const revision = task?.revision ?? routine?.revision ?? execution?.revision ?? decisions[0]?.request.revision;
    return preconditions.expectedRevision !== undefined && preconditions.expectedRevision !== revision
      ? refusal("precondition_mismatch", "The target revision has changed.") : { ok: true };
  }
  if (connection.state !== "ready") return refusal("desktop_unavailable", "The workspace is not ready for writes.");
  if (action.target.kind === "herdr" && !work?.execution.executionToken) {
    return refusal("unsupported_capability", "Herdr permits only navigation without an execution token.");
  }
  if (action.target.kind === "herdr" && preconditions.expectedExecution?.executionToken !== execution?.executionToken) {
    return refusal("precondition_mismatch", "The Herdr execution token must be pinned.");
  }
  let revision = task?.revision ?? routine?.revision ?? execution?.revision;
  let source: DaozaiSource | undefined = work?.source ?? routine?.source ?? task?.source;
  let available = work?.capabilities ?? routine?.capabilities ?? task?.capabilities ?? [];
  let domainReady = work ? snapshot.work.state === "ready" : routine ? snapshot.routines.state === "ready" : snapshot.tasks.state === "ready";
  if (action.operation === "resolve" || action.operation === "submit-input") {
    const decision = decisions.find((item) => action.operation === "resolve"
      ? item.request.approvalId === action.approvalId : item.request.requestId === action.requestId);
    if (!decision || (decision.expiresAt && Date.parse(decision.expiresAt) <= Date.parse(connection.observedAt))) {
      return refusal("precondition_mismatch", "The authoritative pending request is absent or expired.");
    }
    if (action.operation === "resolve") {
      const allowed = (decision.kind === "question" && (action.decision === "answer" || action.decision === "deny"))
        || (decision.kind === "approval" && (action.decision === "allow-once" || action.decision === "deny"));
      if (!allowed) return refusal("precondition_mismatch", "The decision does not match this pending request kind.");
    }
    const answer = action.operation === "submit-input" ? action.text : action.answer;
    if (answer && decision.answer && Array.from(answer).length > decision.answer.maxCharacters) {
      return refusal("precondition_mismatch", "The answer exceeds this pending request's budget.");
    }
    if (preconditions.requestId && preconditions.requestId !== decision.request.requestId) {
      return refusal("precondition_mismatch", "The pending request identity has changed.");
    }
    if (decision.request.executionToken && preconditions.expectedExecution?.executionToken !== decision.request.executionToken) {
      return refusal("precondition_mismatch", "The pending request execution token must be pinned.");
    }
    revision = decision.request.revision;
    source = decision.source;
    available = decision.actions;
    domainReady = snapshot.needsYou.state === "ready";
  } else if (action.operation === "music-control") {
    const music = snapshot.music.items.find((item) => item.source === action.source);
    if (!music || !music.controls.includes(action.control.operation)) return refusal("unsupported_capability", "The music control is unavailable.");
    if (action.control.operation === "seek" && music.durationSeconds !== undefined && action.control.value > music.durationSeconds) {
      return refusal("precondition_mismatch", "The seek position exceeds the current track.");
    }
    revision = music.revision;
    source = action.source === "eacbot" ? "eacbot-music" : "system-music";
    available = ["music-control"];
    domainReady = snapshot.music.state === "ready";
  } else if (action.operation === "focus") {
    const focus = snapshot.focus.items[0];
    if (action.sessionId && action.sessionId !== focus?.sessionId) return refusal("precondition_mismatch", "The focus session has changed.");
    revision = focus?.revision ?? 0;
    source = "focus";
    available = ["focus"];
    domainReady = snapshot.focus.state === "ready" || ((action.command === "start" || action.command === "status") && snapshot.focus.state === "empty");
  } else if (action.operation === "todo") {
    if (action.command === "complete" && task?.itemId !== action.itemId) return refusal("precondition_mismatch", "The todo item has changed.");
    source = "todo";
    available = action.command === "complete" ? task?.capabilities ?? [] : ["todo"];
    domainReady = snapshot.tasks.state === "ready" || (action.command !== "complete" && snapshot.tasks.state === "empty");
  } else if (action.operation === "file-handoff") {
    if (snapshot.files.state !== "ready" || action.refs.some((ref) => !snapshot.files.items.some((file) => file.ref === ref
      && (!file.expiresAt || Date.parse(file.expiresAt) > Date.parse(connection.observedAt))))) {
      return refusal("precondition_mismatch", "A file handle is absent, expired or unavailable.");
    }
  }
  if (action.operation === "quick-ask" && action.attachments?.length && (snapshot.files.state !== "ready"
    || action.attachments.some((ref) => !snapshot.files.items.some((file) => file.ref === ref
      && (!file.expiresAt || Date.parse(file.expiresAt) > Date.parse(connection.observedAt)))))) {
    return refusal("precondition_mismatch", "An attachment handle is absent, expired or unavailable.");
  }
  if (preconditions.expectedRevision !== undefined && preconditions.expectedRevision !== revision) {
    return refusal("precondition_mismatch", "The authoritative revision has changed.");
  }
  const sourceState = connection.sources.find((item) => item.source === source)?.state;
  const canUseEmptySource = (action.operation === "todo" && action.command !== "complete")
    || (action.operation === "focus" && (action.command === "start" || action.command === "status"));
  if (!domainReady || !available.includes(action.operation) || !source || (sourceState !== "ready" && !(canUseEmptySource && sourceState === "empty"))) {
    return refusal("unsupported_capability", "The source does not currently permit this operation.");
  }
  return { ok: true };
}
