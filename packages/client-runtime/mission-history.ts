import type { MissionLogEntry, MissionResumePage } from "../contracts/events";
import { apiClient } from "./http";
import { subscribeLiveEvents } from "./supervisor";

export interface HistorySnapshot {
  readonly events: readonly MissionLogEntry[];
  readonly nextSeq: number;
}

export function watchMissionHistory(id: string, publish: (value: HistorySnapshot | null) => void, fail: (error: unknown) => void) {
  const path = `/missions/${encodeURIComponent(id)}/history`;
  let current: HistorySnapshot | undefined;
  let pending: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let active = false;

  function reset() {
    active = false;
    pending?.abort();
    pending = undefined;
    clearTimeout(timer);
    timer = undefined;
    dirty = false;
    current = undefined;
  }

  function refresh(delay = 16) {
    if (!active || timer !== undefined) return;
    if (pending) {
      dirty = true;
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      void read();
    }, delay);
  }

  async function read() {
    const controller = new AbortController();
    pending = controller;
    const { signal } = controller;
    try {
      const anchor = current?.events.at(-1);
      const client = apiClient();
      const page = await client.request<MissionResumePage>(path, {
        signal, query: { resume: 1, since: anchor?.seq, anchor: anchor?.eventId },
      });
      if (signal.aborted) return;
      const events = page.mode === "delta" && current ? [...current.events, ...page.events] : [...page.events];
      let nextSeq = page.nextSeq;
      let more = page.hasMore;
      while (more) {
        const part = await client.request<HistorySnapshot>(path, { signal, query: { since: nextSeq, limit: 500 } });
        if (signal.aborted) return;
        if (!part.events.length) break;
        if (part.nextSeq <= nextSeq) throw new Error("历史记录游标未前进");
        events.push(...part.events);
        nextSeq = part.nextSeq;
        more = part.events.length === 500;
      }
      current = { events, nextSeq };
      publish(current);
    } catch (error) {
      if (!signal.aborted) fail(error);
    } finally {
      if (pending === controller) {
        pending = undefined;
        if (dirty) {
          dirty = false;
          refresh();
        }
      }
    }
  }

  const release = subscribeLiveEvents({
    checkpoint: () => ({ missionId: id, since: current?.nextSeq ?? 0, anchor: current?.events.at(-1)?.eventId }),
    onHistory({ missionId, since, anchor, page }) {
      if (!active || missionId !== id) return;
      if (page.hasMore || pending || (page.mode === "delta" &&
        (since !== current?.nextSeq || anchor !== current.events.at(-1)?.eventId))) {
        refresh();
        return;
      }
      clearTimeout(timer);
      timer = undefined;
      const events = page.mode === "delta" && current ? [...current.events, ...page.events] : page.events;
      current = { nextSeq: page.nextSeq, events };
      publish(current);
    },
    onSession(connected) {
      reset();
      active = connected;
      publish(null);
      refresh();
    },
    onStatus(status) { if (status === "open") refresh(); },
    onResync: () => refresh(),
    onEvent(event) { if (event.missionId === id || (!event.missionId && event.kind === "mission.updated")) refresh(100); },
  });
  return { refresh, close() { reset(); release(); } };
}
