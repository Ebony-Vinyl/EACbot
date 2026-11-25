import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
interface NodeState { paired: boolean; online: boolean; lastSeen: number | null; publicUrl: string | null }
export function RemoteHostNode({ hostId }: { hostId: string }) {
  const [state, setState] = useState<NodeState | null>(null);
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [hostId]);
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(() => setPairing(null), Math.max(0, pairing.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [pairing]);
  async function act(action: "status" | "pair" | "revoke") {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError(null);
    try {
      const base = `/api/computers/hosts/${encodeURIComponent(hostId)}/node`;
      if (action !== "status") {
        const response = await fetch(`${base}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "节点操作失败。");
        if (body.hostId !== hostId) throw new Error("节点目标不匹配。");
        if (action === "pair") {
          if (!/^[A-Za-z0-9_-]{43}$/.test(body.code) || !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= Date.now()) throw new Error("无效的配对码。");
          if (!controller.signal.aborted) setPairing({ code: body.code, expiresAt: body.expiresAt });
        } else {
          if (body.revoked !== true) throw new Error("服务器未确认撤销。");
          if (!controller.signal.aborted) setPairing(null);
        }
      }
      const response = await fetch(base, { signal: controller.signal }); const body = await response.json();
      if (!response.ok || body.hostId !== hostId || typeof body.paired !== "boolean" || typeof body.online !== "boolean") throw new Error("无法读取节点状态。");
      if (!controller.signal.aborted) setState(body);
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "节点操作失败。"); }
    finally { request.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  let server: string | null = null;
  try { const url = new URL(state?.publicUrl ?? window.location.origin); if (url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) server = url.origin; } catch {}
  const quotedServer = server ? `'${server.replace(/'/g, "'\\''")}'` : "";
  return <section aria-label="服务器节点配对" className="mt-3 flex flex-col gap-3">
    <Button disabled={busy} onClick={() => void act("status")}>{busy ? "处理中…" : state ? "刷新节点状态" : "节点配对"}</Button>
    {state && <div className="flex flex-col gap-3 rounded-lg border border-hairline p-3 text-sm">
      <p role="status">{state.online ? "节点在线" : state.paired ? "已配对，等待节点连接" : "尚未配对节点"}</p>
      {state.lastSeen && <p>最近心跳：{new Date(state.lastSeen).toLocaleString()}</p>}
      <p>节点上报在线状态。桌面和文件操作仍通过已配置的 SSH 连接。</p>
      <a className="underline" href="/api/computers/node-client" download="eacbot-node.py">下载节点程序</a>
      {server ? <>
        <p>把程序放到服务器上，运行配对命令，再粘贴下方配对码：</p>
        <code className="break-all">python3 eacbot-node.py pair{state.paired ? " --replace" : ""} --server {quotedServer}</code>
        <p>配对后运行：<code>python3 eacbot-node.py run</code></p>
        <p>常驻运行：<code>python3 eacbot-node.py install-service</code>。未登录时开机运行需管理员启用该账号的用户服务保留。</p>
        <p>卸载服务：<code>python3 eacbot-node.py uninstall-service</code>，然后在此撤销连接。</p>
      </> : <p>请先配置服务器能够访问的 HTTPS 地址，再生成配对码。</p>}
      <Button disabled={busy || !server} onClick={() => void act("pair")}>生成一次性配对码</Button>
      {pairing && <div><p>配对码有效至 {new Date(pairing.expiresAt).toLocaleTimeString()}，兑换后立即失效。</p><code className="block break-all rounded bg-raised p-2">{pairing.code}</code></div>}
      {(state.paired || pairing) && <Button disabled={busy} onClick={() => void act("revoke")}>撤销节点连接与配对码</Button>}
    </div>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
  </section>;
}
