import type { MissionLogEntry, MissionResumePage } from "../../packages/contracts/events.ts";
import type { MissionPort } from "./ports.ts";

function page(mode: MissionResumePage["mode"], events: MissionLogEntry[], since: number, hasMore = false): MissionResumePage {
  return { mode, events, nextSeq: events.at(-1)?.seq ?? since, hasMore };
}

export function resumeMission(port: MissionPort, id: string, since: number, anchor: string | null): MissionResumePage {
  if (since > 0 && anchor) {
    const [checkpoint, ...events] = port.events(id, { sinceSeq: since - 1, limit: 130 });
    if (checkpoint?.seq === since && checkpoint.eventId === anchor && events.length <= 128) {
      const delta = page("delta", events, since);
      if (Buffer.byteLength(JSON.stringify(delta)) <= 1024 * 1024) return delta;
    }
  }
  const events = port.events(id, { limit: 501 });
  return page("snapshot", events.slice(0, 500), 0, events.length > 500);
}
