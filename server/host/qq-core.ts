import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Connection } from "../../packages/core-gateway/host.ts";
import type { PlatformRoute } from "../plugins/platform-accounts.ts";
import type {
  PlatformInboundDeps,
  PlatformDelivery,
} from "./platform-inbound.ts";

type Delivered = Extract<PlatformRoute, { action: "delivered" }>;
export function qqBridge(connect: () => Promise<Connection>) {
  const busy = new Set<string>();
  const deliver = async (
    deps: PlatformInboundDeps,
    route: Delivered,
    raw: unknown,
    speak: (bot: string, thread: string, text: string) => { speak: boolean },
  ): Promise<PlatformDelivery> => {
    const { event, botId, audienceId, principal } = route;
    const threadId = createHash("sha256")
      .update(JSON.stringify([botId, event.accountId, audienceId]))
      .digest("hex");
    const seen = () => deps.accounts.markSeen(event.accountId, event.eventId);
    if (!route.known) {
      seen();
      return {
        status: 200,
        body: {
          route: { action: "ignored", reason: "unregistered-sender", event },
        },
      };
    }
    if (busy.has(threadId))
      return {
        status: 409,
        body: {
          route,
          threadId,
          error: "QQ 会话正在回复",
          code: "thread_busy",
        },
      };
    if (!speak(botId, threadId, event.text!).speak) {
      seen();
      return { status: 200, body: { route, threadId, silent: true } };
    }
    const current = () => {
      const now = deps.accounts.resolveInbound(raw, {
        remember: false,
        ignoreDuplicate: true,
      });
      return (
        now.action === "delivered" &&
        now.known &&
        now.botId === botId &&
        now.audienceId === audienceId &&
        JSON.stringify(now.principal) === JSON.stringify(principal)
      );
    };
    busy.add(threadId);
    try {
      const conn = await connect();
      const request = async (suffix: string, payload?: object) => {
        const response = await fetch(conn.baseUrl + "/qq/inbound" + suffix, {
          redirect: "error",
          signal: AbortSignal.timeout(15000),
          headers: {
            Authorization: "Bearer " + conn.token,
            "Content-Type": "application/json",
          },
          ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}),
        });
        if (!response.ok) throw Error("QQ 接管不可用");
        return (await response.json()) as {
          receipt?: string;
          done?: boolean;
          text?: string;
        };
      };
      if (!current()) {
        busy.delete(threadId);
        return { status: 200, body: { route } };
      }
      const result = await request("", {
        account: event.accountId,
        event: event.eventId,
        bot: botId,
        audience: audienceId,
        kind: event.conversation.kind,
        role: principal.kind === "owner" ? "owner" : "member",
        sender: event.sender.id,
        text: event.text,
      });
      seen();
      async function settle() {
        let reply = result;
        for (let n = 0; !reply.done && n < 1800; n++) {
          if (!result.receipt || !/^[a-f0-9]{64}$/.test(result.receipt)) return;
          await delay(1000, undefined, { ref: false });
          reply = await request("/" + result.receipt);
        }
        if (reply.done && reply.text?.trim() && current())
          deps.outbox.append({
            accountId: event.accountId,
            conversationId: event.conversation.id,
            conversationKind: event.conversation.kind,
            text: reply.text,
            replyToEventId: event.eventId,
            threadId,
          });
      }
      void settle()
        .catch(() => console.warn("QQ 回复未确认，请在 EACbot 查看"))
        .finally(() => busy.delete(threadId));
      return { status: 202, body: { route, threadId, accepted: true } };
    } catch {
      busy.delete(threadId);
      return {
        status: 500,
        body: { error: "QQ 接管不可用", code: "internal" },
      };
    }
  };
  return Object.assign(deliver, { pending: () => busy.size });
}
