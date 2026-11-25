import { workspaceRequest } from "./workspace-request";
import { RemoteFileEditor } from "./RemoteFileEditor";
import { uploadWorkspaceFile } from "./remote-file-upload";
import { downloadWorkspaceFile } from "./remote-file-download";
import { saveWorkspaceFileToDisk, workspaceSavePicker, WorkspaceDownloadCleanupError } from "./remote-file-save";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { WorkspaceFileEntry } from "../../../shared/remote-files";

const KINDS = { directory: "文件夹", file: "文件", link: "符号链接", other: "其他" };
export function RemoteWorkspaceFiles({ hostId, workspaceId }: { hostId: string; workspaceId: string }) {
  const [editing, setEditing] = useState<string | null>(null);
  const download = useRef<AbortController | null>(null);
  const [transfer, setTransfer] = useState<string | null>(null);
  useEffect(() => () => { download.current?.abort(); download.current = null; }, [hostId, workspaceId]);
  async function saveFile(name: string) {
    if (download.current) return;
    const controller = new AbortController(); download.current = controller;
    setError(null); setTransfer("准备下载…");
    try {
      const input = { hostId, workspaceId, path: [...path, name].join("/"), signal: controller.signal, progress: (received: number, total: number) => setTransfer(`${name}：${received} / ${total} B`) };
      const picker = workspaceSavePicker();
      if (picker) { await saveWorkspaceFileToDisk(input, name, picker); return; }
      const blob = await downloadWorkspaceFile(input);
      controller.signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (cause) {
      if (cause instanceof WorkspaceDownloadCleanupError || (!controller.signal.aborted && !(cause instanceof DOMException && cause.name === "AbortError"))) setError(cause instanceof Error ? cause.message : "下载失败。");
    } finally { if (download.current === controller) { download.current = null; setTransfer(null); } }
  }
  async function uploadFile(file: File) {
    if (download.current) return;
    const controller = new AbortController(); download.current = controller;
    setError(null); setTransfer("准备上传…");
    try {
      await uploadWorkspaceFile({ hostId, workspaceId, path: [...path, file.name].join("/"), file, signal: controller.signal,
        progress: (sent, total) => setTransfer(`${file.name}：${sent} / ${total} B`) });
      setAttempt(value => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "上传失败。");
    } finally { if (download.current === controller) { download.current = null; setTransfer(null); } }
  }
  const [path, setPath] = useState<string[]>([]);
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const relative = path.join("/");
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true); setError(null); setEntries([]);
    void (async () => {
      try {
        const response = await workspaceRequest(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/files`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: relative }), signal: controller.signal,
        });
        const body = await response.json();
        if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `目录读取失败（${response.status}）`);
        if (body.hostId !== hostId || body.workspaceId !== workspaceId || body.path !== relative || !Array.isArray(body.entries)) throw new Error("返回的目录与工作区不匹配。");
        if (!controller.signal.aborted) setEntries(body.entries);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法读取目录。");
      } finally { if (!controller.signal.aborted) setBusy(false); }
    })();
    return () => controller.abort();
  }, [hostId, workspaceId, relative, attempt]);
  if (editing) return <RemoteFileEditor key={editing} hostId={hostId} workspaceId={workspaceId} path={editing} onClose={() => { setEditing(null); setAttempt(value => value + 1); }} />;
  return <section aria-label="工作区文件" className="flex min-w-0 flex-col gap-3">
    <header className="flex flex-wrap items-center gap-2">
      <h3 className="min-w-0 flex-1 break-all font-medium">文件：/{relative}</h3>
      <Button disabled={busy || path.length === 0} onClick={() => setPath(parts => parts.slice(0, -1))}>上级目录</Button>
      <Button disabled={busy} onClick={() => setAttempt(value => value + 1)}>刷新文件</Button>
    </header>
    <label className="text-sm">上传到当前目录（同名文件不会覆盖）<input type="file" disabled={busy || transfer !== null} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void uploadFile(file); }} className="block max-w-full" /></label>
    {transfer && <div role="status">{transfer} <Button onClick={() => download.current?.abort()}>取消传输</Button></div>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {busy ? <p role="status">正在读取文件…</p> : !error && entries.length === 0 ? <p>此目录为空</p> : <ul className="divide-y divide-hairline rounded-lg border border-hairline">
      {entries.map(entry => <li key={entry.name} className="flex flex-wrap items-center gap-3 p-3">
        {entry.kind === "directory" ? <button className="min-w-0 flex-1 break-all text-left underline" onClick={() => setPath(parts => [...parts, entry.name])}>{entry.name}</button> : <span className="min-w-0 flex-1 break-all">{entry.name}</span>}
        {entry.kind === "file" && entry.bytes <= 1024 * 1024 && <Button disabled={transfer !== null} onClick={() => setEditing([...path, entry.name].join("/"))}>编辑</Button>}
        {entry.kind === "file" && <Button disabled={transfer !== null} onClick={() => void saveFile(entry.name)}>下载</Button>}
        <span className="text-sm text-ink-secondary">{KINDS[entry.kind]} · {entry.bytes} B</span>
      </li>)}
    </ul>}
  </section>;
}
