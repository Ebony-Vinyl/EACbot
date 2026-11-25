import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

interface SetupPlan { digest: string; user: string; changes: string[]; requiresPasswordlessSudo: boolean }
interface HostReport { dockerInstalled: boolean; dockerAccessible: boolean; architecture: string; freeBytes: number }

export function RemoteHostSetup({ hostId }: { hostId: string }) {
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<SetupPlan | null>(null);
  const [report, setReport] = useState<HostReport | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [hostId]);
  async function perform(action: "plan" | "check" | "install") {
    if (request.current || (action === "install" && (!plan || !confirmed))) return;
    const controller = new AbortController(); request.current = controller;
    setOpen(true); setBusy(true); setError(null);
    if (action !== "plan") setReport(null);
    try {
      const base = `/api/computers/hosts/${encodeURIComponent(hostId)}/setup`;
      const response = await fetch(action === "plan" ? base : `${base}/${action}`, action === "plan" ? { signal: controller.signal } : {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(action === "install" ? { digest: plan!.digest } : {}), signal: controller.signal,
      });
      const body = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `服务器设置失败（${response.status}）`);
      if (body.hostId !== hostId) throw new Error("返回的服务器目标不匹配。");
      if (action === "plan") {
        if (!/^[a-f0-9]{64}$/.test(body.plan?.digest) || typeof body.plan.user !== "string" || !Array.isArray(body.plan.changes) || body.plan.changes.some((change: unknown) => typeof change !== "string")) throw new Error("安装计划格式不正确。");
        setPlan(body.plan); setConfirmed(false);
        if (body.busy) setError("服务器安装正在执行，请稍后检查环境。");
      } else {
        if (typeof body.report?.dockerInstalled !== "boolean" || typeof body.report.dockerAccessible !== "boolean" || typeof body.report.architecture !== "string" || !Number.isSafeInteger(body.report.freeBytes)) throw new Error("服务器未返回有效的检查结果。");
        setReport(body.report);
        if (action === "install") setConfirmed(false);
      }
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法完成服务器设置。"); }
    finally { request.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  return <section aria-label="服务器安装" className="mt-3 flex flex-col gap-3">
    <Button disabled={busy} onClick={() => void perform("plan")}>{busy ? "处理中…" : open ? "刷新安装计划" : "检查与安装环境"}</Button>
    {open && <div className="flex flex-col gap-3 rounded-lg border border-hairline p-3">
      <Button disabled={busy} onClick={() => void perform("check")}>只检查环境</Button>
      {plan && <>
        <p className="text-sm">支持 Debian / Ubuntu，使用账号 {plan.user} 的免密码 sudo 权限安装。</p>
        <ul className="list-disc pl-5 text-sm">{plan.changes.map(change => <li key={change}>{change}</li>)}</ul>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />我确认在这台服务器执行以上安装和权限更改</label>
        <Button disabled={busy || !confirmed} onClick={() => void perform("install")}>安装并检查</Button>
      </>}
      {busy && <p role="status" className="text-sm">正在执行。离开页面后，请重新检查环境以确认结果。</p>}
      {report && <p role="status" className="text-sm">{report.dockerAccessible ? "Docker 已可用" : report.dockerInstalled ? "Docker 已安装，但当前账号尚不可用" : "尚未安装 Docker"} · {report.architecture} · 可用空间 {(report.freeBytes / 1024 ** 3).toFixed(1)} GiB</p>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>}
  </section>;
}
