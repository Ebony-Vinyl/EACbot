import { RemoveRemoteWorkspace } from "./RemoveRemoteWorkspace";
import { CreateRemoteWorkspace } from "./CreateRemoteWorkspace";
import { RemoteWorkspaceStatus } from "./RemoteWorkspaceStatus";
import { RemoteWorkspaceBinding } from "./RemoteWorkspaceBinding";
import { RemoteHostSetup } from "./RemoteHostSetup";
import { RemoteHostNode } from "./RemoteHostNode";
import { useEffect, useRef, useState } from "react";
import type { RemoteHostCatalogEntry } from "../../../shared/remote-host";
import { computerInventoryRequest } from "@/lib/computer-requests";
import { Button } from "@/components/ui/button";

const CONNECTION = { online: "已连接", unknown: "待确认", unavailable: "连接不可用" };
const STATES: Record<string, string> = { unprovisioned: "尚未部署", running: "运行中", exited: "已停止", created: "已创建", restarting: "重启中", removing: "移除中", paused: "已暂停", dead: "异常", unknown: "未知" };

export function RemoteHostInventory() {
  const [selected, setSelected] = useState<{ hostId: string; workspaceId: string } | null>(null);
  const [hosts, setHosts] = useState<readonly RemoteHostCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const response = await fetch(...computerInventoryRequest("vps", controller.signal));
        if (!response.ok) throw new Error(response.status === 403 ? "当前账号没有查看云电脑的权限。" : `读取服务器失败（${response.status}）`);
        const body = await response.json() as { hosts?: RemoteHostCatalogEntry[]; problem?: string | null };
        if (!Array.isArray(body.hosts)) throw new Error("服务器尚不支持主机目录，请更新服务端。");
        if (generation.current !== current || controller.signal.aborted) return;
        setHosts(body.hosts);
        setError(body.problem ?? null);
      } catch (cause) {
        if (generation.current !== current || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "无法读取服务器。");
      } finally {
        if (generation.current === current && !controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [revision]);
  const selectedHost = hosts.find(host => host.id === selected?.hostId);
  const selectedWorkspace = selectedHost?.workspaces.find(workspace => workspace.id === selected?.workspaceId);
  const detail = selected && <section aria-label="工作区详情" className="flex min-w-0 flex-1 flex-col gap-4 p-4 md:p-6">
    <header className="flex items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{selectedWorkspace?.name ?? "工作区不可用"}</h2>
      <Button onClick={() => { setSelected(null); setRevision(value => value + 1); }}>返回服务器列表</Button>
    </header>
    {selectedHost && selectedWorkspace ? <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-secondary">
      <dt>服务器</dt><dd className="break-all">{selectedHost.label}</dd>
      <dt>助手绑定</dt><dd>{selectedWorkspace.botId ? "已绑定助手" : "尚未绑定助手"}</dd>
    </dl> : <p role="alert">此工作区已不在当前服务器目录中，请返回列表刷新。</p>}
    {selectedHost && selectedWorkspace && <RemoteWorkspaceStatus key={`${selected.workspaceId}:${selectedWorkspace.revision}`} hostId={selected.hostId} workspaceId={selected.workspaceId} name={selectedWorkspace.name} onContainerObserved={state => setHosts(current => current.map(host => host.id !== selected.hostId ? host : { ...host, workspaces: host.workspaces.map(workspace => workspace.id !== selected.workspaceId ? workspace : { ...workspace, state: state === "stopped" ? "exited" : state === "missing" ? "unprovisioned" : "running" }) }))} />}
    <details className="border-t border-hairline pt-4 text-sm"><summary className="cursor-pointer text-ink-secondary">工作区设置</summary>
    {selectedWorkspace?.revision !== undefined && <RemoteWorkspaceBinding key={selected.workspaceId} hostId={selected.hostId} workspaceId={selected.workspaceId} onChanged={() => setRevision(value => value + 1)} />}
    {selectedWorkspace?.revision !== undefined && <RemoveRemoteWorkspace hostId={selected.hostId} workspaceId={selected.workspaceId} name={selectedWorkspace.name} revision={selectedWorkspace.revision} onRemoved={() => { setSelected(null); setRevision(value => value + 1); }} />}
    </details>
  </section>;
  return <section aria-label="云电脑工作区" className="flex min-h-[70vh] min-w-0 flex-col overflow-hidden rounded-2xl border border-hairline bg-surface md:flex-row">
    <aside className="shrink-0 border-b border-hairline bg-raised/30 p-4 md:w-64 md:border-b-0 md:border-r">
    <header className="flex flex-wrap items-center justify-between gap-3 pb-5">
      <h2 className="text-base font-semibold">云电脑工作区</h2>
      <Button disabled={loading} onClick={() => setRevision(value => value + 1)}>{loading ? "读取中…" : "刷新工作区"}</Button>
    </header>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <div aria-busy={loading} className="flex flex-col gap-5">
      {hosts.map(host => <article key={host.id} className="min-w-0">
        <h3 className="break-words font-medium">{host.label}</h3>
        <p className="text-sm text-ink-secondary">{CONNECTION[host.connection]}</p>
        {host.workspaces.length === 0 ? <p className="mt-3 text-sm text-ink-secondary">尚无已管理的工作区</p> : <ul className="mt-3 space-y-2">
          {host.workspaces.map(workspace => <li key={workspace.id} className={`flex flex-col gap-1 rounded-lg p-3 ${selected?.hostId === host.id && selected.workspaceId === workspace.id ? "bg-raised ring-1 ring-hairline" : "hover:bg-raised"}`}>
            <button type="button" aria-current={selected?.hostId === host.id && selected.workspaceId === workspace.id ? "page" : undefined} className="min-w-0 break-words text-left underline-offset-4 hover:underline focus-visible:underline" onClick={() => setSelected({ hostId: host.id, workspaceId: workspace.id })}>{workspace.name}</button>
            <span className="text-sm text-ink-secondary">{STATES[workspace.state] ?? "未知"}</span>
          </li>)}
        </ul>}
        <details className="mt-3 text-sm text-ink-secondary"><summary className="cursor-pointer">管理服务器</summary>
        <CreateRemoteWorkspace hostId={host.id} onCreated={() => setRevision(value => value + 1)} />
        {host.source === "environment" && <RemoteHostSetup hostId={host.id} />}
        {host.source === "environment" && <RemoteHostNode hostId={host.id} />}
        </details>
      </article>)}
    </div>
    {!loading && !error && hosts.length === 0 && <p className="text-sm text-ink-secondary">尚未配置 VPS 桌面服务器。</p>}
    </aside>
    {detail || <div className="flex min-h-80 flex-1 flex-col items-center justify-center gap-3 p-8 text-center"><h3 className="text-xl font-medium">你的云端工作空间</h3><p className="text-sm text-ink-secondary">从左侧选择工作区，打开桌面、文件或终端。</p></div>}
  </section>;
}
