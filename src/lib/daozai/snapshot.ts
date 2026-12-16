import type { AppState } from "@/state/store";
import type { InboxView } from "../../../shared/inbox";
import type { MusicPlayback } from "../../../shared/music";
import { DAOZAI_LIMITS, boundedList, daozaiSnapshotSchema, type DaozaiSnapshot, type DaozaiWorkItem } from "../../../shared/daozai";
import type { MissionStoreSnapshot } from "../../../packages/client-runtime/mission-store";
import type { HerdrStoreSnapshot } from "@/next/workbench/herdr-store";
import { projectBotWork, safeDaozaiText, workDomain } from "./work";
import { projectInboxPending, projectMissionPending, projectMissionWork } from "./attention-adapter";
import { projectHerdrWork } from "./attention-adapter";
import { projectMusic } from "./music";
import { projectRoutines } from "./tasks";
import { projectFileReferences } from "./files";
import { projectNotifications, readNotificationPreferences } from "./notifications";
import { runningRoutineRuns } from "@/components/SidebarBotActivity";
import { DEFAULT_DAOZAI_PREFS, type DaozaiPrefs } from "./prefs";

export interface DaozaiSnapshotInput {
  state: AppState;
  scope: { workspaceId: string; generation: number; sequence: number };
  missions: MissionStoreSnapshot;
  herdr: HerdrStoreSnapshot;
  inbox: InboxView | null;
  playback: MusicPlayback | null;
  tasks: DaozaiSnapshot["tasks"];
  usage: DaozaiSnapshot["usage"];
  focus?: DaozaiSnapshot["focus"];
  prefs?: DaozaiPrefs;
  hidden?: boolean;
  now?: number;
}

export function buildDaozaiSnapshot(input: DaozaiSnapshotInput): DaozaiSnapshot {
  const { state, scope, missions, herdr, inbox } = input;
  const now = input.now ?? Date.now();
  const prefs = input.prefs ?? DEFAULT_DAOZAI_PREFS;
  const at = new Date(now).toISOString();
  const botWork = projectBotWork(state, at);
  const missionWork = projectMissionWork(missions);
  const herdrWork = projectHerdrWork(herdr.sessions);
  const liveRoutineIds = new Set(state.bots.filter(bot => !bot.hidden).flatMap(bot => runningRoutineRuns(bot).map(task => task.routineRunId)));
  const routineWork: DaozaiWorkItem[] = state.routineRuns.filter(run => run.status === "running" || run.status === "waiting" || liveRoutineIds.has(run.id)).map(run => ({
    target: { kind: "routine", routineId: run.routineId, runId: run.id }, source: "routine", title: "Routine run", summary: "",
    rawStatus: run.status, displayStatus: run.status === "running" ? "running" : "waiting", updatedAt: new Date(run.createdAt).toISOString(), execution: { runId: run.id }, capabilities: ["open"],
  }));
  const work = [...botWork, ...missionWork, ...herdrWork, ...routineWork];
  const coreReady = missions.pendingState === "ready" || missions.pendingState === "empty";
  const legacy = projectInboxPending(inbox);
  const current = coreReady || !legacy.length ? projectMissionPending(missions) : [];
  const needsYou = [...new Map([...legacy, ...current].map(item => [item.source + ":" + item.id, item])).values()];
  const domains = {
    work: workDomain(work, !state.connected),
    needsYou: needsYou.length ? { state: coreReady || legacy.length > 0 ? "ready" as const : "stale" as const, ...boundedList(needsYou) }
      : missions.pendingState === "error" ? { state: "error" as const, items: [], error: { code: "desktop_unavailable" as const, message: "Mission requests are unavailable." } }
      : missions.pendingState === "forbidden" || missions.pendingState === "unsupported" ? { state: missions.pendingState, items: [] }
      : { state: inbox === null || missions.pendingState === "loading" ? "loading" as const : "empty" as const, items: [] },
    routines: state.routinesLoadState === "error" ? { state: "error" as const, items: [], error: { code: "desktop_unavailable" as const, message: "Routines could not be loaded." } }
      : state.routinesLoadState === "loading" ? { state: "loading" as const, items: [] } : projectRoutines(state.routines, state.routineRuns),
    tasks: input.tasks, music: projectMusic(input.playback), files: projectFileReferences(state.bots, now), usage: input.usage,
    notifications: prefs.allowNotifications ? projectNotifications({ notifications: state.notifications, workspaceId: scope.workspaceId }, readNotificationPreferences(prefs.hideContent), now)
      : { state: "forbidden" as const, items: [], message: "Notifications are disabled for the desktop companion." },
    focus: input.focus ?? { state: "unsupported" as const, items: [] },
  };
  const sourceStates = [
    ["bot", state.hydrated ? state.connected ? "ready" : "stale" : "loading"], ["group", state.hydrated ? state.connected ? "ready" : "stale" : "loading"],
    ["mission", missions.state], ["herdr", herdr.state], ["inbox", inbox ? "ready" : "loading"], ["routine", domains.routines.state],
    ["task", domains.tasks.state], ["todo", prefs.allowLocalTools ? domains.tasks.state : "forbidden"], ["eacbot-music", domains.music.state], ["files", domains.files.state], ["usage", domains.usage.state], ["notifications", domains.notifications.state], ["focus", domains.focus.state],
  ] as const;
  const snapshot = {
    connection: { state: state.connected ? "ready" : "offline", ...scope, observedAt: at, label: input.hidden ? "EACbot · 后台更新可能延迟" : "EACbot",
      sources: sourceStates.map(([source, status]) => ({ source, state: status, observedAt: at,
        ...(status === "error" ? { error: { code: "desktop_unavailable", message: "This source is unavailable." } } : {}) })) },
    capabilities: ["workspace.snapshot", "open", "quick-ask", "stop", "resolve", "submit-input", "continue", "cancel", "music-control", ...(prefs.allowLocalTools ? ["focus", "todo"] : [])],
    counts: { rootWorkCount: botWork.length + missions.missions.filter(mission => mission.rootMissionId === mission.id).length + herdr.sessions.filter(session => !session.endedAt).length + routineWork.length,
      runningExecutionCount: work.filter(item => item.displayStatus === "running").length,
      needsDecisionCount: needsYou.length, unreadResultCount: (inbox?.rows ?? []).filter(row => row.kind === "result" && row.unread).length },
    ...Object.fromEntries(Object.entries(domains).map(([name, domain]) => {
      if ((name === "work" && !prefs.showWork) || (name === "needsYou" && !prefs.showNeedsYou)) return [name, { state: "forbidden", items: [], message: "This desktop section is disabled." }];
      const visible = prefs.hideContent ? { ...domain, items: domain.items.map(item => {
        const entry = { ...item } as Record<string, unknown>;
        if ("title" in entry) entry.title = name === "music" ? "一首歌" : name === "files" ? "一个文件" : name === "needsYou" ? "一项待处理请求" : name === "notifications" ? "一条通知" : "一项工作";
        if ("summary" in entry) entry.summary = "";
        if ("label" in entry) entry.label = "Usage";
        delete entry.artist; delete entry.lyric;
        delete entry.answer;
        if (name === "needsYou") entry.actions = ["open"];
        return entry;
      }) } : domain;
      return [name, visible];
    })),
  };
  const result = daozaiSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot), (key, value: unknown) => typeof value === "string" && ["title", "summary", "artist", "lyric", "label", "message"].includes(key) ? safeDaozaiText(value, key === "title" || key === "artist" || key === "label" ? 160 : 600) : value));
  const encoder = new TextEncoder();
  while (encoder.encode(JSON.stringify(result)).byteLength > DAOZAI_LIMITS.frameBytes - 4096) {
    for (const name of ["work", "needsYou", "routines", "tasks", "music", "files", "usage", "notifications", "focus"] as const) {
      const domain = result[name];
      if ((domain.state === "ready" || domain.state === "stale") && domain.items.length > 1) {
        domain.totalCount ??= domain.items.length;
        domain.items.splice(Math.ceil(domain.items.length / 2));
        domain.truncated = domain.totalCount > domain.items.length;
      }
    }
  }
  return result;
}

export function snapshotContentKey(snapshot: DaozaiSnapshot): string {
  return JSON.stringify(snapshot, (key, value: unknown) => ["sequence", "observedAt", "updatedAt"].includes(key) ? undefined : value);
}
