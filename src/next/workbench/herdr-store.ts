import { useSyncExternalStore } from "react";
import type { HerdrSession } from "../../../packages/contracts/herdr";
import { authSnapshot, subscribeAuth } from "../../../packages/client-runtime/http";
import { herdrApi } from "./herdr-api";
import { subscribeMissionNotifications, type MissionDomainState } from "../../../packages/client-runtime/mission-store";

export interface HerdrStoreSnapshot {
  state: MissionDomainState;
  sessions: readonly HerdrSession[];
  totalCount: number;
  truncated: boolean;
  observedAt: string;
}

export function createHerdrStore(load: typeof herdrApi.list = herdrApi.list) {
  const initial = (): HerdrStoreSnapshot => ({ state: "loading", sessions: [], totalCount: 0, truncated: false, observedAt: new Date(0).toISOString() });
  let value = initial();
  let generation = 0;
  let reading: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  const set = (next: HerdrStoreSnapshot) => { value = next; for (const listener of listeners) listener(); };
  return {
    get: () => value,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    reset() { generation += 1; reading = undefined; set(initial()); },
    stale() { set({ ...value, state: "stale" }); },
    refresh(): Promise<void> {
      if (reading) return reading;
      const current = generation;
      const attempt = load().then(result => {
        if (current !== generation) return;
        set({ state: result.sessions.length ? "ready" : "empty", sessions: result.sessions, totalCount: result.totalCount ?? result.sessions.length, truncated: result.truncated ?? false, observedAt: new Date().toISOString() });
      }, (error: unknown) => {
        if (current !== generation) return;
        const status = (error as { status?: number })?.status;
        set({ ...initial(), state: status === 401 || status === 403 ? "forbidden" : status === 404 ? "unsupported" : "error" });
      }).finally(() => { if (reading === attempt) reading = undefined; });
      reading = attempt;
      return attempt;
    },
  };
}

export const herdrStore = createHerdrStore();
export const useHerdrStore = () => useSyncExternalStore(herdrStore.subscribe, herdrStore.get, herdrStore.get);

let drafts: Readonly<Record<string, string>> = {};
const draftListeners = new Set<() => void>();
export function setHerdrDraft(sessionId: string, text: string): void {
  drafts = { ...drafts, [sessionId]: text };
  for (const listener of draftListeners) listener();
}
export function useHerdrDrafts(): Readonly<Record<string, string>> {
  return useSyncExternalStore(listener => { draftListeners.add(listener); return () => { draftListeners.delete(listener); }; }, () => drafts, () => drafts);
}

export function retainHerdrStore(): () => void {
  let sessionId: string | null | undefined = null;
  const update = () => {
    const auth = authSnapshot();
    const next = auth.status === "paired" ? auth.session?.id : undefined;
    if (sessionId !== next) { herdrStore.reset(); sessionId = next; }
    if (!next) { herdrStore.stale(); return; }
    void herdrStore.refresh();
  };
  const release = subscribeAuth(update);
  const releaseEvents = subscribeMissionNotifications(notification => {
    if (["terminal.updated", "stream.resync"].includes(notification.kind) && authSnapshot().status === "paired") void herdrStore.refresh();
  });
  document.addEventListener("visibilitychange", update);
  window.addEventListener("focus", update);
  update();
  return () => { release(); releaseEvents(); document.removeEventListener("visibilitychange", update); window.removeEventListener("focus", update); };
}
