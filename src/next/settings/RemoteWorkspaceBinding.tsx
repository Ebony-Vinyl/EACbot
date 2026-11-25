import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

interface Binding {
  hostId: string; workspaceId: string; revision: number; botId: string | null;
  choices: Array<{ id: string; name: string; unavailable?: string }>;
}

export function RemoteWorkspaceBinding({ hostId, workspaceId, onChanged }: { hostId: string; workspaceId: string; onChanged: () => void }) {
  const [binding, setBinding] = useState<Binding | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const url = `/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/bind`;
  useEffect(() => {
    const controller = new AbortController();
    setBinding(null); setError(null);
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`读取绑定失败（${response.status}）`);
        const body = await response.json() as Binding;
        if (body.hostId !== hostId || body.workspaceId !== workspaceId || !Number.isSafeInteger(body.revision) || !Array.isArray(body.choices) || !(body.botId === null || typeof body.botId === "string")) throw new Error("服务器返回的绑定目标不匹配。");
        if (!controller.signal.aborted) { setBinding(body); setSelected(body.botId ?? ""); }
      } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法读取绑定。"); }
    })();
    return () => { controller.abort(); operation.current?.abort(); };
  }, [url, hostId, workspaceId, refresh]);
  async function save() {
    if (!binding || operation.current) return;
    const controller = new AbortController(); operation.current = controller;
    setBusy(true); setError(null);
    try {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: binding.revision, botId: selected || null }), signal: controller.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `保存绑定失败（${response.status}）`);
      if (body.hostId !== hostId || body.workspaceId !== workspaceId || body.workspace?.id !== workspaceId || (body.workspace.botId ?? null) !== (selected || null)) throw new Error("服务器未确认绑定结果，请刷新。");
      if (!controller.signal.aborted) { setRefresh(value => value + 1); onChanged(); }
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "绑定失败，请刷新后重试。"); }
    finally { operation.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  return <section aria-label="工作区助手绑定" className="flex flex-col gap-3 rounded-xl border border-hairline p-4">
    <h3 className="font-medium">助手绑定</h3>
    <p className="text-sm text-ink-secondary">选择使用自有 VPS 电脑的助手。绑定前请停止助手任务并退出桌面接管。</p>
    {binding && <label className="text-sm">使用此工作区的助手
      <select aria-label="绑定助手" className="mt-1 w-full rounded-md border border-hairline bg-raised px-3 py-2" value={selected} disabled={busy} onChange={event => setSelected(event.target.value)}>
        <option value="">不绑定助手</option>
        {binding.botId && !binding.choices.some(choice => choice.id === binding.botId) && <option value={binding.botId} disabled>原助手已不可用，可解除绑定</option>}
        {binding.choices.map(choice => <option key={choice.id} value={choice.id} disabled={!!choice.unavailable}>{choice.name}{choice.unavailable ? `（${choice.unavailable}）` : ""}</option>)}
      </select>
    </label>}
    <div className="flex gap-2">
      <Button disabled={busy || !binding || selected === (binding.botId ?? "")} onClick={() => void save()}>{busy ? "保存中…" : "保存绑定"}</Button>
      <Button disabled={busy} onClick={() => setRefresh(value => value + 1)}>刷新助手</Button>
    </div>
    {!binding && !error && <p role="status">正在读取助手…</p>}
    {binding?.choices.length === 0 && <p className="text-sm text-ink-secondary">暂无可选助手，请先在助手设置中选择自有 VPS 电脑。</p>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
  </section>;
}
