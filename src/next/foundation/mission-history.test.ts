import { afterEach, expect, it, vi } from "vitest";
import type { LiveEventsHandlers } from "../../../packages/client-runtime/live";
import { watchMissionHistory } from "../../../packages/client-runtime/mission-history";

const wire = vi.hoisted(() => ({
  request: vi.fn(), release: vi.fn(),
  handlers: undefined as (LiveEventsHandlers & { onSession(active: boolean): void }) | undefined,
}));
vi.mock("../../../packages/client-runtime/http", () => ({ apiClient: () => ({ request: wire.request }) }));
vi.mock("../../../packages/client-runtime/supervisor", () => ({
  subscribeLiveEvents(handlers: NonNullable<typeof wire.handlers>) {
    wire.handlers = handlers;
    handlers.onSession(true);
    return wire.release;
  },
}));
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("coalesces only the selected mission and replaces a stale checkpoint with a paged snapshot", async () => {
  vi.useFakeTimers();
  const publish = vi.fn();
  const first = { seq: 1, eventId: "first" };
  const second = { seq: 5, eventId: "second" };
  wire.request.mockResolvedValueOnce({ mode: "snapshot", events: [first], nextSeq: 1 })
    .mockResolvedValueOnce({ mode: "delta", events: [second], nextSeq: 5 })
    .mockResolvedValueOnce({ mode: "snapshot", events: [second], nextSeq: 5, hasMore: true })
    .mockResolvedValueOnce({ events: [{ seq: 8 }], nextSeq: 8 });
  const handle = watchMissionHistory("a", publish, vi.fn());
  const tick = () => vi.advanceTimersByTimeAsync(120);
  const event = { cursor: 1, at: new Date().toISOString(), kind: "mission.updated" as const };
  await tick();
  wire.handlers!.onEvent({ ...event, missionId: "b" });
  await tick();
  expect(wire.request).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 10; i++) wire.handlers!.onEvent({ ...event, missionId: "a" });
  await tick();
  expect(wire.request).toHaveBeenCalledTimes(2);
  expect(wire.request).toHaveBeenLastCalledWith("/missions/a/history", expect.objectContaining({ query: { resume: 1, anchor: "first", since: 1 } }));
  expect(publish).toHaveBeenLastCalledWith({ events: [first, second], nextSeq: 5 });
  wire.handlers!.onResync("cursor_too_old");
  await tick();
  expect(publish).toHaveBeenLastCalledWith({ events: [second, { seq: 8 }], nextSeq: 8 });
  handle.close();
  expect(wire.release).toHaveBeenCalledOnce();
});

it("discards late history after sign-out and resumes on a new connection", async () => {
  vi.useFakeTimers();
  const publish = vi.fn();
  let finish!: () => void;
  wire.request.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ mode: "snapshot", events: [], nextSeq: 0 });
  const handle = watchMissionHistory("a", publish, vi.fn());
  await vi.advanceTimersByTimeAsync(20);
  wire.handlers!.onSession(false);
  finish();
  await vi.advanceTimersByTimeAsync(20);
  expect(publish).toHaveBeenLastCalledWith(null);
  wire.handlers!.onSession(true);
  wire.handlers!.onStatus?.("open");
  await vi.advanceTimersByTimeAsync(20);
  expect(publish).toHaveBeenLastCalledWith({ events: [], nextSeq: 0 });
  handle.close();
});

it("uses pushed output directly and keeps the checkpoint for reconnect", async () => {
  vi.useFakeTimers();
  const publish = vi.fn();
  const handle = watchMissionHistory("a", publish, vi.fn());
  const entry = { seq: 4, missionId: "a", eventId: "e4", at: "", source: "adapter" as const, type: "run.output", payload: { text: "first" } };
  wire.handlers!.onHistory?.({ missionId: "a", since: 0, anchor: null, page: { mode: "snapshot", events: [entry], nextSeq: 4, hasMore: false } });
  const next = { ...entry, seq: 8, eventId: "e8", payload: { text: "second" } };
  wire.handlers!.onHistory?.({ missionId: "a", since: 4, anchor: "e4", page: { mode: "delta", events: [next], nextSeq: 8, hasMore: false } });
  await vi.advanceTimersByTimeAsync(120);
  expect(wire.request).not.toHaveBeenCalled();
  expect(publish).toHaveBeenLastCalledWith({ events: [entry, next], nextSeq: 8 });
  expect(wire.handlers!.checkpoint?.()).toEqual({ missionId: "a", since: 8, anchor: "e8" });
  handle.close();
});
