import { authSnapshot, subscribeAuth } from "./http";
import { connectLiveEvents, type LiveEventsHandlers, type LiveEventsHandle, type LiveEventStatus } from "./live";

type Subscriber = LiveEventsHandlers & { onSession?: (active: boolean) => void };
const subscribers = new Set<Subscriber>();
let connection: LiveEventsHandle | undefined;
let status: LiveEventStatus = "closed";
let unsubscribe: (() => void) | undefined;

function publish(send: (listener: Subscriber) => void) {
  const current = [...subscribers];
  for (const listener of current) {
    if (subscribers.has(listener)) send(listener);
  }
}

function setStatus(next: LiveEventStatus) {
  status = next;
  publish(listener => listener.onStatus?.(next));
}

function selected() {
  return [...subscribers].find(listener => listener.checkpoint);
}

function restart(credentials = true) {
  const initialCursor = credentials ? null : connection?.lastEventId();
  connection?.close();
  connection = undefined;
  const active = authSnapshot().status === "paired";
  if (credentials) publish(listener => listener.onSession?.(active));
  if (!active || subscribers.size === 0) return;
  const focus = selected();
  connection = connectLiveEvents({
    initialCursor,
    checkpoint: focus?.checkpoint,
    onHistory: frame => publish(listener => {
      if (listener.checkpoint?.().missionId === frame.missionId) listener.onHistory?.(frame);
    }),
    onEvent: event => publish(listener => listener.onEvent(event)),
    onResync: reason => publish(listener => listener.onResync(reason)),
    onShutdown: reason => publish(listener => listener.onShutdown?.(reason)),
    onStatus: setStatus,
  });
}

function wake() {
  connection?.wake();
}

let foreground: ((wake:()=>void)=>()=>void) | undefined;
let detach: (()=>void) | undefined;
export function installForeground(subscribe:(wake:()=>void)=>()=>void) {
  detach?.();
  foreground=subscribe;
  detach=subscribers.size ? subscribe(wake) : undefined;
}

export function subscribeLiveEvents(handlers: Subscriber) {
  const listener = { ...handlers };
  subscribers.add(listener);
  if (subscribers.size === 1) {
    unsubscribe = subscribeAuth(restart);
    globalThis.addEventListener?.("online", wake);
    detach=foreground?.(wake);
    restart();
  } else {
    listener.onSession?.(authSnapshot().status === "paired");
    listener.onStatus?.(status);
    if (selected() === listener) restart(false);
  }
  return () => {
    const focus = selected();
    if (!subscribers.delete(listener)) return;
    if (subscribers.size) {
      if (focus === listener) restart(false);
      return;
    }
    unsubscribe?.();
    unsubscribe = undefined;
    globalThis.removeEventListener?.("online", wake);
    detach?.();
    detach=undefined;
    connection?.close();
    connection = undefined;
    status = "closed";
  };
}
