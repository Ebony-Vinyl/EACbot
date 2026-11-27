import { useEffect, useRef, useState } from "react";
import type { RemoteHostCatalogEntry } from "../../../shared/remote-host";
import { computerInventoryRequest } from "@/lib/computer-requests";
import { t } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { useStore } from "@/state/store";
import { RemoteWorkspaceDesktop } from "./RemoteWorkspaceDesktop";

type Screen =
  | { status: "loading" }
  | { status: "unavailable"; forbidden: boolean }
  | { status: "ready"; hostId: string; workspaceId: string };

export function CloudComputerScreen() {
  const { state, dispatch } = useStore();
  const [screen, setScreen] = useState<Screen>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const redirected = useRef(false);
  useEffect(() => {
    if (state.appSettingsOpen) return;
    const controller = new AbortController();
    setScreen({ status: "loading" });
    void (async () => {
      try {
        const response = await fetch(...computerInventoryRequest("vps", controller.signal));
        if (!response.ok) {
          if (!controller.signal.aborted) setScreen({ status: "unavailable", forbidden: response.status === 403 });
          return;
        }
        const body = await response.json() as { hosts?: RemoteHostCatalogEntry[] };
        const computer = body.hosts?.filter(host => host.connection !== "unavailable")
          .flatMap(host => host.workspaces.map(workspace => ({ hostId: host.id, workspace })))
          .find(({ workspace }) => workspace.state === "running");
        if (!controller.signal.aborted) setScreen(computer
          ? { status: "ready", hostId: computer.hostId, workspaceId: computer.workspace.id }
          : { status: "unavailable", forbidden: false });
      } catch {
        if (!controller.signal.aborted) setScreen({ status: "unavailable", forbidden: false });
      }
    })();
    return () => controller.abort();
  }, [attempt, state.appSettingsOpen]);
  useEffect(() => {
    if (state.appSettingsOpen) {
      redirected.current = true;
      return;
    }
    if (screen.status !== "unavailable" || screen.forbidden || redirected.current) return;
    redirected.current = true;
    dispatch({ type: "toggleAppSettings", open: true, section: "resources", computerConnection: true });
  }, [dispatch, screen, state.appSettingsOpen]);

  return <section aria-label={t("sidebar.nav.computers")} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-inset" data-testid="cloud-computer-screen">
    {screen.status === "ready"
      ? <RemoteWorkspaceDesktop key={`${screen.hostId}/${screen.workspaceId}`} hostId={screen.hostId} workspaceId={screen.workspaceId} presentation="screen" />
      : <div className="m-auto flex flex-col items-center gap-3 p-6 text-center text-sm text-ink-secondary">
        <p role={screen.status === "unavailable" ? "alert" : "status"}>{t(screen.status === "loading" ? "desktopViewer.connecting" : screen.forbidden ? "cloudComputer.forbidden" : "cloudComputer.unavailable")}</p>
        {screen.status === "unavailable" && <div className="flex flex-wrap justify-center gap-2">
          {!screen.forbidden && <Button variant="primary" onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "resources", computerConnection: true })}>{t("cloudComputer.configure")}</Button>}
          <Button onClick={() => setAttempt(value => value + 1)}>{t("desktopViewer.reconnect")}</Button>
        </div>}
      </div>}
  </section>;
}
