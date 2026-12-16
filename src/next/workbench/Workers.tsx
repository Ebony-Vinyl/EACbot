import { useState, useEffect } from "react";
import { apiClient } from "../../../packages/client-runtime/api";
import type { Mission } from "../../../packages/contracts/mission";
import { ApprovalQueue } from "./ApprovalQueue";

type Attention = { id: string; bot: string; reason: string; title: string };
type Job = {
  id: string;
  origin: string;
  bot: string;
  worker: string | null;
  phase: string;
  task: string;
  instance: string;
  project: string;
  branch: string;
  needs_pr: number;
  report: string | null;
  wake: string | null;
};
type Project = {
  kind: string;
  environmentId: string;
  directory: string;
  projectId: string;
};
const update = () => window.dispatchEvent(new Event("worker-update"));
export function Workers({
  mission,
  bot,
  onCount,
  missions = [],
  open,
}: {
  mission?: Mission;
  bot?: string;
  onCount?: (count: number) => void;
  missions?: readonly Mission[];
  open?: (id: string) => void;
}) {
  const [facts, setFacts] = useState<Attention[]>([]);
  const statusKey = JSON.stringify(
    missions
      .filter((m) => m.status === "waiting_input" || m.status === "interrupted")
      .map((m) => [m.id, m.status, m.approvalIds]),
  );
  const [jobs, setJobs] = useState<Job[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, report] = useState("");
  const [busy, lock] = useState(false);
  const [version, reload] = useState(0);
  const key = mission?.id ?? bot ?? "global";
  useEffect(() => {
    let live = true;
    const refresh = () => reload((v) => v + 1);
    window.addEventListener("worker-update", refresh);
    void Promise.all([
      apiClient().request<{ jobs: Job[]; attention: Attention[] }>("/workers"),
      apiClient().request<{ workspaces: Project[] }>("/workspaces"),
    ]).then(
      ([data, spaces]) => {
        if (live) {
          setJobs(data.jobs);
          setFacts(data.attention);
          onCount?.(
            data.attention.length +
              data.jobs.filter((j) => j.phase === "pending").length,
          );
          setProjects(spaces.workspaces.filter((w) => w.kind === "main"));
        }
      },
      () => {
        if (live) report("无法读取派发");
      },
    );
    const timer = setTimeout(refresh, 10000);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("worker-update", refresh);
    };
  }, [key, version, statusKey, onCount]);
  async function send(action: string, body: Record<string, unknown> = {}) {
    lock(true);
    report("");
    try {
      await apiClient().request("/workers" + action, { method: "POST", body });
      update();
    } catch (e) {
      report(e instanceof Error ? e.message : "派发失败");
    } finally {
      lock(false);
    }
  }
  const list = jobs.filter((j) =>
    mission ? j.origin === mission.id : bot ? j.bot === bot : true,
  );
  const attention = facts.filter((f) => !mission && (!bot || bot === f.bot));
  const pending = missions.filter((m) =>
    attention.some((f) => f.id === m.id && f.reason === "approval"),
  );
  return (
    <div className="bot-home">
      {error && <p role="alert">{error}</p>}
      {mission?.status === "succeeded" && !mission.recovery && (
        <details>
          <summary>派 worker</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void send("", {
                origin: mission.id,
                project: data.get("project"),
                task: data.get("task"),
                needsPR: data.has("pr"),
              });
            }}
          >
            <select required name="project" aria-label="已登记的项目">
              <option value="">选择已登记的项目</option>
              {projects
                .filter((p) => p.environmentId === mission.environment.id)
                .map((p) => (
                  <option key={p.projectId} value={p.projectId}>
                    {p.directory}
                  </option>
                ))}
            </select>
            <textarea
              required
              name="task"
              maxLength={12000}
              placeholder="worker 任务"
              aria-label="worker 任务"
            />
            <label>
              <input type="checkbox" name="pr" />
              等待主人确认创建 PR 后再汇报
            </label>
            <button disabled={busy}>预览派发</button>
          </form>
        </details>
      )}
      {list
        .filter(
          (j) =>
            j.phase !== "rejected" && (bot || mission || j.phase === "pending"),
        )
        .map((j) => (
          <details key={j.id} open={j.phase === "pending"}>
            <summary>
              {j.phase === "pending"
                ? "等你确认"
                : j.phase === "failed"
                  ? "派发失败"
                  : j.phase === "done"
                    ? "已完成"
                    : "派发中"}{" "}
              · {j.task.slice(0, 40)}
            </summary>
            <p>
              {projects.find((p) => p.projectId === j.project)?.directory ??
                j.project}{" "}
              · {j.branch}
            </p>
            <p>
              {j.instance} · native-default ·{" "}
              {j.needs_pr ? "等待 PR" : "完成即汇报"}
            </p>
            <p className="whitespace-pre-wrap">{j.task}</p>
            {j.phase === "pending" && (
              <>
                <button
                  disabled={busy}
                  onClick={() => void send("/" + j.id + "/confirm")}
                >
                  确认派发并允许一次只读汇报
                </button>
                <button
                  disabled={busy}
                  onClick={() => void send("/" + j.id + "/reject")}
                >
                  拒绝
                </button>
              </>
            )}
            {open && j.worker && (
              <button onClick={() => open(j.worker!)}>
                打开 worker 会话与交付
              </button>
            )}
            {j.phase === "running" && j.worker && (
              <button
                disabled={busy}
                onClick={() => void send("/" + j.id + "/report")}
              >
                核对完成状态
              </button>
            )}
            {j.report && (
              <>
                <p className="whitespace-pre-wrap">{j.report}</p>
                <p>
                  {j.wake === "sent"
                    ? "已提交只读唤醒"
                    : "报告已保留，未确认唤醒"}
                </p>
              </>
            )}
          </details>
        ))}
      {(bot || attention.length > 0) && (
        <details open>
          <summary>等你 · {attention.length}</summary>
          {attention.map((f) => f.reason === "archived_quota" ? (
            <p key={f.id}>额度已恢复，但无法自动续接 · {f.title}（导入会话只读，请查看旧档案）</p>
          ) : (
            <button key={f.id} onClick={() => open?.(f.id)}>
              {f.reason === "quota" ? "额度已恢复，但无法自动续接" : f.reason === "interrupted" ? "中断待处理" : "待回答"} · {f.title}
            </button>
          ))}
        </details>
      )}
      {pending.length > 0 && (
        <details open>
          <summary>审批与提问</summary>
          <ApprovalQueue
            key={JSON.stringify(
              pending.map((m) => [m.id, ...m.approvalIds]).sort(),
            )}
            missions={pending}
            refresh={update}
            onlyListed
          />
        </details>
      )}
    </div>
  );
}
