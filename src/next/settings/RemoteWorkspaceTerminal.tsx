import { workspaceRequest } from "./workspace-request";
import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { Button } from "@/components/ui/button";

async function post(url: string, body: unknown = {}, timeout = 30_000) {
  const response = await workspaceRequest(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout), keepalive: true });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : `终端请求失败（${response.status}）`);
  return result;
}

export function RemoteWorkspaceTerminal({ hostId, workspaceId }: { hostId: string; workspaceId: string }) {
  const screen = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!active || !screen.current) return;
    let cancelled = false;
    let terminalId: string | undefined;
    let cursor = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let queued = Promise.resolve();
    const terminal = new Terminal({ cursorBlink: true, fontSize: 14, scrollback: 5000 });
    const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(screen.current); fit.fit();
    const endpoint = (action: string) => `/api/computers/terminal-sessions/${encodeURIComponent(terminalId!)}/${action}`;
    const close = () => { if (terminalId) void post(endpoint("close")).catch(() => {}); };
    const fail = (cause: unknown) => { if (!cancelled) { setError(cause instanceof Error ? cause.message : "终端连接失败。"); setActive(false); } };
    const send = (action: string, body: unknown) => {
      queued = queued.then(async () => { if (!cancelled && terminalId) await post(endpoint(action), body); }).catch(fail);
    };
    const input = terminal.onData(data => {
      if (!terminalId) return;
      const bytes = new TextEncoder().encode(data);
      for (let start = 0; start < bytes.length; start += 12288) send("input", { data: btoa(String.fromCharCode(...bytes.subarray(start, start + 12288))) });
    });
    const resize = terminal.onResize(size => { if (terminalId) send("resize", { rows: size.rows, cols: size.cols }); });
    const observer = new ResizeObserver(() => { if (!cancelled) fit.fit(); }); observer.observe(screen.current);
    async function poll() {
      try {
        const result = await post(endpoint("poll"), { since: cursor });
        if (cancelled) return;
        if (!Array.isArray(result.frames) || !Number.isSafeInteger(result.cursor) || result.cursor < cursor) throw new Error("终端输出游标无效。");
        for (const frame of result.frames) {
          if (frame.sequence !== cursor + 1 || typeof frame.data !== "string") throw new Error("终端输出不连续，请重新连接。");
          terminal.write(Uint8Array.from(atob(frame.data), char => char.charCodeAt(0))); cursor = frame.sequence;
        }
        if (cursor !== result.cursor) throw new Error("终端输出缺失。");
        if (result.closed) { terminal.writeln(`\r\n[终端已退出：${result.exitCode ?? "未知"}]`); close(); return; }
        timer = setTimeout(poll, 150);
      } catch (cause) { fail(cause); }
    }
    setError(null);
    void post(`/api/computers/hosts/${encodeURIComponent(hostId)}/workspaces/${encodeURIComponent(workspaceId)}/terminal`, {}, 120_000).then(result => {
      if (typeof result.terminalId !== "string" || !/^[a-f0-9-]{36}$/.test(result.terminalId)) throw new Error("终端会话无效。");
      terminalId = result.terminalId;
      if (cancelled) { close(); return; }
      if (result.hostId !== hostId || result.workspaceId !== workspaceId) { close(); throw new Error("终端工作区不匹配。"); }
      fit.fit(); send("resize", { rows: terminal.rows, cols: terminal.cols }); terminal.focus(); void poll();
    }).catch(fail);
    window.addEventListener("pagehide", close);
    return () => {
      cancelled = true; clearTimeout(timer); window.removeEventListener("pagehide", close);
      close(); input.dispose(); resize.dispose(); observer.disconnect(); terminal.dispose();
    };
  }, [active, hostId, workspaceId]);
  return <section aria-label="交互式终端" className="flex flex-col gap-3">
    <div><Button onClick={() => setActive(value => !value)}>{active ? "关闭终端" : "连接终端"}</Button></div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {active && <div ref={screen} className="h-[55vh] min-h-80 min-w-0 rounded-lg bg-black p-2" />}
  </section>;
}
