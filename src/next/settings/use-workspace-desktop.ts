import { useEffect, useRef, useState } from "react";
import { DESKTOP_VIEWER_CONNECTION } from "../../../shared/desktop-viewer";
import { workspaceRequest } from "./workspace-request";

type Session = { sessionId: string; viewerUrl: string };
type Desktop = { status: "connecting" | "disconnected"; error?: string } | { status: "viewing"; session: Session };

const HEARTBEAT_INTERVAL = 20_000;
const VIEWER_CONNECTION_TIMEOUT = 50_000;
const RECONNECT_WINDOW = 90_000;

function post(url: string, body: object, timeout: number, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(timeout);
  return workspaceRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    keepalive: !signal,
  });
}

const sessionPath = (id: string, action: "renew" | "close") => `/api/computers/desktop-sessions/${encodeURIComponent(id)}/${action}`;
const closeSession = (id: string) => post(sessionPath(id, "close"), {}, 5_000).then(response => response.ok, () => false);

function viewerUrl(body: { hostId?: unknown; workspaceId?: unknown; viewerUrl?: unknown }, hostId: string, workspaceId: string, screen: boolean): string {
  if (body.hostId !== hostId || body.workspaceId !== workspaceId || typeof body.viewerUrl !== "string" || !body.viewerUrl.startsWith("/desktop-viewer#")) {
    throw new Error("服务器返回的桌面地址不匹配。");
  }
  const viewer = new URL(body.viewerUrl, window.location.origin);
  const params = new URLSearchParams(viewer.hash.slice(1));
  const botId = params.get("botId");
  if (!botId || !/^[\w-]+$/.test(botId) || params.get("target") !== `vps/${botId}` || !/^[A-Za-z0-9_-]{16,120}$/.test(params.get("controlLeaseId") ?? "")) {
    throw new Error("桌面地址缺少有效控制租约。");
  }
  params.set("managed", "1");
  if (screen) params.set("presentation", "screen");
  return `${viewer.pathname}#${params}`;
}

const retryable = (status: number) => status === 409 || status === 408 || status === 429 || status >= 500;

export function useWorkspaceDesktop(hostId: string, workspaceId: string, requested: boolean, screen: boolean) {
  const [desktop, setDesktop] = useState<Desktop>({ status: "connecting" });
  const frame = useRef<HTMLIFrameElement>(null);
  const reconnect = useRef<() => void>(() => undefined);

  useEffect(() => {
    setDesktop({ status: "connecting" });
    if (!requested) return;

    let session: Session | undefined;
    let retiring: string | undefined;
    let closing: Promise<void> | undefined;
    let operation: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pageAway = false;
    let stopped = false;
    let retryUntil = 0;
    let delay = 1_000;
    const target = { hostId, workspaceId };
    const available = () => !stopped && !pageAway && !document.hidden && navigator.onLine;
    const startLater = (callback: () => void, ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(callback, ms);
    };

    function releaseRetired() {
      if (closing || !retiring) return closing;
      const id = retiring;
      closing = closeSession(id).then(released => {
        if (released && retiring === id) retiring = undefined;
        closing = undefined;
      });
      return closing;
    }

    function dropConnection() {
      clearTimeout(timer);
      operation?.abort();
      operation = undefined;
      if (session) {
        retiring = session.sessionId;
        session = undefined;
        void releaseRetired();
      }
    }

    function recover(shouldRetry: boolean, error?: string) {
      dropConnection();
      if (!retryUntil) retryUntil = Date.now() + RECONNECT_WINDOW;
      if (!shouldRetry || !available() || Date.now() >= retryUntil) {
        setDesktop({ status: "disconnected", error });
        return;
      }
      setDesktop({ status: "connecting" });
      startLater(() => void join(), delay);
      delay = Math.min(delay * 2, 8_000);
    }

    async function join() {
      if (!available() || operation || session) return;
      setDesktop({ status: "connecting" });
      const request = new AbortController();
      operation = request;
      let id: string | undefined;
      try {
        await releaseRetired();
        if (request.signal.aborted) return;
        const path = `/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/join`;
        const response = await post(path, {}, 120_000, request.signal);
        if (!response.ok) {
          if (!request.signal.aborted) recover(retryable(response.status), `无法打开桌面（${response.status}）`);
          return;
        }
        const body = await response.json();
        if (typeof body?.sessionId === "string" && /^[a-f0-9-]{36}$/.test(body.sessionId)) id = body.sessionId;
        if (!id) throw new Error("服务器返回无效会话。");
        if (request.signal.aborted) return;
        session = { sessionId: id, viewerUrl: viewerUrl(body, hostId, workspaceId, screen) };
        setDesktop({ status: "viewing", session });
        startLater(() => recover(true), VIEWER_CONNECTION_TIMEOUT);
      } catch (error) {
        if (!request.signal.aborted) recover(error instanceof TypeError || error instanceof DOMException, error instanceof Error ? error.message : undefined);
      } finally {
        if (id && session?.sessionId !== id) void closeSession(id);
        if (operation === request) operation = undefined;
      }
    }

    async function renew() {
      if (!session || !available() || operation) return;
      const request = new AbortController();
      operation = request;
      try {
        const response = await post(sessionPath(session.sessionId, "renew"), target, 8_000, request.signal);
        if (request.signal.aborted) return;
        if (response.ok) startLater(() => void renew(), HEARTBEAT_INTERVAL);
        else recover(retryable(response.status));
      } catch {
        if (!request.signal.aborted) recover(true);
      } finally {
        if (operation === request) operation = undefined;
      }
    }

    function viewerMessage(event: MessageEvent) {
      const viewer = frame.current?.contentWindow;
      if (!session || !available() || !viewer || event.source !== viewer || event.origin !== window.location.origin) return;
      if (event.data?.type !== DESKTOP_VIEWER_CONNECTION) return;
      if (event.data.status === "connected") {
        retryUntil = 0;
        delay = 1_000;
        startLater(() => void renew(), HEARTBEAT_INTERVAL);
      } else if (event.data.status === "disconnected" || event.data.status === "invalid") {
        recover(event.data.status === "disconnected");
      }
    }

    function suspend() {
      dropConnection();
      setDesktop({ status: "disconnected" });
    }

    function resume() {
      if (!available() || session || operation) return;
      clearTimeout(timer);
      retryUntil = 0;
      delay = 1_000;
      void join();
    }

    const visibility = () => { if (document.hidden) suspend(); else resume(); };
    const hide = () => { pageAway = true; suspend(); };
    const show = (event: PageTransitionEvent) => { if (event.persisted) { pageAway = false; resume(); } };
    reconnect.current = resume;
    window.addEventListener("message", viewerMessage);
    window.addEventListener("online", resume);
    window.addEventListener("offline", suspend);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    document.addEventListener("visibilitychange", visibility);

    queueMicrotask(() => {
      if (stopped) return;
      if (available()) void join();
      else suspend();
    });

    return () => {
      stopped = true;
      dropConnection();
      window.removeEventListener("message", viewerMessage);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", suspend);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      document.removeEventListener("visibilitychange", visibility);
      reconnect.current = () => undefined;
    };
  }, [hostId, workspaceId, requested, screen]);

  return { desktop, frame, reconnect };
}
