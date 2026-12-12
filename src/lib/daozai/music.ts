import { boundedList, daozaiMusicItemSchema, truncateText, type DaozaiSnapshot } from "../../../shared/daozai";
import type { MusicLyrics, MusicPlayback, MusicSource } from "../../../shared/music";

export type DaozaiMusicItem = DaozaiSnapshot["music"]["items"][number];
export type MusicLyricSummary = { trackId: string; source: MusicSource; text: string };

function lyricText(playback: MusicPlayback, lyric?: MusicLyricSummary | MusicLyrics): string | undefined {
  const track = playback.current?.track;
  if (!track || !lyric || lyric.trackId !== track.id) return undefined;
  if ("source" in lyric) return lyric.source === track.source ? truncateText(lyric.text) : undefined;
  if (!lyric.trackId.startsWith(`${track.source}:`)) return undefined;
  const atMs = playback.positionSeconds * 1000;
  const line = [...lyric.lines].reverse().find((candidate) => candidate.atMs <= atMs);
  return line ? truncateText(line.text) : undefined;
}

export function projectMusic(playback: MusicPlayback | null, lyric?: MusicLyricSummary | MusicLyrics): DaozaiSnapshot["music"] {
  if (!playback) return { state: "loading", items: [] };
  if (!playback.current) return { state: "empty", items: [] };
  const track = playback.current.track;
  const controls: DaozaiMusicItem["controls"] = ["play", "pause", "toggle", "volume"];
  if (playback.queue.length > 1) controls.push("next", "previous");
  if (track.durationSeconds > 0) controls.push("seek");
  const text = lyricText(playback, lyric);
  const parsed = daozaiMusicItemSchema.safeParse({
    source: "eacbot", revision: playback.revision, title: truncateText(track.title, 160),
    ...(track.artists.length ? { artist: truncateText(track.artists.join(", "), 160) } : {}),
    playback: playback.state === "playing" || playback.state === "paused" ? playback.state
      : playback.state === "idle" || playback.state === "ended" ? "stopped" : "unknown",
    positionSeconds: playback.positionSeconds,
    ...(track.durationSeconds > 0 ? { durationSeconds: track.durationSeconds } : {}),
    volume: playback.volume / 100, confirmed: playback.playbackConfirmed,
    ...(text === undefined ? {} : { lyric: text }), updatedAt: playback.changedAt, controls,
  });
  if (!parsed.success) return { state: "error", items: [], error: { code: "invalid_schema", message: "Music state is unavailable." } };
  return { state: "ready", ...boundedList([parsed.data]) };
}

export function projectMusicState(playback: MusicPlayback | null, lyric?: MusicLyricSummary | MusicLyrics) {
  return {
    domain: projectMusic(playback, lyric),
    revision: playback?.revision,
    current: playback?.current ? { queueItemId: playback.current.queueItemId, trackId: playback.current.track.id, source: playback.current.track.source } : null,
    rawState: playback?.state,
    positionSeconds: playback?.positionSeconds,
    volume: playback?.volume,
    playbackConfirmed: playback?.playbackConfirmed,
    failure: playback?.failure ? { code: playback.failure.code, message: truncateText(playback.failure.message) } : null,
    ducked: playback?.ducked,
  };
}

export function projectSystemMusic(item: DaozaiMusicItem | null): DaozaiSnapshot["music"] {
  if (!item) return { state: "unsupported", items: [] };
  const parsed = daozaiMusicItemSchema.safeParse(item);
  if (!parsed.success || parsed.data.source !== "system") return { state: "error", items: [], error: { code: "invalid_schema", message: "System music state is unavailable." } };
  return { state: "ready", ...boundedList([parsed.data]) };
}

export function musicControlMatchesRevision(
  playback: MusicPlayback | DaozaiMusicItem | null,
  expectedRevision: number,
  source: DaozaiMusicItem["source"] = "eacbot",
): boolean {
  return playback !== null && Number.isSafeInteger(expectedRevision) && playback.revision === expectedRevision
    && ("source" in playback ? playback.source === source : source === "eacbot");
}
