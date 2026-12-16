import { readable } from "./device-grants.ts";
import type { IdentityService } from "../identity/service.ts";
import { resumeMission } from "./mission-resume.ts";
import type { MissionPort } from "./ports.ts";
import type { EventHub, Notification } from "../events/hub.ts";
import type { RequestContext, RouteResult } from "./context.ts";
import { ApiError } from "./errors.ts";
import type { Router } from "./router.ts";
import { SseStream } from "./sse.ts";

export interface EventsRouteOptions {
  readonly identity?: IdentityService;
  readonly events: EventHub;
  readonly missions?: MissionPort;
  readonly now: () => string;
  readonly heartbeatMs?: number;
  readonly retryMs?: number;
}

/** `GET /api/v1/events`, reachable with a device bearer or an events ticket.
 *
 * Reconnect order is: replay from `Last-Event-ID`, then live. When the cursor
 * is older than the retained window the server sends one `stream.resync` and
 * the client refetches a snapshot; the stream is never allowed to look
 * contiguous when it is not. */
export function registerEventsRoute(router: Router, options: EventsRouteOptions): void {
  router.streamGet("/api/v1/events", "readonly", (context) => openEventsStream(context, options));
}

function openEventsStream(context: RequestContext, options: EventsRouteOptions): RouteResult {
  if (!context.caller) throw new ApiError("unauthenticated", "a session is required", 401);
  const missionId = context.query.get("mission");
  const missions = options.missions;
  const caller = context.caller;
  const visible = (id?:string) => caller.scope==="owner" || !!id && !!missions && readable(missions,caller,id);
  if (missionId && !visible(missionId)) throw new ApiError("forbidden","任务未授权",403);
  const requested = lastEventId(context);
  const replay = options.events.replay(requested);
  const sse = new SseStream(context.res, {
    now: options.now,
    ...(options.heartbeatMs !== undefined ? { heartbeatMs: options.heartbeatMs } : {}),
    ...(options.retryMs !== undefined ? { retryMs: options.retryMs } : {}),
  });
  const untrack = context.track(sse);
  const detach = options.identity?.onGrantChange(id=>{ if (!id || id===caller.sessionId) sse.close(); });
  if(detach) context.res.on("close",detach);

  function deliver(event: Notification) {
    if (visible(event.missionId)) sse.send(event);
    else if (!event.missionId && (event.kind === "server.shutdown" || event.kind === "stream.resync")) {
      const {kind, cursor, at} = event;
      sse.send({kind, cursor, at});
    }
  }
  if (replay.resync) sse.resync(replay.cursor, "cursor_too_old");
  else for (const notification of replay.notifications) deliver(notification);

  const history = missionId && missions?.getMission(missionId) ? streamHistory(missions, missionId, context.query, sse,()=>visible(missionId)) : undefined;
  if (history) context.res.on("close", history.close);
  const subscription = options.events.subscribe((notification: Notification) => {
    deliver(notification);
    if (notification.missionId === missionId) history?.schedule();
    if (notification.kind === "server.shutdown") sse.close();
  });
  context.res.on("close", () => subscription.close());
  context.res.on("close", untrack);
  return { status: 200, handled: true };
}

function lastEventId(context: RequestContext): string | undefined {
  const header = context.req.headers["last-event-id"];
  const fromHeader = Array.isArray(header) ? header[0] : header;
  if (fromHeader !== undefined && fromHeader.length > 0) return fromHeader;
  const fromQuery = context.query.get("lastEventId");
  return fromQuery !== null && fromQuery.length > 0 ? fromQuery : undefined;
}

function streamHistory(port: MissionPort, id: string, query: URLSearchParams, sse: SseStream, visible:()=>boolean) {
  const start = Number(query.get("since"));
  let since = Number.isSafeInteger(start) && start > 0 ? start : 0;
  let anchor = query.get("anchor");
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    timer = undefined;
    if (sse.closed || !visible()) return;
    try {
      const page = resumeMission(port, id, since, anchor);
      sse.history({ missionId: id, since, anchor, page });
      since = page.nextSeq;
      anchor = page.events.at(-1)?.eventId ?? (page.mode === "snapshot" ? null : anchor);
    } catch {
      sse.close();
    }
  }
  flush();
  return {
    schedule() { timer ??= setTimeout(flush, 16); },
    close() { clearTimeout(timer); },
  };
}
