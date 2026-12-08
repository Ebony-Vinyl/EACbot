import { useState } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { useWorkspaceDesktop } from "./use-workspace-desktop";

export function RemoteWorkspaceDesktop({ hostId, workspaceId, presentation = "panel" }: { hostId: string; workspaceId: string; presentation?: "panel" | "screen" }) {
  const [requested, setRequested] = useState(false);
  const screen = presentation === "screen";
  const { desktop, frame, reconnect } = useWorkspaceDesktop(hostId, workspaceId, screen || requested, screen);
  const iframe = desktop.status === "viewing" && <iframe
    key={desktop.session.sessionId}
    ref={frame}
    title={t("desktopViewer.title")}
    src={desktop.session.viewerUrl}
    className={screen ? "absolute inset-0 h-full w-full border-0" : "h-[max(320px,calc(100dvh-350px))] min-h-[320px] w-full rounded-xl border border-hairline bg-raised"}
    allow="fullscreen"
  />;

  if (screen) return <section aria-label={t("desktopViewer.title")} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
    {iframe || <div className="m-auto flex flex-col items-center gap-3 p-6 text-center text-sm text-ink-secondary">
      <p role={desktop.status === "disconnected" ? "alert" : "status"}>{t(desktop.status === "disconnected" ? "desktopViewer.disconnected" : "desktopViewer.connecting")}</p>
      {desktop.status === "disconnected" && <Button onClick={() => reconnect.current()}>{t("desktopViewer.reconnect")}</Button>}
    </div>}
  </section>;

  return <section aria-label="实时桌面" className="flex min-h-0 flex-col gap-3">
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => setRequested(open => !open)}>{requested ? "退出桌面控制" : "打开实时桌面"}</Button>
      {requested && desktop.status === "disconnected" && <Button onClick={() => reconnect.current()}>{t("desktopViewer.reconnect")}</Button>}
    </div>
    {requested && desktop.status === "connecting" && <p role="status" className="text-sm text-ink-secondary">{t("desktopViewer.connecting")}</p>}
    {requested && desktop.status === "disconnected" && <p role="alert" className="text-sm text-danger">{desktop.error ?? t("desktopViewer.disconnected")}</p>}
    {requested && iframe}
  </section>;
}
