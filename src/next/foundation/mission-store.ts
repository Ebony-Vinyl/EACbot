import { useSyncExternalStore } from "react";
import type { Mission, MissionTreeNode, PendingMissionApproval } from "../../../packages/agent-protocol/mission";
import type { MissionLogEntry } from "../../../packages/agent-protocol/events";
import { apiClient, authSnapshot, connectDesktopCore, subscribeAuth, type ApiClient } from "./http";
import { connectLiveEvents } from "./live";
import type { Notification } from "./notifications";

export type MissionDomainState = "loading" | "ready" | "empty" | "forbidden" | "unsupported" | "error" | "stale";
export interface MissionStoreSnapshot {
  state: MissionDomainState;
  pendingState: MissionDomainState;
  missions: readonly Mission[];
  pending: readonly PendingMissionApproval[];
  trees: ReadonlyMap<string, MissionTreeNode>;
  histories: ReadonlyMap<string, readonly MissionLogEntry[]>;
  observedAt: string;
}

const initial = (): MissionStoreSnapshot => ({ state: "loading", pendingState: "loading", missions: [], pending: [], trees: new Map(), histories: new Map(), observedAt: new Date(0).toISOString() });
const failureState = (error: unknown): MissionDomainState => {
  const status = (error as { status?: number })?.status;
  return status === 401 || status === 403 ? "forbidden" : status === 404 ? "unsupported" : "error";
};

export function createMissionStore(client: Pick<ApiClient, "request"> = apiClient()) {
  let value = initial();
  let generation = 0;
  let reading: Promise<void> | null = null;
  let again = false;
  const listeners = new Set<() => void>();
  const set = (next: MissionStoreSnapshot) => { value = next; for (const listener of listeners) listener(); };
  const refresh = (): Promise<void> => {
    if (reading) { again = true; return reading; }
    const current = generation;
    const attempt = (async () => {
      do {
        again = false;
        const [missions, pending] = await Promise.allSettled([
          client.request<{ missions: Mission[] }>("/missions"),
          client.request<{ approvals: PendingMissionApproval[] }>("/missions/pending-approvals"),
        ]);
        if (current !== generation) return;
        set({ ...value, observedAt: new Date().toISOString(),
          missions: missions.status === "fulfilled" ? missions.value.missions : [],
          state: missions.status === "fulfilled" ? missions.value.missions.length ? "ready" : "empty" : failureState(missions.reason),
          pending: pending.status === "fulfilled" ? pending.value.approvals : [],
          pendingState: pending.status === "fulfilled" ? pending.value.approvals.length ? "ready" : "empty" : failureState(pending.reason),
        });
        await Promise.all([...value.trees.keys()].map(loadTree));
        await Promise.all([...value.histories.keys()].map(loadHistory));
      } while (again && current === generation);
    })().finally(() => { if (reading === attempt) reading = null; });
    reading = attempt;
    return attempt;
  };
  const loadTree = async (id: string): Promise<MissionTreeNode | undefined> => {
    const current = generation;
    const result = await client.request<{ tree: MissionTreeNode }>(`/missions/${encodeURIComponent(id)}/tree`).catch(() => null);
    if (current !== generation || !result) return;
    set({ ...value, trees: new Map(value.trees).set(id, result.tree) });
    return result.tree;
  };
  const loadHistory = async (id: string): Promise<readonly MissionLogEntry[] | undefined> => {
    const current = generation;
    const result = await client.request<{ events: MissionLogEntry[] }>(`/missions/${encodeURIComponent(id)}/history`, { query: { limit: 100 } }).catch(() => null);
    if (current !== generation || !result) return;
    set({ ...value, histories: new Map(value.histories).set(id, result.events) });
    return result.events;
  };
  return {
    get: () => value,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh, loadTree, loadHistory,
    reset() { generation += 1; reading = null; again = false; set(initial()); },
    stale() { set({ ...value, state: "stale", pendingState: "stale" }); },
    notify(notification: Pick<Notification, "kind">) {
      if (["mission.updated", "run.updated", "approval.updated", "stream.resync"].includes(notification.kind)) return refresh();
      return Promise.resolve();
    },
  };
}

export const missionStore = createMissionStore();
export const useMissionStore = () => useSyncExternalStore(missionStore.subscribe, missionStore.get, missionStore.get);

export function retainMissionStore(): () => void {
  missionUsers += 1;
  if (missionUsers === 1) {
    let sessionId: string | null | undefined = null;
    let stream: { close(): void } | undefined;
    const update = () => {
      const auth = authSnapshot();
      const next = auth.status === "paired" ? auth.session?.id : undefined;
      if (next !== sessionId) { stream?.close(); stream = undefined; missionStore.reset(); sessionId = next; }
      if (!next) { stream?.close(); stream = undefined; missionStore.stale(); return; }
      if (!stream) {
        void missionStore.refresh();
        stream = connectLiveEvents({ onEvent: event => { void missionStore.notify(event); for (const listener of notificationListeners) listener(event); }, onResync: () => { void missionStore.refresh(); for (const listener of notificationListeners) listener({ kind: "stream.resync" }); }, onStatus: status => { if (status !== "open") missionStore.stale(); else void missionStore.refresh(); } });
      }
    };
    const releaseAuth = subscribeAuth(update);
    document.addEventListener("visibilitychange", update);
    update();
    if (window.ogb?.taskCore) void connectDesktopCore().catch(() => { missionStore.stale(); });
    missionRelease = () => { releaseAuth(); document.removeEventListener("visibilitychange", update); stream?.close(); };
  }
  let released = false;
  return () => { if (released) return; released = true; if (--missionUsers === 0) missionRelease?.(); };
}

let missionUsers = 0;
let missionRelease: (() => void) | undefined;
const notificationListeners = new Set<(notification: Pick<Notification, "kind">) => void>();
export function subscribeMissionNotifications(listener: (notification: Pick<Notification, "kind">) => void): () => void {
  notificationListeners.add(listener);
  return () => { notificationListeners.delete(listener); };
}

const missionDrafts = new Map<string, { rootMissionId: string; text: string }>();
const draftListeners = new Set<() => void>();
export function missionDraft(missionId: string): string {
  return missionDrafts.get(missionId)?.text ?? "";
}

export function setMissionDraft(missionId: string, rootMissionId: string, text: string): void {
  missionDrafts.set(missionId, { rootMissionId, text });
  for (const listener of draftListeners) listener();
}

export function useMissionDraft(missionId: string, rootMissionId = missionId): readonly [string, (text: string) => void] {
  const text = useSyncExternalStore(listener => { draftListeners.add(listener); return () => { draftListeners.delete(listener); }; }, () => missionDraft(missionId), () => "");
  return [text, value => setMissionDraft(missionId, rootMissionId, value)];
}
