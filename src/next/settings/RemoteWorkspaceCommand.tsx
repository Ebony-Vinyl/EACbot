import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export function RemoteWorkspaceCommand({ hostId, workspaceId }: { hostId: string; workspaceId: string }) {
  const [command, setCommand] = useState("");
  const [output, setOutput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, [hostId, workspaceId]);
  async function run() {
    if (request.current || !command.trim()) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(null); setOutput("");
    try {
      const response = await fetch(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/exec`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command }), signal: controller.signal,
      });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `执行失败（${response.status}）`);
      if (body.hostId !== hostId || body.workspaceId !== workspaceId || typeof body.stdout !== "string" || typeof body.stderr !== "string") throw new Error("返回的执行结果与工作区不匹配。");
      if (!controller.signal.aborted) setOutput([body.stdout, body.stderr].filter(Boolean).join("\n") || "命令完成，无输出。");
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "执行失败。");
    } finally { if (request.current === controller) { request.current = null; setBusy(false); } }
  }
  return <section aria-label="工作区命令" className="flex flex-col gap-3">
    <label className="flex flex-col gap-2">远端命令<textarea value={command} onChange={event => setCommand(event.target.value)} disabled={busy} rows={4} maxLength={65536} className="rounded-lg border border-hairline bg-inset p-3 font-mono text-base" /></label>
    <p className="text-sm text-ink-secondary">在此工作区运行单次命令，最长 60 秒。交互式程序暂不支持。</p>
    <div><Button disabled={busy || !command.trim()} onClick={() => void run()}>{busy ? "执行中…" : "执行命令"}</Button></div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {output && <pre aria-label="命令输出" className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-inset p-3 text-sm">{output}</pre>}
  </section>;
}
