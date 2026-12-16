import { describe, expect, it } from "vitest";
import type { AppState, Bot } from "@/state/store";
import { createMissionStore } from "../../../packages/client-runtime/mission-store";
import { createHerdrStore } from "@/next/workbench/herdr-store";
import { buildDaozaiSnapshot, snapshotContentKey } from "./snapshot";
import { safeDaozaiText } from "./work";
import { sameDaozaiScope } from "./action-results";
import { daozaiSnapshotSchema, encodeDaozaiMessage, type DaozaiSnapshot } from "../../../shared/daozai";
import { DEFAULT_DAOZAI_PREFS } from "./prefs";
import type { MusicPlayback } from "../../../shared/music";

const at = "2026-12-11T00:00:00.000Z";
const state = (bots: Bot[] = []): AppState => ({ bots, groups: [], pendingQueued: {}, routineRuns: [], routines: [], routinesLoadState: "ready", notifications: [], connected: true, hydrated: true }) as unknown as AppState;
const fixture = () => ({ state: state(), scope: { workspaceId: "fixture", generation: 2, sequence: 1 }, missions: { ...createMissionStore().get(), state: "empty" as const, pendingState: "empty" as const }, herdr: { ...createHerdrStore().get(), state: "empty" as const }, inbox: { rows: [], botId: null, threadId: null, anchor: null }, playback: null, tasks: { state: "empty" as const, items: [] }, usage: { state: "forbidden" as const, items: [] }, now: Date.parse(at) });

describe("workspace summary projection", () => {
  it("bounds lists and Unicode titles while dropping transcript and private material", () => {
    const input = fixture();
    input.state = state(Array.from({ length: 103 }, (_, index) => ({ id: `bot-${index}`, threadId: `thread-${index}`, name: "Agent", title: "", unread: true, messages: [{ text: "secret=private-value https://private.test/transcript" }], avatarUrl: "https://private.test/avatar", tasks: [{ threadId: `thread-${index}`, title: `${"😀".repeat(200)} D:\\private\\draft.txt https://private.test/attachment token=private-value`, createdAt: 0, unread: true }] } as unknown as Bot)));
    const result = buildDaozaiSnapshot({ ...input, prefs: { ...DEFAULT_DAOZAI_PREFS, hideContent: false } });
    expect(daozaiSnapshotSchema.safeParse(result).success).toBe(true);
    expect(result.work.items).toHaveLength(100);
    expect(result.work).toMatchObject({ truncated: true, totalCount: 103 });
    expect([...result.work.items[0]!.title]).toHaveLength(160);
    expect(result.counts).toMatchObject({ rootWorkCount: 103, needsDecisionCount: 0, runningExecutionCount: 0 });
    expect(JSON.stringify(result)).not.toMatch(/private-value|private\.test|draft\.txt|avatarUrl|transcript/);
  });

  it("uses authoritative needs-you rows rather than working or waiting counts", () => {
    const input = fixture();
    input.state = state([{ id: "bot", name: "Agent", threadId: "thread", activity: "waiting-on-you", messages: [] } as unknown as Bot]);
    input.inbox.rows = [{ id: "ask", kind: "ask", tab: "needs-you", from: { name: "Agent" }, text: "token=private-value", at: Date.parse(at), unread: true, secret: {} }, { id: "result", kind: "result", tab: "info", from: { name: "Agent" }, text: "done", at: Date.parse(at), unread: true }] as never;
    const result = buildDaozaiSnapshot(input);
    expect(result.counts.needsDecisionCount).toBe(1);
    expect(result.counts.unreadResultCount).toBe(1);
    expect(result.needsYou.items[0]).toMatchObject({ kind: "secret", actions: ["open"], request: { authoritative: true, state: "pending" } });
    expect(JSON.stringify(result)).not.toContain("private-value");
  });

  it("keeps permissions, empty and hidden stale states distinct", () => {
    const input = fixture();
    expect(buildDaozaiSnapshot(input).usage.state).toBe("forbidden");
    expect(buildDaozaiSnapshot(input).tasks.state).toBe("empty");
    const hidden = buildDaozaiSnapshot({ ...input, hidden: true });
    expect(hidden.connection.state).toBe("ready");
    expect(hidden.connection.label).toContain("后台");
    expect(hidden.tasks.state).toBe("empty");
    expect(hidden.usage.state).toBe("forbidden");
    expect(hidden.connection.sources.find(source => source.source === "herdr")?.state).toBe("empty");
  });

  it("deduplicates observations without suppressing real revision changes", () => {
    const input = fixture();
    const first = buildDaozaiSnapshot(input);
    const next = buildDaozaiSnapshot({ ...input, now: input.now + 1000, scope: { ...input.scope, sequence: 2 } });
    expect(snapshotContentKey(first)).toBe(snapshotContentKey(next));
    expect(sameDaozaiScope(input.scope, { workspaceId: "fixture", generation: 1 })).toBe(false);
  });

  it("redacts paths, URLs and credential assignments before truncation", () => {
    expect(safeDaozaiText("Read D:\\private\\file.txt /home/private/file https://private.test/a password=private-value" )).not.toMatch(/private-value|private\.test|home|password|https|D:/);
  });

  it("fits combined Unicode domains inside the UTF-8 frame budget", () => {
    const input = fixture();
    const title = "😀".repeat(160);
    input.state = state(Array.from({ length: 100 }, (_, index) => ({ id: `bot-${index}`, threadId: `thread-${index}`, name: "Agent", messages: [], unread: true, tasks: [{ threadId: `thread-${index}`, title, createdAt: 0, unread: true }] } as unknown as Bot)));
    const tasks: DaozaiSnapshot["tasks"] = { state: "ready", truncated: false, totalCount: 100, items: Array.from({ length: 100 }, (_, index) => ({ target: { kind: "task", taskId: `task-${index}`, boardId: "board" }, source: "task", title, summary: "😀".repeat(600), status: "open", revision: 1, updatedAt: at, capabilities: ["open"] })) };
    const usage: DaozaiSnapshot["usage"] = { state: "ready", truncated: false, totalCount: 100, items: Array.from({ length: 100 }, () => ({ source: "usage", label: title, used: 1, unit: "tokens", observedAt: at })) };
    const snapshot = buildDaozaiSnapshot({ ...input, tasks, usage, prefs: { ...DEFAULT_DAOZAI_PREFS, hideContent: false } });
    expect(() => encodeDaozaiMessage({ protocol: 1, type: "workspace.snapshot", id: "snapshot", ...input.scope, snapshot })).not.toThrow();
    expect(snapshot.work).toMatchObject({ truncated: true, totalCount: 100 });
    expect(snapshot.tasks).toMatchObject({ truncated: true, totalCount: 100 });
  });

  it("hides every content field by default and honors section preferences", () => {
    const input = fixture();
    input.state = state([{ id: "bot", name: "Private agent", threadId: "thread", messages: [], unread: true, tasks: [{ threadId: "thread", title: "Private title", createdAt: 0, unread: true }] } as unknown as Bot]);
    const result = buildDaozaiSnapshot(input);
    expect(result.work.items[0]?.title).toBe("一项工作");
    expect(JSON.stringify(result)).not.toMatch(/Private title|Private agent/);
    expect(result.notifications.state).toBe("forbidden");
    expect(result.capabilities).not.toContain("focus");
    expect(result.capabilities).not.toContain("file-handoff");
    const hidden = buildDaozaiSnapshot({ ...input, prefs: { ...DEFAULT_DAOZAI_PREFS, showWork: false, showNeedsYou: false } });
    expect(hidden.work.state).toBe("forbidden");
    expect(hidden.work.items).toEqual([]);
    expect(hidden.needsYou.state).toBe("forbidden");
    expect(hidden.counts.rootWorkCount).toBe(1);
    const playback = { revision: 3, current: { queueItemId: "queue", track: { id: "track", source: "local", title: "Private song", artists: ["Private artist"], durationSeconds: 30 } }, queue: [], state: "playing", positionSeconds: 1, volume: 50, playbackConfirmed: true, changedAt: at } as unknown as MusicPlayback;
    const playing = buildDaozaiSnapshot({ ...input, playback });
    expect(playing.music.items[0]).toMatchObject({ title: "一首歌", playback: "playing", revision: 3 });
    expect(playing.music.items[0]).not.toHaveProperty("artist");
    expect(playing.music.items[0]).not.toHaveProperty("lyric");
    expect(JSON.stringify(playing)).not.toMatch(/Private song|Private artist/);
  });
});
