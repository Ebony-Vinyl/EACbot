import { useEffect, useRef, useState } from "react";
import type { RemoteHostCatalogEntry } from "../../../shared/remote-host";
import { computerInventoryRequest } from "@/lib/computer-requests";
import { t } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { useStore } from "@/state/store";
import { RemoteWorkspaceDesktop } from "./RemoteWorkspaceDesktop";

type Screen =
  | { status: "loading" | "network-error" }
  | { status: "unavailable"; forbidden: boolean }
  | { status: "ready"; hostId: string; workspaceId: string };

export function CloudComputerScreen() {
  const { state, dispatch } = useStore();
  const [screen, setScreen] = useState<Screen>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const redirected = useRef(false);
  const retries = useRef(0);
  const retry = () => {
    retries.current = 0;
    setAttempt(value => value + 1);
  };
  useEffect(() => {
    if (state.appSettingsOpen) return;
    if (!navigator.onLine) {
      setScreen({ status: "network-error" });
      return;
    }
    const controller = new AbortController();
    setScreen({ status: "loading" });
    void (async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
        const response = await fetch(...computerInventoryRequest("vps", signal));
        if (!response.ok) {
          if (!controller.signal.aborted) setScreen(response.status === 401 || response.status === 403
            ? { status: "unavailable", forbidden: true }
            : { status: "network-error" });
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
        if (!controller.signal.aborted) setScreen({ status: "network-error" });
      }
    })();
    return () => controller.abort();
  }, [attempt, state.appSettingsOpen]);
  useEffect(() => {
    if (screen.status !== "network-error" || state.appSettingsOpen) return;
    const online = () => {
      if (document.hidden) return;
      retries.current = 0;
      setAttempt(value => value + 1);
    };
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", online);
    const timer = navigator.onLine && !document.hidden && retries.current < 4
      ? setTimeout(() => {
        if (!navigator.onLine || document.hidden) return;
        retries.current++;
        setAttempt(value => value + 1);
      }, 1000 * 2 ** retries.current)
      : undefined;
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", online);
    };
  }, [screen.status, state.appSettingsOpen]);
  useEffect(() => {
    if (state.appSettingsOpen) {
      redirected.current = true;
      return;
    }
    if (screen.status !== "unavailable" || screen.forbidden || redirected.current) return;
    redirected.current = true;
    dispatch({ type: "toggleAppSettings", open: true, section: "resources", computerConnection: true });
  }, [dispatch, screen, state.appSettingsOpen]);

  const status = screen.status === "loading" ? "desktopViewer.connecting"
    : screen.status === "network-error" ? "desktopViewer.disconnected"
      : screen.status === "unavailable" && screen.forbidden ? "cloudComputer.forbidden" : "cloudComputer.unavailable";

  return <section aria-label={t("sidebar.nav.computers")} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-inset" data-testid="cloud-computer-screen">
    {screen.status === "ready"
      ? <RemoteWorkspaceDesktop key={`${screen.hostId}/${screen.workspaceId}`} hostId={screen.hostId} workspaceId={screen.workspaceId} presentation="screen" />
      : <div className="m-auto flex flex-col items-center gap-3 p-6 text-center text-sm text-ink-secondary">
        <p role={screen.status === "loading" ? "status" : "alert"}>{t(status)}</p>
        {screen.status !== "loading" && <div className="flex flex-wrap justify-center gap-2">
          {screen.status === "unavailable" && !screen.forbidden && <Button variant="primary" onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "resources", computerConnection: true })}>{t("cloudComputer.configure")}</Button>}
          <Button onClick={retry}>{t("desktopViewer.reconnect")}</Button>
        </div>}
      </div>}
  </section>;
}
