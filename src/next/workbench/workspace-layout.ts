import { useCallback, useEffect, useRef, useState } from "react";
import {
  loadLayout,
  parseLayout,
  saveLayout,
  serializeLayout,
  type LayoutState,
  type StorageLike,
} from "./layout-storage";
import type { Mission } from "../../../packages/contracts/mission";

import { remoteMachine } from "../../../packages/client-runtime/http";
const preference = "eacbot.workbench.newLayout";
const prefix = "eacbot.workbench.workspace." + (remoteMachine ? remoteMachine + "." : "");
const last = prefix + "last";
type Views = Record<string, "conversation" | "terminal" | "split">;
type Entry = { layout: LayoutState; views: Views };
export function workspaceKey(m: Mission) {
  return JSON.stringify([m.environment.id, m.workspaceId ?? "default:" + m.environment.id]);
}
function read(store: StorageLike | null, key: string) {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
function restore(store: StorageLike | null, key: string): Entry {
  if (!key) return { layout: loadLayout(remoteMachine ? null : store), views: {} };
  try {
    const data = JSON.parse(read(store, prefix + key) ?? "null");
    const layout = parseLayout(data?.layout ?? null);
    const views: Views = {};
    for (const id of layout.openMissionIds) {
      const view = data?.views?.[id];
      if (view === "conversation" || view === "split" || view === "terminal") views[id] = view;
    }
    return { layout, views };
  } catch {
    return { layout: parseLayout(null), views: {} };
  }
}
export function useWorkspaceLayout(store: StorageLike | null) {
  const [state, set] = useState(() => {
    const key = read(store, preference) === "1" ? read(store, last) || "home" : "";
    return { key, entries: new Map([[key, restore(store, key)]]) };
  });
  const { key, entries } = state;
  const entry = entries.get(key)!;
  const saved = useRef(new Map<string, Entry>());
  const recent = useRef(read(store, last) || "home");
  useEffect(() => {
    if (key) recent.current = key;
    try {
      for (const [id, value] of entries) {
        if (saved.current.get(id) === value) continue;
        if (!id) saveLayout(remoteMachine ? null : store, value.layout);
        else
          store?.setItem(
            prefix + id,
            JSON.stringify({ layout: serializeLayout(value.layout), views: value.views }),
          );
        saved.current.set(id, value);
      }
      if (key && store) {
        store.setItem(last, key);
        const history = prefix + "recent";
        const previous: unknown = JSON.parse(store.getItem(history) ?? "null") ??
          Object.keys(store).filter(name=>name.startsWith(prefix+"[")).map(name=>name.slice(prefix.length));
        const ids = [key,...(Array.isArray(previous) ? previous.filter((id): id is string => typeof id === "string" && id.startsWith("[") && id !== key) : [])];
        for (const id of ids.slice(64)) {
          store.removeItem?.(prefix + id);

        }
        store.setItem(history,JSON.stringify(ids.slice(0,64)));
      }
      store?.setItem(preference, key ? "1" : "0");
    } catch {
      return;
    }
  }, [key, entries, store]);
  const change = useCallback(
    (target: string) => {
      const fallback = restore(store, target);
      set((current) =>
        current.entries.has(target)
          ? { ...current, key: target }
          : { key: target, entries: new Map(current.entries).set(target, fallback) },
      );
    },
    [store],
  );
  const update = useCallback((apply: (entry: Entry) => Entry, target?: string) => {
    set((current) => {
      const id = target ?? current.key;
      const before = current.entries.get(id);
      if (!before) return current;
      const after = apply(before);
      return before === after ? current : { ...current, entries: new Map(current.entries).set(id, after) };
    });
  }, []);
  const setLayout = useCallback(
    (apply: (layout: LayoutState) => LayoutState, target?: string) =>
      update((old) => {
        const layout = apply(old.layout);
        return layout === old.layout ? old : { ...old, layout };
      }, target),
    [update],
  );
  const setViews = useCallback(
    (apply: (views: Views) => Views, target?: string) =>
      update((old) => ({ ...old, views: apply(old.views) }), target),
    [update],
  );
  return {
    ...entry,
    key,
    setLayout,
    setViews,
    change,
    toggle: () => change(key ? "" : recent.current),
  };
}
