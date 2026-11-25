import { RemoteWorkspaceMigration } from "./RemoteWorkspaceMigration";
import { RemoteWorkspaceTerminal } from "./RemoteWorkspaceTerminal";
import { RemoteWorkspaceFiles } from "./RemoteWorkspaceFiles";
import { RemoteWorkspaceCommand } from "./RemoteWorkspaceCommand";
import { RemoteWorkspaceDesktop } from "./RemoteWorkspaceDesktop";
import { RemoteWorkspacePreview } from "./RemoteWorkspacePreview";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

interface Observation {
  hostId: string;
  workspaceId: string;
  revision?: number;
  migration?: { phase: string } | null;
  status: { container?: "running" | "stopped" | "missing"; mounts?: "none" | "workspace" | "unsafe" | "unknown"; ready: boolean; desktopReady: boolean; problem: string | null; desktop_error: string | null };
}

export function RemoteWorkspaceStatus({ hostId, workspaceId, name, onContainerObserved }: { hostId: string; workspaceId: string; name?: string; onContainerObserved?: (state: "running" | "stopped" | "missing") => void }) {
  const [migrationBusy, setMigrationBusy] = useState(false);
  const [tab, setTab] = useState<"desktop" | "files" | "command" | "terminal">("desktop");
  const observed = useRef(onContainerObserved);
  observed.current = onContainerObserved;
  const operation = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<"provision" | "start" | "stop" | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  useEffect(() => {
    setPending(null);
    setOperationError(null);
    return () => { operation.current?.abort(); operation.current = null; };
  }, [hostId, workspaceId]);
  const [result, setResult] = useState<Observation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setResult(null); setError(null); setLoading(true);
    void (async () => {
      try {
        const response = await fetch(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}`, { signal: controller.signal });
        if (!response.ok) throw new Error(response.status === 404 || response.status === 409 ? "工作区绑定已变化，请返回服务器列表刷新。" : `检查工作区失败（${response.status}）`);
        const body = await response.json() as Observation;
        if (body.hostId !== hostId || body.workspaceId !== workspaceId || typeof body.status?.ready !== "boolean" || typeof body.status.desktopReady !== "boolean") throw new Error("服务器返回的工作区状态不匹配。");
        if (!controller.signal.aborted) {
          setResult(body);
          if (body.status.container) observed.current?.(body.status.container);
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法检查工作区。");
      } finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [hostId, workspaceId, attempt]);
  async function changePower(action: "provision" | "start" | "stop") {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setPending(action); setOperationError(null);
    try {
      const response = await fetch(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/${action}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: result?.revision }), signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: unknown } | null;
        throw new Error(typeof body?.error === "string" ? body.error : `操作失败（${response.status}）`);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setOperationError(cause instanceof Error ? cause.message : "操作失败，请检查工作区状态。");
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setPending(null);
        setAttempt(value => value + 1);
      }
    }
  }
  const current = result?.hostId === hostId && result.workspaceId === workspaceId ? result : null;
  const migrationActive = !!current?.migration && !["complete", "rolled-back"].includes(current.migration.phase);
  const blocked = migrationBusy || migrationActive;
  return <section aria-label="桌面就绪检查" className="flex min-h-0 flex-1 flex-col gap-4">
    <p role="status">{loading ? "正在检查桌面…" : current ? current.status.ready && current.status.desktopReady ? "桌面已就绪" : "桌面尚未就绪" : "尚未取得桌面状态"}</p>
    {current?.status.mounts === "workspace" && <p className="text-sm text-ink-secondary">工作区文件独立保存，重建容器后保留；删除工作区会一并删除文件。工作区目录外的文件不在此保留范围内。</p>}
    {current?.status.mounts === "none" && current.status.container !== "missing" && <p className="text-sm text-ink-secondary">文件保存在当前容器中。停止后会保留，删除或重建容器会丢失。</p>}
    {operationError && <p role="alert" className="text-sm text-danger">{operationError}</p>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {current && (current.status.problem || current.status.desktop_error) && <p className="text-sm text-ink-secondary">{current.status.container === "missing" ? "工作区尚未部署，请先部署桌面环境。" : current.status.problem || current.status.desktop_error}</p>}
    <div className="flex flex-wrap gap-2">
      {current?.status.container === "missing" && <Button disabled={loading || pending !== null || blocked} onClick={() => void changePower("provision")}>{pending === "provision" ? "部署中…" : "部署工作区"}</Button>}
      <Button disabled={loading || pending !== null || blocked || current?.status.container !== "stopped"} onClick={() => void changePower("start")}>{pending === "start" ? "启动中…" : "启动工作区"}</Button>
      <Button disabled={loading || pending !== null || blocked || current?.status.container !== "running"} onClick={() => void changePower("stop")}>{pending === "stop" ? "停止中…" : "停止工作区"}</Button>
      <Button disabled={loading || pending !== null || migrationBusy} onClick={() => setAttempt(value => value + 1)}>重新检查桌面</Button></div>
    {name && current?.revision !== undefined && (current.migration || (current.status.mounts === "none" && current.status.container !== "missing")) && <RemoteWorkspaceMigration hostId={hostId} workspaceId={workspaceId} name={name} revision={current.revision} phase={current.migration?.phase} onBusy={setMigrationBusy} onError={setOperationError} onRefresh={() => setAttempt(value => value + 1)} />}
    <nav aria-label="工作区工具" className="flex gap-2 border-b border-hairline pb-3">
      {([['desktop', '桌面'], ['files', '文件'], ['terminal', '终端'], ['command', '命令']] as const).map(([id, label]) => <Button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</Button>)}
    </nav>
    {tab === "desktop" && !loading && !pending && !blocked && current?.status.ready && current.status.desktopReady && <RemoteWorkspaceDesktop key={`desktop-${hostId}/${workspaceId}`} hostId={hostId} workspaceId={workspaceId} />}
    {tab === "desktop" && !loading && !pending && !blocked && current?.status.ready && current.status.desktopReady && <RemoteWorkspacePreview key={`${hostId}/${workspaceId}`} hostId={hostId} workspaceId={workspaceId} />}
    {tab === "command" && !loading && !pending && !blocked && current?.status.ready && <RemoteWorkspaceCommand key={`command-${hostId}/${workspaceId}`} hostId={hostId} workspaceId={workspaceId} />}
    {tab === "files" && !loading && !pending && !blocked && current?.status.ready && <RemoteWorkspaceFiles key={`files-${hostId}/${workspaceId}`} hostId={hostId} workspaceId={workspaceId} />}
    {tab === "terminal" && !loading && !pending && !blocked && current?.status.ready && <RemoteWorkspaceTerminal key={`terminal-${hostId}/${workspaceId}`} hostId={hostId} workspaceId={workspaceId} />}
  </section>;
}
