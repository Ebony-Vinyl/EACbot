import { createHash } from "node:crypto";
import {
  normalizeConnectorScopes,
  connectorAccessDecision,
} from "../../shared/connector-scopes.ts";

export const reads = {
  mail: ["gmail", "GMAIL_FETCH_EMAILS"],
  calendar: ["googlecalendar", "GOOGLECALENDAR_EVENTS_LIST"],
} as const;
export type Source = keyof typeof reads | "runs";
export function archiveReads(bot: Record<string, unknown>) {
  const scopes = normalizeConnectorScopes(bot.connectorScopes);
  const grants = bot.connectorTools;
  const names: string[] = [];
  if (
    bot.composio !== false &&
    scopes &&
    grants &&
    typeof grants === "object"
  ) {
    for (const [app, slug] of Object.values(reads)) {
      const tools = (grants as Record<string, { tools?: unknown }>)[app]?.tools;
      if (
        (tools === "*" || (Array.isArray(tools) && tools.includes(slug))) &&
        connectorAccessDecision(scopes, [{ slug }], ["gmail", "googlecalendar"])
          .ok
      )
        names.push(slug);
    }
  }
  return {
    names,
    digest: createHash("sha256")
      .update(JSON.stringify([bot.composio, bot.connectorScopes, grants]))
      .digest("hex"),
  };
}

export interface BoundReads {
  verified(bot: string, tool: string, digest: string): boolean;
  read(
    bot: string,
    tool: (typeof reads)[keyof typeof reads][1],
    digest: string,
    args: Record<string, unknown>,
  ): Promise<readonly { id: string; text: string }[]>;
}
export function readArgs(
  source: keyof typeof reads,
  since: number,
  now: number,
) {
  return source === "mail"
    ? {
        user_id: "me",
        query:
          "in:inbox after:" +
          Math.floor(since / 1000) +
          " -category:promotions -category:social",
        max_results: 50,
        include_payload: false,
        verbose: false,
      }
    : {
        calendarId: "primary",
        timeMin: new Date(now).toISOString(),
        timeMax: new Date(now + 24 * 3600000).toISOString(),
        singleEvents: true,
        orderBy: "startTime",
        maxResults: 100,
        showDeleted: false,
      };
}
