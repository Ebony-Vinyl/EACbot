export interface PeripheralSnapshotLoad<Key extends string = string> {
  key: Key;
  load: () => Promise<void>;
}

function normalizeSnapshotFailure(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

export async function loadSnapshotBoundary<Key extends string>(
  loadChat: () => Promise<void>,
  peripherals: readonly PeripheralSnapshotLoad<Key>[],
  onPeripheralFailure: (part: PeripheralSnapshotLoad<Key>, error: Error) => void,
): Promise<boolean> {
  const [chat, ...settledPeripherals] = await Promise.allSettled([
    loadChat(),
    ...peripherals.map((part) => part.load()),
  ]);
  settledPeripherals.forEach((result, index) => {
    if (result.status === "rejected") {
      onPeripheralFailure(peripherals[index]!, normalizeSnapshotFailure(result.reason));
    }
  });
  return chat.status === "fulfilled";
}

export type PeripheralKey = "instances" | "config" | "routines" | "webhooks" | "notifications" | "announcements";
export type PeripheralPart = {
  key: PeripheralKey;
  request: () => Promise<() => void>;
};

export function createPeripheralRefresh(
  onFailure: (key: PeripheralKey) => void,
  cloudAsleep: () => boolean,
  onCloudPower: (callback: (asleep: boolean) => void) => () => void,
) {
  let alive = true;
  const waiting = new Set<() => void>();
  type PeripheralRefresh = {
    attempt: number;
    generation: number;
    timer: ReturnType<typeof setTimeout> | null;
    version: number;
  };
  const peripheralRefresh = new Map<PeripheralKey, PeripheralRefresh>();
  const refreshState = (key: PeripheralKey) => {
    let current = peripheralRefresh.get(key);
    if (!current) {
      current = { attempt: 0, generation: 0, timer: null, version: 0 };
      peripheralRefresh.set(key, current);
    }
    return current;
  };
  const schedulePeripheralRetry = (part: PeripheralPart, error?: Error) => {
    if (!alive) return;
    const refresh = refreshState(part.key);
    if (refresh.timer) return;
    if (error !== undefined) {
      onFailure(part.key);
      console.warn(`snapshot: ${part.key} refresh failed; retrying`, error);
    }
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(refresh.attempt, 5));
    refresh.attempt += 1;
    refresh.timer = setTimeout(() => {
      refresh.timer = null;
      const retry = () =>
        void loadPeripheral(part, true).catch((nextError) => schedulePeripheralRetry(part, nextError));
      // A Cloud home asleep: retry once it is awake again, never wake it for this.
      if (!cloudAsleep()) return retry();
      const stop = onCloudPower((asleep) => {
        if (!asleep) {
          stop();
          waiting.delete(stop);
          if (alive) retry();
        }
      });
      waiting.add(stop);
    }, delay);
  };
  const loadPeripheral = async (part: PeripheralPart, protectLiveFrames: boolean): Promise<void> => {
    const refresh = refreshState(part.key);
    if (refresh.timer) {
      clearTimeout(refresh.timer);
      refresh.timer = null;
    }
    const generation = ++refresh.generation;
    const version = refresh.version;
    try {
      const apply = await part.request();
      if (!alive || refresh.generation !== generation) return;
      // A retry must never replace a live patch that arrived after its request began.
      if (protectLiveFrames && refresh.version !== version) {
        schedulePeripheralRetry(part);
        return;
      }
      apply();
      refresh.attempt = 0;
    } catch (error) {
      // A newer refresh owns this lane now.
      if (!alive || refresh.generation !== generation) return;
      throw normalizeSnapshotFailure(error);
    }
  };
  const bumpPeripheralVersion = (...keys: PeripheralKey[]) => {
    for (const key of keys) refreshState(key).version += 1;
  };

  return {
    schedulePeripheralRetry,
    loadPeripheral,
    bumpPeripheralVersion,
    dispose() {
      alive = false;
      for (const refresh of peripheralRefresh.values()) if (refresh.timer) clearTimeout(refresh.timer);
      for (const stop of waiting) stop();
      waiting.clear();
    },
  };
}

export function shellStream<Frame>(
  loadAll: () => Promise<boolean>,
  handleFrame: (frame: Frame) => void,
  compact: (frame: Frame) => Frame,
) {
  let alive = true;

  let hydrated = false;
  let hydrationPromise: Promise<boolean> | null = null;
  let rehydrateRequested = false;
  const pendingFrames: Frame[] = [];

  const hydrate = (): Promise<boolean> => {
    if (hydrationPromise) {
      rehydrateRequested = true;
      return hydrationPromise;
    }
    hydrated = false;
    hydrationPromise = (async () => {
      let loaded = false;
      do {
        rehydrateRequested = false;
        loaded = await loadAll();
      } while (alive && rehydrateRequested);
      if (!alive || !loaded) return false;
      hydrated = true;
      for (const frame of pendingFrames.splice(0)) handleFrame(frame);
      return true;
    })().finally(() => {
      hydrationPromise = null;
    });
    return hydrationPromise;
  };
  const hydrationFallback = setTimeout(hydrate, 1_000);

  return {
    reset() {
      clearTimeout(hydrationFallback);
      pendingFrames.length = 0;
      return hydrate();
    },
    receive(frame: Frame) {
      if (!alive) return;
      if (hydrated) handleFrame(frame);
      else pendingFrames.push(compact(frame));
    },
    close() {
      alive = false;
      clearTimeout(hydrationFallback);
      pendingFrames.length = 0;
    },
  };
}
