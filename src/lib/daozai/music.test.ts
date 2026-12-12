import { describe, expect, it } from "vitest";
import { daozaiMusicItemSchema } from "../../../shared/daozai";
import type { MusicPlayback } from "../../../shared/music";
import { musicControlMatchesRevision, projectMusic, projectMusicState, projectSystemMusic } from "./music";

const playback = (patch: Partial<MusicPlayback> = {}): MusicPlayback => ({
  revision: 19,
  current: { queueItemId: "queue-1", addedAt: "2026-12-11T00:00:00Z", addedBy: "person", track: {
    id: "local:one", source: "local", title: "One", artists: ["Artist"], album: null, albumId: null, durationSeconds: 200,
    hash: null, audioId: null, coverUrl: "https://private.test/cover", vip: false, maxQuality: null, unsupportedReason: null,
  } }, queue: [], currentIndex: 0, state: "playing", positionSeconds: 12, volume: 67,
  quality: "320k", repeat: "off", shuffle: false, speed: 1, playbackConfirmed: false, failure: null, ducked: true,
  changedAt: "2026-12-11T00:00:00Z", ...patch,
});

describe("desktop music projection", () => {
  it("keeps the source revision and receipt truth without exposing artwork or stream metadata", () => {
    const source = playback();
    const result = projectMusicState(source);
    expect(result.domain.state).toBe("ready");
    expect(result.domain.items[0]).toMatchObject({ source: "eacbot", revision: 19, confirmed: false, volume: 0.67, positionSeconds: 12 });
    expect(result).toMatchObject({ current: { trackId: "local:one", queueItemId: "queue-1", source: "local" }, rawState: "playing", ducked: true, playbackConfirmed: false });
    expect(daozaiMusicItemSchema.safeParse(result.domain.items[0]).success).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private.test");
    expect(source.volume).toBe(67);
  });

  it("does not attach lyrics from a previous track or a different source", () => {
    expect(projectMusic(playback(), { trackId: "local:old", source: "local", text: "Old" }).items[0]).not.toHaveProperty("lyric");
    expect(projectMusic(playback(), { trackId: "local:one", source: "kugou", text: "Wrong source" }).items[0]).not.toHaveProperty("lyric");
    expect(projectMusic(playback(), { trackId: "local:one", source: "local", text: "Current" }).items[0]?.lyric).toBe("Current");
  });

  it("selects only the current line from structured lyrics", () => {
    const result = projectMusic(playback(), { trackId: "local:one", format: "lrc", credits: [], unavailableReason: null,
      lines: [0, 10000, 15000].map((atMs) => ({ atMs, durationMs: 5000, text: String(atMs), words: [], translation: null, romanization: null })) });
    expect(result.items[0]?.lyric).toBe("10000");
  });

  it("represents buffering and failure as unknown playback and keeps failure details separate", () => {
    expect(projectMusic(playback({ state: "buffering" })).items[0]?.playback).toBe("unknown");
    const failure = { code: "decode", message: "Could not decode" };
    expect(projectMusicState(playback({ state: "failed", failure }))).toMatchObject({ failure, rawState: "failed" });
    expect(projectMusic(playback({ state: "failed", failure })).items[0]).toMatchObject({ playback: "unknown", confirmed: false });
  });

  it("refuses stale revisions and never borrows another source revision", () => {
    expect(musicControlMatchesRevision(playback(), 19)).toBe(true);
    expect(musicControlMatchesRevision(playback(), 18)).toBe(false);
    expect(musicControlMatchesRevision(playback(), 19, "system")).toBe(false);
    expect(musicControlMatchesRevision(null, 19)).toBe(false);
    expect(projectMusic(playback()).items[0]?.controls).not.toContain("next");
  });

  it("distinguishes unloaded, empty and unsupported sources", () => {
    expect(projectMusic(null).state).toBe("loading");
    expect(projectMusic(playback({ current: null })).state).toBe("empty");
    expect(projectSystemMusic(null).state).toBe("unsupported");
  });
});
