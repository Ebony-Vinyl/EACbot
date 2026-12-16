import { useEffect, useRef, useSyncExternalStore } from "react";
import { useStore } from "@/state/store";
import { useInboxView } from "@/state/inbox";
import { useMusic } from "@/lib/music/store";
import { subscribeTurnLive, turnLiveVersion } from "@/state/turn-status";
import { retainMissionStore, useMissionStore } from "../../packages/client-runtime/mission-store";
import { retainHerdrStore, useHerdrStore } from "@/next/workbench/herdr-store";
import { loadTaskProjection } from "@/lib/daozai/tasks";
import { loadUsageProjection } from "@/lib/daozai/usage";
import { buildDaozaiSnapshot, snapshotContentKey } from "@/lib/daozai/snapshot";
import { handleBotAction } from "@/lib/daozai/attention-adapter";
import { handleMissionAction } from "@/lib/daozai/attention-adapter";
import { handleHerdrAction } from "@/lib/daozai/attention-adapter";
import { handleMusicControl } from "@/lib/daozai/music-control";
import { openDaozaiTarget } from "@/lib/daozai/navigation";
import { actionFailure, actionResultEnvelope, actionUnknown, sameDaozaiScope, type DaozaiActionOutcome } from "@/lib/daozai/action-results";
import { DAOZAI_PROTOCOL, actionPreconditionMatches, boundedList, daozaiActionRequestSchema, daozaiLocalResultSchema, truncateText, type DaozaiActionRequest, type DaozaiLocalRequest, type DaozaiSnapshot } from "../../shared/daozai";
import type { DaozaiWorkspaceBridge } from "@/types/ogb";
import { DEFAULT_DAOZAI_PREFS } from "@/lib/daozai/prefs";

type Scope = { workspaceId: string; generation: number; sequence: number };
type SnapshotMessage = Parameters<DaozaiWorkspaceBridge["publish"]>[0];

export function createDaozaiCoordinator(bridge: DaozaiWorkspaceBridge, read: (scope: Scope) => DaozaiSnapshot, act: (action: DaozaiActionRequest) => Promise<DaozaiActionOutcome>, onBinding?: (scope: Scope) => void, onPublished?: (scope: Scope) => void) {
  let active = true;
  let scope: Scope | null = null;
  let binding = 0;
  let publishing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastPublished = -Infinity;
  let content = "";
  let dirty = false;
  const pending = new Map<string, Promise<DaozaiActionOutcome>>();
  const flush = async () => {
    timer = undefined;
    if (!active || !scope || publishing || !dirty) return;
    dirty = false;
    const current = { ...scope, sequence: scope.sequence + 1 };
    let snapshot: DaozaiSnapshot;
    try { snapshot = read(current); } catch { return; }
    const key = snapshotContentKey(snapshot);
    if (key === content) return;
    publishing = true;
    lastPublished = Date.now();
    const message: SnapshotMessage = { protocol: DAOZAI_PROTOCOL, type: "workspace.snapshot", id: `snapshot:${current.generation}:${current.sequence}`, ...current, snapshot };
    try {
      const result = await bridge.publish(message);
      if (!active || !sameDaozaiScope(scope, current)) return;
      if (result.ok) { scope = current; content = key; onPublished?.(current); }
      else if (result.error.code === "stale_generation") void bind();
    } catch {}
    finally { publishing = false; if (active && dirty) schedule(); }
  };
  const schedule = () => {
    dirty = true;
    if (!active || !scope || timer !== undefined || publishing) return;
    timer = setTimeout(() => { void flush(); }, Math.max(0, 250 - (Date.now() - lastPublished)));
  };
  const bind = async () => {
    const attempt = ++binding;
    try {
      const next = await bridge.bind();
      if (!active || attempt !== binding) return;
      if (!Number.isSafeInteger(next.generation) || !next.workspaceId) return;
      if (!sameDaozaiScope(scope, next)) { scope = { ...next, sequence: 0 }; content = ""; pending.clear(); onBinding?.(scope); }
      schedule();
    } catch {}
  };
  const releaseAction = bridge.onAction(raw => {
    const checked = daozaiActionRequestSchema.safeParse(raw);
    if (!checked.success || !active || !scope) return;
    const action = checked.data;
    if (!sameDaozaiScope(scope, action) || action.sequence > scope.sequence) return;
    let result = pending.get(action.actionId);
    if (!result) {
      result = act(action).catch((error: unknown) => (error as { status?: number })?.status ? actionFailure("desktop_unavailable", "The original service refused this action.") : actionUnknown());
      pending.set(action.actionId, result);
      if (pending.size > 100) pending.delete(pending.keys().next().value!);
    }
    void result.then(outcome => {
      if (!active || !sameDaozaiScope(scope, action)) return;
      void bridge.actionResult(actionResultEnvelope(action, outcome)).catch(() => {});
      schedule();
    });
  });
  const releaseStatus = bridge.onStatus(status => {
    if (status.workspaceId && status.generation !== undefined && !sameDaozaiScope(scope, { workspaceId: status.workspaceId, generation: status.generation })) { scope = null; content = ""; pending.clear(); void bind(); }
    else if (status.ready) { void bind(); schedule(); }
  });
  void bind();
  return { schedule, close() { active = false; binding += 1; scope = null; if (timer !== undefined) clearTimeout(timer); releaseAction(); releaseStatus(); pending.clear(); } };
}

async function handleLocalAction(bridge: DaozaiWorkspaceBridge, action: DaozaiActionRequest, onFocus: (domain: DaozaiSnapshot["focus"]) => void): Promise<DaozaiActionOutcome> {
  const base = { protocol: DAOZAI_PROTOCOL as 1, type: "local.request" as const, id: truncateText(`local:${action.actionId}`, 200), requestId: action.actionId, workspaceId: action.workspaceId, generation: action.generation, sequence: action.sequence };
  let request: DaozaiLocalRequest;
  if (action.operation === "todo") {
    if (action.command === "add") request = { ...base, operation: "todo.add", title: action.text!, target: action.target };
    else if (action.command === "complete") request = { ...base, operation: "todo.complete", itemId: action.itemId!, expectedRevision: action.preconditions.expectedRevision! };
    else request = { ...base, operation: "todo.list" };
  } else if (action.operation === "focus") {
    if (action.command === "start") request = { ...base, operation: "focus.start", title: "Focus", durationSeconds: action.durationSeconds!, expectedRevision: action.preconditions.expectedRevision!, target: action.target };
    else if (action.command === "pause") request = { ...base, operation: "focus.pause", sessionId: action.sessionId!, expectedRevision: action.preconditions.expectedRevision! };
    else if (action.command === "reset") request = { ...base, operation: "focus.reset", sessionId: action.sessionId!, expectedRevision: action.preconditions.expectedRevision! };
    else request = { ...base, operation: "focus.status" };
  } else return actionFailure();
  const result = await bridge.localRequest(request);
  if ("ok" in result) return { status: "failed", error: result.error };
  if (!daozaiLocalResultSchema.safeParse(result).success || !sameDaozaiScope(action, result) || result.requestId !== request.requestId || result.operation !== request.operation) return actionUnknown();
  if (result.outcome.status === "unknown") return actionUnknown();
  if (result.outcome.status !== "completed") return { status: "failed", error: result.outcome.error };
  if (result.operation === "focus.status") onFocus(result.outcome.data);
  if (result.operation === "focus.start" || result.operation === "focus.pause" || result.operation === "focus.reset") onFocus({ state: "ready", ...boundedList([result.outcome.data.item]) });
  return { status: "completed", ...("receipt" in result.outcome.data ? { receipt: result.outcome.data.receipt } : {}) };
}

export function DaozaiBridge() {
  const { state, dispatch } = useStore();
  const inbox = useInboxView();
  const missions = useMissionStore();
  const herdr = useHerdrStore();
  const music = useMusic();
  const liveVersion = useSyncExternalStore(subscribeTurnLive, turnLiveVersion, turnLiveVersion);
  const latest = useRef({ state, inbox, missions, herdr, playback: music.playback });
  latest.current = { state, inbox, missions, herdr, playback: music.playback };
  const domains = useRef<{ tasks: DaozaiSnapshot["tasks"]; usage: DaozaiSnapshot["usage"]; focus?: DaozaiSnapshot["focus"] }>({ tasks: { state: "loading", items: [] }, usage: { state: "loading", items: [] } });
  const coordinator = useRef<ReturnType<typeof createDaozaiCoordinator> | null>(null);
  const preferences = useRef(DEFAULT_DAOZAI_PREFS);
  useEffect(() => {
    const bridge = window.ogb?.daozaiWorkspace;
    const desktop = window.ogb?.daozaiDesktop;
    if (!bridge || !desktop) return;
    let active = true;
    let cleanup: (() => void) | undefined;
    let releaseStatus: (() => void) | undefined;
    let preferenceVersion = 0;
    const enable = () => {
      if (cleanup) { coordinator.current?.schedule(); return; }
      const releaseMissions = retainMissionStore();
      const releaseHerdr = retainHerdrStore();
      let bindingScope: Scope | null = null;
      let focusRead = "";
      const setFocus = (domain: DaozaiSnapshot["focus"]) => { domains.current = { ...domains.current, focus: domain }; controller.schedule(); };
      const controller = createDaozaiCoordinator(bridge, scope => buildDaozaiSnapshot({ ...latest.current, ...domains.current, prefs: preferences.current, scope, hidden: document.visibilityState === "hidden" }), async action => {
        const prefs = preferences.current;
        if (!prefs.enabled) return actionFailure("desktop_unavailable", "The desktop companion is disabled.");
        if ((action.operation === "focus" || action.operation === "todo") && !prefs.allowLocalTools) return actionFailure();
        if (action.operation === "file-handoff" && !prefs.allowFileHandoff) return actionFailure();
        const snapshot = buildDaozaiSnapshot({ ...latest.current, ...domains.current, prefs, scope: { workspaceId: action.workspaceId, generation: action.generation, sequence: action.sequence }, hidden: document.visibilityState === "hidden" });
        const preflight = actionPreconditionMatches(action, snapshot);
        if (!preflight.ok) return { status: "failed", error: preflight.error };
        if (action.operation === "open") { openDaozaiTarget(action.target, dispatch); return { status: "completed" }; }
        if (action.operation === "music-control") return handleMusicControl(action);
        if (action.operation === "focus" || action.operation === "todo") return handleLocalAction(bridge, action, domain => { if (sameDaozaiScope(bindingScope, action)) setFocus(domain); });
        if (action.target.kind === "mission") return handleMissionAction(action);
        if (action.target.kind === "herdr") return handleHerdrAction(action);
        return handleBotAction(action, latest.current.state, dispatch);
      }, scope => {
        bindingScope = scope; focusRead = "";
        domains.current = { tasks: { state: "loading", items: [] }, usage: { state: "loading", items: [] } };
        refresh();
      }, scope => {
        const key = `${scope.workspaceId}:${scope.generation}`;
        if (!preferences.current.allowLocalTools || focusRead === key) return;
        focusRead = key;
        void bridge.localRequest({ protocol: DAOZAI_PROTOCOL, type: "local.request", id: `focus:${scope.generation}:${scope.sequence}`, requestId: `focus:${scope.generation}:${scope.sequence}`, ...scope, operation: "focus.status" }).then(raw => {
          if (!active || !sameDaozaiScope(bindingScope, scope) || !preferences.current.allowLocalTools) return;
          const result = daozaiLocalResultSchema.safeParse(raw);
          if (result.success && result.data.operation === "focus.status" && result.data.outcome.status === "completed" && sameDaozaiScope(scope, result.data)) setFocus(result.data.outcome.data);
        }).catch(() => {});
      });
      coordinator.current = controller;
      const abort = new AbortController();
      let loadRevision = 0;
      const refresh = () => {
        controller.schedule();
        const revision = ++loadRevision;
        if (document.visibilityState === "hidden") return;
        void Promise.all([loadTaskProjection(abort.signal), loadUsageProjection(abort.signal)]).then(([tasks, usage]) => {
          if (!active || abort.signal.aborted || revision !== loadRevision) return;
          domains.current = { ...domains.current, tasks, usage }; controller.schedule();
        }).catch(() => {});
      };
      document.addEventListener("visibilitychange", refresh);
      window.addEventListener("focus", refresh);
      cleanup = () => { abort.abort(); releaseMissions(); releaseHerdr(); controller.close(); coordinator.current = null; document.removeEventListener("visibilitychange", refresh); window.removeEventListener("focus", refresh); };
    };
    const readPreferences = async () => {
      const revision = ++preferenceVersion;
      try {
        const prefs = await desktop.getPrefs();
        if (!active || revision !== preferenceVersion) return;
        preferences.current = prefs;
        if (!prefs.allowLocalTools) domains.current = { ...domains.current, focus: { state: "forbidden", items: [] } };
        if (prefs.enabled) enable();
        else { cleanup?.(); cleanup = undefined; domains.current = { tasks: { state: "loading", items: [] }, usage: { state: "loading", items: [] } }; }
      } catch {
        if (!active || revision !== preferenceVersion) return;
        preferences.current = DEFAULT_DAOZAI_PREFS;
        cleanup?.(); cleanup = undefined;
      }
    };
    queueMicrotask(() => {
      if (!active) return;
      releaseStatus = desktop.onStatus(() => { void readPreferences(); });
      void readPreferences();
    });
    const close = () => {
      if (!active) return;
      active = false;
      preferenceVersion += 1;
      releaseStatus?.();
      cleanup?.();
    };
    window.addEventListener("pagehide", close);
    return () => { window.removeEventListener("pagehide", close); close(); };
  }, [dispatch]);
  useEffect(() => { coordinator.current?.schedule(); }, [state, inbox, missions, herdr, music.playback, liveVersion]);
  return null;
}
