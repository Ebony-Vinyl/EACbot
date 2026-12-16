import { useSyncExternalStore } from "react";

export const LIVE2D_KEY = "eac-live2d-enabled";
export const LIVE2D_MODEL_KEY = "eac-live2d-model";
export const DEFAULT_CHARACTER = "/characters/k01/";

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

const pluginKey="eac.plugins.live2d.enabled";
let enabled: boolean | undefined;
const listeners = new Set<() => void>();

function current(): boolean {
  if (enabled !== undefined) return enabled;
  try {
    const store=storage();
    if(!store)return false;
    const saved=store.getItem(pluginKey);
    if(saved!==null)return saved==="1";
    enabled=store.getItem(LIVE2D_KEY)==="1";
    store.setItem(pluginKey,enabled?"1":"0");
    return enabled;
  } catch {
    return false;
  }
}

function model(): string {
  try {
    return storage()?.getItem(LIVE2D_MODEL_KEY) || DEFAULT_CHARACTER;
  } catch {
    return DEFAULT_CHARACTER;
  }
}

export function setLive2dEnabled(value: boolean): void {
  enabled = value;
  try {
    storage()?.setItem(pluginKey, value ? "1" : "0");
  } catch {
    // private browsing: the choice stays session-only
  }
  notify();
}

export function useLive2dEnabled(): boolean {
  return useSyncExternalStore(subscribe, current);
}

export function useLive2dModel(): string {
  return useSyncExternalStore(subscribe, model);
}

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
