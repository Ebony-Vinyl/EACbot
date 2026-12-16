import { useEffect, useSyncExternalStore } from "react";
import type {
  FeatureState,
  HostFeature,
} from "../../packages/plugin-sdk/builtin";
import { api, ApiError } from "@/state/api";

const path = "/api/builtin-features";
const off = { music: false, health: false, home: false };
let state = off;
let unavailable = false;
let version = 0;
const listeners = new Set<() => void>();
function publish(next: FeatureState, failed = false) {
  unavailable = failed;
  state = next;
  for (const listener of listeners) listener();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useFeatureUnavailable() {
  return useSyncExternalStore(subscribe, () => unavailable);
}
export function useFeatures() {
  return useSyncExternalStore(subscribe, () => state);
}
export function useFeatureSync() {
  useEffect(() => {
    const refresh = () => {
      const current = ++version;
      void api<FeatureState>(path, { background: true }).then(
        (next) => {
          if (current === version) publish(next);
        },
        (error) => {
          if (current === version) {
            publish(off, error instanceof ApiError && error.body?.code === "builtin_config_unavailable");
          }
        },
      );
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      version++;
      window.removeEventListener("focus", refresh);
      publish(off);
    };
  }, []);
}
export async function toggleFeature(id: HostFeature, enabled: boolean) {
  const current = ++version;
  const next = await api<FeatureState>(path, {
    method: "POST",
    body: JSON.stringify({ id, enabled }),
  });
  if (current === version) publish(next);
}
