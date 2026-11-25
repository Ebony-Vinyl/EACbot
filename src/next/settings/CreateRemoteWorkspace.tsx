import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
export function CreateRemoteWorkspace({ hostId, onCreated }: { hostId: string; onCreated: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<{ name: string; id: string } | null>(null);
  const pending = useRef(false);
  async function create() {
    if (pending.current || !name.trim()) return;
    if (request.current?.name !== name.trim()) request.current = { name: name.trim(), id: crypto.randomUUID() };
    pending.current = true; setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim(), requestId: request.current.id }) });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `创建失败（${response.status}）`);
      if (body.workspace?.hostId !== hostId) throw new Error("创建结果的主机不匹配。");
      setName(""); request.current = null; onCreated();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "创建失败。"); }
    finally { pending.current = false; setBusy(false); }
  }
  return <form className="mt-3 flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void create(); }}>
    <input aria-label="新工作区名称" value={name} maxLength={200} disabled={busy} onChange={event => setName(event.target.value)} placeholder="工作区名称" className="min-w-0 flex-1 rounded-lg border border-hairline bg-inset p-2 text-base" />
    <Button type="submit" disabled={busy || !name.trim()}>{busy ? "创建中…" : "创建工作区"}</Button>
    {error && <p role="alert" className="w-full text-sm text-danger">{error}</p>}
  </form>;
}
