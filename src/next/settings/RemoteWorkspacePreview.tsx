import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { remoteScreenshotSource } from "@/lib/remote-desktop";

export function RemoteWorkspacePreview({ hostId, workspaceId }: { hostId: string; workspaceId: string }) {
  const request = useRef<AbortController | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setImage(null); setError(null); setBusy(false);
    return () => { request.current?.abort(); request.current = null; };
  }, [hostId, workspaceId]);
  async function capture() {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setImage(null); setError(null);
    try {
      const response = await fetch(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/screenshot`, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: controller.signal,
      });
      if (!response.ok) throw new Error(`无法读取桌面画面（${response.status}）`);
      const frame = await response.json();
      if (frame.hostId !== hostId || frame.workspaceId !== workspaceId) throw new Error("桌面画面的工作区不匹配。");
      const source = remoteScreenshotSource(frame);
      if (!source) throw new Error("服务器没有返回有效的桌面画面。");
      if (!controller.signal.aborted) setImage(source);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法读取画面。");
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }
  return <section aria-label="桌面预览" className="flex flex-col gap-3">
    <div><Button disabled={busy} onClick={() => void capture()}>{busy ? "正在获取画面…" : "获取桌面快照"}</Button></div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {image && <figure><img src={image} alt="所选工作区的桌面快照" className="h-auto max-w-full rounded-lg border border-hairline" /><figcaption className="text-sm text-ink-secondary">手动获取的快照，非实时画面</figcaption></figure>}
  </section>;
}
