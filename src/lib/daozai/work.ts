import { crossBotAttentionThreads } from "@/components/SidebarBotActivity";
import { roomThreadSpeakerId } from "@/lib/room-threads";
import type { AppState } from "@/state/store";
import { turnLive } from "@/state/turn-status";
import type { DaozaiSnapshot, DaozaiWorkItem } from "../../../shared/daozai";
import { boundedList, daozaiWorkItemSchema, truncateText } from "../../../shared/daozai";

export function safeDaozaiText(value: string, limit = 600): string {
  return truncateText(value.replace(/(?:https?|file|data|blob):\S+/giu, "[private]")
    .replace(/(?:[A-Z]:[\\/]|\\\\)[^\s]+|(?:^|\s)\/(?:[^\s/]+\/)*[^\s]*/giu, " [private]")
    .replace(/\b(?:secret|password|cookie|token|api[_-]?key|authorization)\s*[:=]\s*\S+/giu, "[private]"), limit);
}

export function workDomain(items: readonly DaozaiWorkItem[], stale = false): DaozaiSnapshot["work"] {
  const unique = new Map(items.map(item => [JSON.stringify(item.target), item]));
  const values = [...unique.values()];
  return stale ? { state: "stale", ...boundedList(values) } : values.length ? { state: "ready", ...boundedList(values) } : { state: "empty", items: [] };
}

export function projectBotWork(state: Pick<AppState, "bots" | "groups" | "pendingQueued">, observedAt: string): DaozaiWorkItem[] {
  const entries = crossBotAttentionThreads(state.bots, state.pendingQueued, undefined, state.groups);
  const items: DaozaiWorkItem[] = [];
  for (const entry of entries) {
    const task = entry.task;
    const live = turnLive(task.threadId);
    const speakerBotId = entry.kind === "group" ? roomThreadSpeakerId(state.groups.find(group => group.id === entry.groupId)!, task.threadId) : undefined;
    const target = entry.kind === "bot" ? { kind: "bot-thread", botId: entry.botId, threadId: task.threadId }
      : { kind: "group-thread", groupId: entry.groupId, threadId: task.threadId, ...(speakerBotId ? { speakerBotId } : {}) };
    const running = !live.ended && Boolean(task.busy || task.activity === "working" || live.turnId);
    const status = task.activity === "waiting-on-you" || task.waitingForTeammates ? "waiting" : running ? "running" : task.queued ? "queued" : live.ended ? "completed" : "idle";
    const parsed = daozaiWorkItemSchema.safeParse({ target, source: entry.kind === "bot" ? "bot" : "group",
      title: safeDaozaiText(task.title || (entry.kind === "bot" ? entry.botName : entry.groupName), 160), rawStatus: status,
      displayStatus: status, summary: "", updatedAt: observedAt,
      ...(task.turnStartedAt ? { startedAt: new Date(task.turnStartedAt).toISOString() } : {}),
      execution: live.turnId ? { turnId: live.turnId } : {},
      capabilities: ["open", ...(!running ? ["quick-ask"] : []), ...(running && live.turnId && entry.kind === "bot" ? ["stop"] : [])],
    });
    if (parsed.success) items.push(parsed.data);
  }
  return [...new Map(items.map(item => [JSON.stringify(item.target), item])).values()];
}
