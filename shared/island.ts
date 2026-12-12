import { z } from "zod";
import { daozaiLocalOperationSchema, daozaiLocalRequestSchema, daozaiNativeEventSchema, type DaozaiLocalRequest } from "./daozai.ts";

/** A desktop grant is explicit for each bot and operation, independent of computer, terminal and file access. */
export const islandGrantSchema = z.object({
  workspaceId: z.string().min(1).max(200), generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  sequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  grants: z.array(z.object({ botId: z.string().min(1).max(200), operations: z.array(daozaiLocalOperationSchema).max(10) }).strict()).max(100),
}).strict();
export type IslandGrant = z.infer<typeof islandGrantSchema>;

/** Identity is supplied by the authenticated host, never by model arguments. */
export const islandTransportSchema = z.object({
  request: daozaiLocalRequestSchema,
  context: z.object({ environmentId: z.string().uuid(), desktopId: z.string().uuid(), person: z.string().min(1).max(200), botId: z.string().min(1).max(200) }).strict(),
}).strict();
export type IslandTransport = z.infer<typeof islandTransportSchema>;
export const islandNativeEventSchema = daozaiNativeEventSchema;
/** Native event delivery and deduplication expire after 24 hours; expired events never become tool calls. */
export const ISLAND_EVENT_RETENTION_MS = 24 * 60 * 60_000;
export const ISLAND_REQUEST_RETENTION_MS = 24 * 60 * 60_000;

export function islandGrantAllows(grant: IslandGrant | undefined, request: DaozaiLocalRequest, botId: string): boolean {
  return Boolean(grant && grant.workspaceId === request.workspaceId && grant.generation === request.generation
    && request.sequence <= grant.sequence && grant.grants.some(entry => entry.botId === botId && entry.operations.includes(request.operation)));
}
