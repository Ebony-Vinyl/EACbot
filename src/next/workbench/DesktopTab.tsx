import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { computerInventoryRequest } from "@/lib/computer-requests";
import { t } from "@/lib/i18n";
import { useStore } from "@/state/store";
import { createApiClient, remoteMachine } from "../../../packages/client-runtime/http";
import type { RemoteHostCatalogEntry } from "../../../shared/remote-host";
import { RemoteWorkspaceDesktop } from "../settings/RemoteWorkspaceDesktop";
import { MachinePicker } from "./MachinePicker";

type Desktop = { key: string; host: RemoteHostCatalogEntry; workspace: RemoteHostCatalogEntry["workspaces"][number] };

async function inventory(signal: AbortSignal): Promise<Desktop[]> {
  let environment: string | undefined;
  if (remoteMachine) {
    const links = await createApiClient({ baseUrl: "/api/v1" }).request<{
      machines: { id: string; environment: string }[];
    }>("/machines", { signal });
    environment = links.machines.find(m => m.id === remoteMachine)?.environment;
    if (!environment) return [];
  }
  const response = await fetch(...computerInventoryRequest("vps", signal));
  if (!response.ok) throw new Error(String(response.status));
  const body = await response.json() as { hosts: RemoteHostCatalogEntry[] };
  return body.hosts.filter(h => !remoteMachine || h.environmentId === environment)
    .flatMap(host => host.workspaces.map(workspace => ({
      key: JSON.stringify([host.id, workspace.id]), host, workspace,
    })));
}

export function DesktopTab() {
  const { state, dispatch } = useStore();
  const [list, setList] = useState<Desktop[]>();
  const [selected, select] = useState("");
  const [attempt, retry] = useState(0);
  const [failure, fail] = useState("");
  useEffect(() => {
    if (state.appSettingsOpen) return;
    const controller = new AbortController();
    setList(undefined);
    fail("");
    void inventory(AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])).then(rows => {
      if (controller.signal.aborted) return;
      setList(rows);
      select(previous => previous || (rows.length === 1 ? rows[0].key : ""));
    }).catch(error => {
      if (!controller.signal.aborted) fail(t(["401", "403"].includes(error.message) ? "cloudComputer.forbidden" : "desktopViewer.disconnected"));
    });
    return () => controller.abort();
  }, [attempt, state.appSettingsOpen]);
  const current = list?.find(row => row.key === selected);
  const ready = current && current.host.connection !== "unavailable" && current.workspace.state === "running";
  return <>
    <div className="flex flex-wrap items-center gap-2 p-2">
      <select className="max-w-full bg-raised text-ink" aria-label={t("sidebar.nav.computers")} value={current?.key ?? ""}
        onChange={event => select(event.target.value)}>
        <option value="">选择云电脑</option>
        {list?.map(row => <option key={row.key} value={row.key}>{row.host.label} · {row.workspace.name} · {row.workspace.state}</option>)}
      </select>
      <Button onClick={() => retry(n => n + 1)}>{t("workspaces.refresh")}</Button>
      {!remoteMachine && <Button onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "resources", computerConnection: true })}>{t("cloudComputer.configure")}</Button>}
      {!remoteMachine && current?.host.environmentId &&
        <MachinePicker key={current.host.environmentId} environment={current.host.environmentId} />}
    </div>
    {ready ? <div className="relative min-h-0 flex-1">
      <RemoteWorkspaceDesktop key={current.key} hostId={current.host.id} workspaceId={current.workspace.id} presentation="screen" />
    </div> : <p className="m-auto text-ink-secondary" role="status">
      {failure || (!list ? t("desktopViewer.connecting") : list.length && !current ? "请选择要查看的云电脑" : t("cloudComputer.unavailable"))}
    </p>}
  </>;
}
