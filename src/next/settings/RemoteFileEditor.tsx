import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { downloadWorkspaceFile } from "./remote-file-download";
import { uploadWorkspaceFile } from "./remote-file-upload";
export function RemoteFileEditor({ hostId, workspaceId, path, onClose }: { hostId: string; workspaceId: string; path: string; onClose: () => void }) {
  const [text, setText] = useState(""); const [version, setVersion] = useState<string>();
  const [busy, setBusy] = useState(true); const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = new AbortController(); controller.current = abort;
    void downloadWorkspaceFile({ hostId, workspaceId, path, signal: abort.signal, progress: (_received, size) => { if (size > 1024 * 1024) throw new Error("文本编辑支持不超过 1 MiB 的文件。"); }, observedVersion: setVersion })
      .then(async blob => {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(await blob.arrayBuffer());
        if (decoded.includes("\0")) throw new Error("该文件不是可编辑的 UTF-8 文本。");
        if (!abort.signal.aborted) setText(decoded);
      }).catch(cause => { if (!abort.signal.aborted) { setVersion(undefined); setError(cause instanceof Error ? cause.message : "读取失败。"); } })
      .finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => { abort.abort(); controller.current = null; };
  }, [hostId, workspaceId, path]);
  async function save() {
    if (pending.current || !version || !controller.current) return;
    pending.current = true; setBusy(true); setError(null);
    try {
      await uploadWorkspaceFile({ hostId, workspaceId, path, file: new Blob([text]), expectedVersion: version, signal: controller.current.signal, progress: () => {} });
      onClose();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "保存失败。"); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section aria-label="文件编辑" className="flex flex-col gap-3">
    <h3 className="break-all">编辑：{path}</h3>
    {error && <p role="alert">{error}</p>}
    <textarea aria-label="文件内容" value={text} disabled={busy || !version} onChange={event => setText(event.target.value)} className="min-h-80 rounded-lg border border-hairline bg-inset p-3 font-mono text-base" />
    <div className="flex gap-2"><Button disabled={busy || !version} onClick={() => void save()}>保存文件</Button><Button disabled={pending.current} onClick={onClose}>返回文件列表</Button></div>
  </section>;
}
