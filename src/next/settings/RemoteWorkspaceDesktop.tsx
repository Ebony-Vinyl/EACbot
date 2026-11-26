import { workspaceRequest } from "./workspace-request";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

interface Session { sessionId: string; viewerUrl: string }
const post = (url: string, body: unknown = {}, timeout = 30_000) => workspaceRequest(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true, signal: AbortSignal.timeout(timeout) });
const close = (session: Session) => post(`/api/computers/desktop-sessions/${encodeURIComponent(session.sessionId)}/close`).catch(() => undefined);

export function RemoteWorkspaceDesktop({ hostId, workspaceId, presentation = "panel" }: { hostId: string; workspaceId: string; presentation?: "panel" | "screen" }) {
  const [session, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opening = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function renew() {
      try {
        const response = await post(`/api/computers/desktop-sessions/${encodeURIComponent(session!.sessionId)}/renew`, { hostId, workspaceId });
        if (!response.ok) throw new Error("桌面控制会话已失效，请重新连接。");
        if (!cancelled) timer = setTimeout(renew, 20_000);
      } catch {
        if (!cancelled) { setSession(null); setError("连接已中断，桌面控制已退出。请重新连接。"); }
      }
    }
    timer = setTimeout(renew, 20_000);
    const leave = () => { void close(session); };
    window.addEventListener("pagehide", leave);
    return () => { cancelled = true; clearTimeout(timer); window.removeEventListener("pagehide", leave); leave(); };
  }, [session, hostId, workspaceId]);
  const open = useCallback(async () => {
    if (opening.current) return;
    opening.current = true; setBusy(true); setError(null);
    const current = generation.current;
    let created: Session | null = null;
    try {
      const response = await post(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/join`, {}, 120_000);
      if (!response.ok) throw new Error(`无法打开桌面（${response.status}）`);
      const body = await response.json();
      if (typeof body.sessionId !== "string" || !/^[a-f0-9-]{36}$/.test(body.sessionId)) throw new Error("服务器返回无效会话。");
      created = { sessionId: body.sessionId, viewerUrl: body.viewerUrl };
      if (body.hostId !== hostId || body.workspaceId !== workspaceId || typeof body.viewerUrl !== "string" || !body.viewerUrl.startsWith("/desktop-viewer#")) throw new Error("服务器返回的桌面地址不匹配。");
      const viewer = new URL(body.viewerUrl, window.location.origin);
      const params = new URLSearchParams(viewer.hash.slice(1));
      const botId = params.get("botId");
      if (!botId || !/^[\w-]+$/.test(botId) || params.get("target") !== `vps/${botId}` || !/^[A-Za-z0-9_-]{16,120}$/.test(params.get("controlLeaseId") ?? "")) throw new Error("桌面地址缺少有效控制租约。");
      if (presentation === "screen") {
        params.set("presentation", "screen");
        viewer.hash = params.toString();
        created.viewerUrl = viewer.pathname + viewer.hash;
      }
      if (generation.current !== current) { void close(created); return; }
      setSession(created);
    } catch (cause) {
      if (created) void close(created);
      if (generation.current === current) setError(cause instanceof Error ? cause.message : "无法打开桌面。");
    } finally {
      if (generation.current === current) { opening.current = false; setBusy(false); }
    }
  }, [hostId, workspaceId, presentation]);
  useEffect(() => {
    const current = ++generation.current;
    setSession(null); setBusy(false); setError(null); opening.current = false;
    if (presentation === "screen") queueMicrotask(() => {
      if (generation.current === current) void open();
    });
    return () => { if (generation.current === current) generation.current++; };
  }, [presentation, open]);
  if (presentation === "screen") return <section aria-label={t("desktopViewer.title")} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
    {session
      ? <iframe title={t("desktopViewer.title")} src={session.viewerUrl} className="absolute inset-0 h-full w-full border-0" allow="fullscreen" />
      : <div className="m-auto flex flex-col items-center gap-3 p-6 text-center text-sm text-ink-secondary">
        <p role={error ? "alert" : "status"}>{t(error ? "desktopViewer.disconnected" : "desktopViewer.connecting")}</p>
        {error && <Button disabled={busy} onClick={() => void open()}>{t("desktopViewer.reconnect")}</Button>}
      </div>}
  </section>;
  return <section aria-label="实时桌面" className="flex min-h-0 flex-col gap-3">
    <div><Button disabled={busy} onClick={() => session ? setSession(null) : void open()}>{session ? "退出桌面控制" : busy ? "连接桌面中…" : "打开实时桌面"}</Button></div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {session && <iframe title="云电脑实时桌面" src={session.viewerUrl} className="h-[max(320px,calc(100dvh-350px))] min-h-[320px] w-full rounded-xl border border-hairline bg-raised" allow="fullscreen" />}
  </section>;
}
