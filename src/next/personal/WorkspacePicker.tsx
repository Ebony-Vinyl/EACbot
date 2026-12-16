import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { apiClient } from "../../../packages/client-runtime/http";

type Workspace = { workspaceId: string; projectId: string; environmentId: string; kind: string; directory: string; branch?: string };
type Review = { changed: string[]; unpushed: number; atRisk: string[]; confirmation: string };
const steps = { check: "检查仓库", fetch: "拉取基准", checkout: "检出分支", submodules: "更新子模块", include: "复制本地文件", approval: "等待批准", setup: "运行初始化命令", ready: "工作区已就绪", failed: "创建失败" };
type Job = { id: string; step: keyof typeof steps; error?: string; approval?: { digest: string; argv: string[] } };

export function WorkspacePicker({ environmentId, selected, change }: {
  environmentId: string; selected: string; change: (id: string, busy: boolean) => void;
}) {
  const [rows, setRows] = useState<Workspace[]>([]);
  const [failures, setFailures] = useState<(Job & { branch:string; environmentId:string })[]>([]);
  const [removalId, setRemovalId] = useState("");
  const [path, setPath] = useState("");
  const [branch, setBranch] = useState("");
  const [base, setBase] = useState("");
  const [review, setReview] = useState<Review>();
  const [job, setJob] = useState<Job>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const current = rows.find(row => row.workspaceId === selected);
  const callback = useRef(change);
  callback.current = change;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const post = <T,>(suffix: string, body: unknown) => apiClient().request<T>("/workspaces" + suffix, { method: "POST", body });
  async function load() {
    const list = await apiClient().request<{ workspaces: Workspace[]; failures?: typeof failures }>("/workspaces");
    setFailures((list.failures ?? []).filter(row => row.environmentId === environmentId));
    setRows(list.workspaces.filter(row => row.environmentId === environmentId));
  }
  async function perform(action: () => Promise<string>) {
    setBusy(true);
    setError("");
    setReview(undefined);
    callback.current(selected, true);
    let next = selected;
    try {
      next = await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "工作区操作失败");
    } finally {
      setBusy(false);
      if (mounted.current) callback.current(next, false);
    }
  }
  useEffect(() => {
    if (!job || job.step === "approval" || job.step === "failed" || job.step === "ready") return;
    const timer = setTimeout(() => {
      void apiClient().request<Job>("/workspaces/" + job.id + "/status").then(setJob, () => setJob({ ...job, step: "failed" }));
    }, 400);
    return () => clearTimeout(timer);
  }, [job]);
  useEffect(() => {
    if (!job) return;
    if (job.step === "ready") {
      void load().then(() => { if (mounted.current) callback.current(job.id, false); }, () => setError("请重新加载工作区"));
    } else if (job.step === "failed") {
      void load().catch(() => {});
      setError(job.error ?? "工作区创建失败");
      callback.current(selected, false);
    } else callback.current(selected, true);
  }, [job]);
  const pending = job && job.step !== "ready" && job.step !== "failed";
  return (
    <details className="min-w-0 text-[12px] text-ink" onToggle={event => {
      if (event.currentTarget.open) void load().catch(() => setError("无法读取工作区"));
    }}>
      <summary className="cursor-pointer break-all">工作区 · {current?.branch ?? current?.directory ?? "默认目录"}</summary>
      <fieldset disabled={busy || !!pending} className="mt-2 flex min-w-0 flex-col gap-2">
        <Field label="本机工作区">
          <select className="w-full rounded-lg bg-app p-2" value={selected} onChange={event => {
            setReview(undefined); setJob(undefined); change(event.currentTarget.value, false);
          }}>
            <option value="">默认目录</option>
            {rows.map(row => <option key={row.workspaceId} value={row.workspaceId}>{row.branch ?? row.directory}</option>)}
          </select>
        </Field>
        <Field label="本机绝对路径"><Input value={path} onChange={event => setPath(event.currentTarget.value)} /></Field>
        <div className="flex flex-wrap gap-2">
          {[false, true].map(folder => <Button key={String(folder)} size="sm" disabled={!path} onClick={() => void perform(async () => {
            const row = await post<Workspace>("", { path, folder, environmentId });
            await load();
            setJob(undefined);
            return row.workspaceId;
          })}>{folder ? "打开普通文件夹" : "打开 Git 仓库"}</Button>)}
        </div>
        {current?.kind === "main" && <>
          <Field label="新分支"><Input value={branch} onChange={event => setBranch(event.currentTarget.value)} /></Field>
          <Field label="基准分支（可选）"><Input value={base} onChange={event => setBase(event.currentTarget.value)} /></Field>
          <Button size="sm" disabled={!branch} onClick={() => void perform(async () => {
            setJob(await post<Job>("/create", { projectId: current.projectId, branch, base: base || undefined }));
            return selected;
          })}>创建独立工作区</Button>
        </>}
        {current?.kind === "worktree" && <Button variant="ghost" size="sm" onClick={() => void perform(async () => {
          setRemovalId(selected);
          setReview(await apiClient().request<Review>("/workspaces/" + selected + "/removal"));
          return selected;
        })}>预览删除影响</Button>}
        {failures.map(failed => <div key={failed.id} className="break-all">
          <p>{failed.branch} · {failed.error}</p>
          <Button size="sm" variant="ghost" onClick={() => void perform(async () => {
            setRemovalId(failed.id);
            setReview(await apiClient().request<Review>("/workspaces/" + failed.id + "/removal"));
            return selected;
          })}>预览删除未完成工作区</Button>
        </div>)}
        {review && <div className="break-all text-ink">
          <p>未推送提交 {review.unpushed} 个，分支会保留。下列本地改动和忽略文件将丢失。</p>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{[...review.changed, ...review.atRisk].join("\n") || "无"}</pre>
          <Button size="sm" variant="danger" onClick={() => void perform(async () => {
            await post("/" + removalId + "/remove", { confirmation: review.confirmation });
            setJob(undefined);
            await load();
            return removalId === selected ? "" : selected;
          })}>确认删除工作区</Button>
        </div>}
      </fieldset>
      {job && <p role="status">{steps[job.step]}</p>}
      {job?.step === "approval" && job.approval && <>
        <p>批准后，同一项目的相同初始化命令会自动运行。命令调用的脚本可能变化，请仅批准可信项目。</p>
        <pre className="whitespace-pre-wrap break-all">{JSON.stringify(job.approval.argv)}</pre>
        {[false, true].map(skip => <Button key={String(skip)} size="sm" disabled={busy} onClick={() => void perform(async () => {
          setJob(await post<Job>("/" + job.id + "/approve", { digest: job.approval!.digest, skip }));
          return selected;
        })}>{skip ? "跳过初始化" : "批准运行"}</Button>)}
      </>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
