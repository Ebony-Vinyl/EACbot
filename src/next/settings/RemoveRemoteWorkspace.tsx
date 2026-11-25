import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
export function RemoveRemoteWorkspace({ hostId, workspaceId, name, revision, onRemoved }: { hostId: string; workspaceId: string; name: string; revision: number; onRemoved: () => void }) {
  const [confirming, setConfirming] = useState(false); const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  async function remove() {
    if (pending.current || typed !== name) return;
    pending.current = true; setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/remove`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmName: typed, revision }) });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : `删除失败（${response.status}）`);
      if (result.removed !== true || result.hostId !== hostId || result.workspaceId !== workspaceId) throw new Error("服务器没有确认删除此工作区。");
      onRemoved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "删除失败。"); }
    finally { pending.current = false; setBusy(false); }
  }
  if (!confirming) return <div><Button variant="danger" onClick={() => setConfirming(true)}>删除工作区</Button></div>;
  return <section aria-label="确认删除工作区" className="flex flex-col gap-3 rounded-xl border border-danger p-4">
    <p>删除会移除此工作区的容器、文件和记录。此操作不能撤销。请输入工作区名称「{name}」确认。</p>
    <input aria-label="确认工作区名称" value={typed} disabled={busy} onChange={event => setTyped(event.target.value)} className="rounded-lg border border-hairline bg-inset p-2 text-base" />
    {error && <p role="alert">{error}</p>}
    <div className="flex gap-2"><Button variant="danger" disabled={busy || typed !== name} onClick={() => void remove()}>{busy ? "删除中…" : "确认删除"}</Button><Button disabled={busy} onClick={() => setConfirming(false)}>取消</Button></div>
  </section>;
}
