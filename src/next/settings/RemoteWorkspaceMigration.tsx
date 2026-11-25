import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const PHASES: Record<string, string> = { prepared: "已记录迁移，等待停机", stopped: "原工作区已停止", snapshotted: "快照已保存，等待复制完成", copied: "文件已核验，可继续切换", switching: "容器切换未完成", replaced: "新容器等待验收", complete: "迁移已完成", "rolled-back": "已恢复原工作区" };

export function RemoteWorkspaceMigration({ hostId, workspaceId, name, revision, phase, onBusy, onRefresh, onError }: {
  hostId: string; workspaceId: string; name: string; revision: number; phase?: string;
  onBusy: (busy: boolean) => void; onRefresh: () => void; onError: (message: string | null) => void;
}) {
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const active = phase !== undefined && phase !== "rolled-back";
  async function operate(action: "migrate" | "recover" | "finish-migration") {
    if (request.current || confirmation !== name) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); onBusy(true); setError(null); onError(null);
    try {
      const response = await fetch(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/${action}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmName: name, revision }), signal: controller.signal,
      });
      const body = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `操作失败（${response.status}）`);
      if (body.hostId !== hostId || body.workspaceId !== workspaceId || !Number.isSafeInteger(body.revision) || (action === "finish-migration" ? body.migration !== null : body.migration?.phase !== (action === "migrate" ? "complete" : "rolled-back"))) throw new Error("服务器未确认操作完成，请刷新状态。");
      setConfirmation("");
    } catch (cause) {
      if (!controller.signal.aborted) {
        const message = cause instanceof Error ? cause.message : "迁移操作失败，请刷新状态后恢复。";
        setError(message); onError(message);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) { setBusy(false); onBusy(false); onRefresh(); }
    }
  }
  return <section aria-label="工作区数据迁移" className="flex flex-col gap-3 rounded-lg border border-hairline p-3">
    <h3 className="font-medium">{phase ? PHASES[phase] ?? "迁移状态待确认" : "迁移到独立存储"}</h3>
    <p className="text-sm text-ink-secondary">迁移期间工作区会停止。仅迁移工作区目录中的文件；原容器和快照会保留供恢复。</p>
    {phase === "rolled-back" && <p className="text-sm text-ink-secondary">已恢复迁移前的容器，快照与复制的数据仍保留。</p>}
    {phase === "complete" && <p className="text-sm text-ink-secondary">回退会恢复迁移前的文件。迁移后的变更会保留在新容器中，不会合并到旧工作区。</p>}
    {<>
      <label className="text-sm">输入工作区名称“{name}”确认
        <input aria-label="确认迁移工作区名称" className="mt-1 w-full rounded-md border border-hairline bg-raised px-3 py-2" value={confirmation} disabled={busy} onChange={event => setConfirmation(event.target.value)} />
      </label>
      {(phase === "complete" || phase === "rolled-back") && <p className="text-sm text-ink-secondary">{phase === "complete" ? "清理副本会删除旧容器和迁移快照，保留当前工作区文件，此后无法回退。" : "清理副本会删除迁移的新容器、复制的数据及快照，保留已恢复的原工作区文件，之后可以重新迁移。"}</p>}
      <div className="flex flex-wrap gap-2">
        {(phase === "complete" || phase === "rolled-back") && <Button disabled={busy || confirmation !== name} onClick={() => void operate("finish-migration")}>{busy ? "处理中…" : "清理迁移副本"}</Button>}
        {(!phase || phase === "copied") && <Button disabled={busy || confirmation !== name} onClick={() => void operate("migrate")}>{busy ? "处理中…" : phase === "copied" ? "继续切换" : "迁移工作区"}</Button>}
        {active && <Button disabled={busy || confirmation !== name} onClick={() => void operate("recover")}>{busy ? "处理中…" : phase === "complete" ? "回退到迁移前" : "恢复原工作区"}</Button>}
      </div>
    </>}
    {busy && <p role="status">正在处理，请等待。离开页面不会取消服务端迁移。</p>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
  </section>;
}
