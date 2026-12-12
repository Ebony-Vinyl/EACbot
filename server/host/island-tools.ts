import { randomUUID } from "node:crypto";
import { z } from "zod";
import { daozaiLocalRequestSchema } from "../../shared/daozai.ts";
import { allowsTool } from "../../shared/tool-scope.ts";
import type { ActionResult } from "../../shared/plugins/rpc.ts";
import type { SharedComputers } from "../shared-computers.ts";

const identifier = z.string().min(1).max(200).refine(value => Array.from(value).every(character => character.trim() !== "" && character.codePointAt(0)! > 31 && character.codePointAt(0) !== 127));
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const common = { desktopRef: z.string().uuid(), requestId: identifier };
const title = z.string().min(1).refine(value => Array.from(value).length <= 160);
const tools = [
  { name: "island_todo_list", operation: "todo.list", args: z.object(common).strict() },
  { name: "island_todo_add", operation: "todo.add", args: z.object({ ...common, title }).strict() },
  { name: "island_todo_complete", operation: "todo.complete", args: z.object({ ...common, itemId: identifier, expectedRevision: revision }).strict() },
  { name: "island_focus_status", operation: "focus.status", args: z.object(common).strict() },
  { name: "island_focus_start", operation: "focus.start", args: z.object({ ...common, title, expectedRevision: revision, durationSeconds: z.number().int().min(1).max(86400) }).strict() },
  { name: "island_focus_pause", operation: "focus.pause", args: z.object({ ...common, sessionId: identifier, expectedRevision: revision }).strict() },
  { name: "island_focus_reset", operation: "focus.reset", args: z.object({ ...common, sessionId: identifier, expectedRevision: revision }).strict() },
  { name: "island_device_summary", operation: "device.summary", args: z.object(common).strict() },
  { name: "island_shelf_list_shared", operation: "shelf.list-shared", args: z.object(common).strict() },
] as const;

/** A plugins MCP capability is turn scoped. Desktop grants are checked separately for every operation. */
export type IslandToolCapability = { botId: string; threadId: string; generation: string };
type ToolResponse = { content: Array<{ type: "text"; text: string }>; isError: boolean };
const response = (result: ActionResult): ToolResponse => ({ content: [{ type: "text", text: JSON.stringify(result) }], isError: result.status !== "succeeded" });
const unavailable = () => response({ status: "failed", code: "desktop_unavailable", message: "Desktop island is unavailable or not granted.", retryable: true });

export function createIslandTools(deps: {
  computers: SharedComputers;
  environmentId: string;
  principal: (capability: IslandToolCapability) => string | null;
  toolScope: (botId: string) => unknown;
  enabled: () => boolean;
}) {
  const desktops = (capability: IslandToolCapability) => deps.enabled()
    ? deps.computers.islandDesktops(deps.principal(capability), capability.botId, deps.environmentId) : [];
  const permitted = (name: string, botId: string) => allowsTool(deps.toolScope(botId), { kind: "mcp", server: "eac-plugins", name });
  return {
    hasTools(capability: IslandToolCapability) { return this.listing(capability).length > 0; },
    listing(capability: IslandToolCapability) {
      const available = desktops(capability);
      return tools.filter(tool => permitted(tool.name, capability.botId) && available.some(desktop => desktop.grants.some(grant => grant.botId === capability.botId && grant.operations.includes(tool.operation))))
        .map(tool => ({ name: tool.name,
          description: `Desktop island ${tool.operation}. Explicit local grant required. Receipts are retained for 24 hours. Use the same requestId only for the same intent; inspect state after an unknown result. Available desktopRef: ${available.filter(desktop => desktop.grants.some(grant => grant.botId === capability.botId && grant.operations.includes(tool.operation))).map(desktop => desktop.desktopRef).join(", ")}.`,
          inputSchema: z.toJSONSchema(tool.args, { unrepresentable: "any" }),
        }));
    },
    owns(name: unknown) { return typeof name === "string" && name.startsWith("island_"); },
    async handle(body: unknown, capability: IslandToolCapability, assertActive: () => void): Promise<ToolResponse> {
      assertActive();
      const call = body as { params?: { name?: unknown; arguments?: unknown } } | null;
      const tool = tools.find(candidate => candidate.name === call?.params?.name);
      if (!tool || !permitted(tool.name, capability.botId)) return response({ status: "failed", code: "tool_scope", message: "This bot cannot call the requested island tool.", retryable: false });
      const parsed = tool.args.safeParse(call?.params?.arguments);
      if (!parsed.success) return response({ status: "failed", code: "invalid_schema", message: "Invalid island tool arguments.", retryable: false });
      const { desktopRef, ...args } = parsed.data;
      const desktop = desktops(capability).find(candidate => candidate.desktopRef === desktopRef);
      if (!desktop) return unavailable();
      const parsedRequest = daozaiLocalRequestSchema.safeParse({ protocol: 1, type: "local.request", id: randomUUID(), workspaceId: desktop.workspaceId,
        generation: desktop.generation, sequence: desktop.sequence, operation: tool.operation, ...args,
        ...(["todo.add", "focus.start"].includes(tool.operation) ? { target: { kind: "bot-thread", botId: capability.botId, threadId: capability.threadId } } : {}),
      });
      if (!parsedRequest.success) return response({ status: "failed", code: "invalid_schema", message: "Invalid island tool arguments.", retryable: false });
      const request = parsedRequest.data;
      const result = await deps.computers.requestIsland(desktopRef, request, { person: deps.principal(capability), botId: capability.botId, environmentId: deps.environmentId }, () => {
        try { assertActive(); return deps.enabled() && permitted(tool.name, capability.botId); } catch { return false; }
      });
      assertActive();
      if (result.outcome.status === "completed") return response({ status: "succeeded", value: result });
      if (result.outcome.status === "unknown") return response({ status: "indeterminate", operationId: request.requestId, verification: "unavailable" });
      return response({ status: "failed", code: result.outcome.error.code, message: result.outcome.error.message, retryable: result.outcome.error.code === "desktop_unavailable" });
    },
  };
}
