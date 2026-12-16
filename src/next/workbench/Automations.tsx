import {PrivateChecks} from "./PrivateChecks";
import { QuotaControls } from "./QuotaControls";
import { useEffect, useState } from "react";
import { apiClient } from "../../../packages/client-runtime/api";

type Data = {
  rules: {
    id: string;
    title: string;
    prompt: string;
    schedule: string;
    revision: number;
    enabled: number;
    due: number | null;
    startup: number;
  }[];
  fires: {
    rule: string;
    at: number;
    state: string;
    mission: string | null;
    source: string;
  }[];
};
const states: Record<string, string> = {
  missed: "已错过",
  unknown: "结果未知",
  busy: "已有任务运行，已跳过",
  failed: "失败",
  succeeded: "已完成",
  running: "运行中",
  waiting_input: "等待答复",
  interrupted: "已中断",
  cancelled: "已取消",
};
export function Automations({
  bot,
  open,
}: {
  bot: string;
  open: (id: string) => void;
}) {
  const [data, show] = useState<Data>();
  const [error, report] = useState("");
  const [busy, lock] = useState(false);
  const [kind, setKind] = useState("daily");
  const [version, reload] = useState(0);
  const path = "/bots/" + bot + "/automations";
  useEffect(() => {
    let live = true;
    void apiClient()
      .request<Data>(path)
      .then(
        (d) => {
          if (live) show(d);
        },
        () => {
          if (live) report("读取自动化失败");
        },
      );
    return () => {
      live = false;
    };
  }, [path, version]);
  async function save(body: Record<string, unknown>, id = "") {
    lock(true);
    report("");
    try {
      show(
        await apiClient().request<Data>(path + id, { method: "POST", body }),
      );
      return true;
    } catch (e) {
      report(e instanceof Error ? e.message : "保存失败");
      return false;
    } finally {
      lock(false);
    }
  }
  return (
    <details>
      <summary>自动化 · {data?.rules.length ?? 0}</summary>
      <PrivateChecks key={"private-"+bot} bot={bot} open={open} />
      <QuotaControls key={bot} bot={bot} open={open} />
      <button disabled={busy} onClick={() => reload((v) => v + 1)}>
        刷新记录
      </button>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = e.currentTarget;
              const d = new FormData(f);
              const schedule =
                kind === "manual"
                  ? null
                  : kind === "daily"
                    ? {
                        type: kind,
                        time: d.get("time"),
                        weekdays: [0, 1, 2, 3, 4, 5, 6],
                      }
                    : kind === "interval"
                      ? {
                          type: kind,
                          everyMinutes: Number(d.get("minutes")),
                          anchorAt: Date.now(),
                        }
                      : kind === "once"
                        ? {
                            type: kind,
                            at: new Date(String(d.get("at"))).getTime(),
                          }
                        : {
                            type: kind,
                            expression: d.get("cron"),
                            timeZone:
                              Intl.DateTimeFormat().resolvedOptions().timeZone,
                          };
              if (
                await save({
                  title: d.get("title"),
                  prompt: d.get("prompt"),
                  schedule,
                  startup: d.has("startup"),
                })
              )
                f.reset();
            }}
          >
            <input
              required
              name="title"
              aria-label="自动化名称"
              placeholder="自动化名称"
              maxLength={160}
            />
            <textarea
              required
              name="prompt"
              aria-label="任务内容"
              placeholder="要助手做什么？"
              maxLength={12000}
            />
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              aria-label="触发方式"
            >
              <option value="manual">应用内手动</option>
              <option value="once">指定日期</option>
              <option value="daily">每天</option>
              <option value="interval">间隔</option>
              <option value="cron">Cron</option>
            </select>
            {kind === "daily" && (
              <input required type="time" name="time" aria-label="执行时间" />
            )}
            {kind === "once" && (
              <input
                required
                type="datetime-local"
                name="at"
                aria-label="执行日期和时间"
              />
            )}
            {kind === "interval" && (
              <input
                required
                type="number"
                min={5}
                max={1440}
                name="minutes"
                aria-label="间隔分钟"
                placeholder="间隔分钟"
              />
            )}
            {kind === "cron" && (
              <input
                required
                name="cron"
                placeholder="0 9 * * 1-5"
                aria-label="本时区 Cron 表达式"
              />
            )}
            <label>
              <input type="checkbox" name="startup" />
              启动时也执行
            </label>
            <button disabled={busy}>保存为暂停</button>
          </form>
          {data.fires
            .filter((f) => !data.rules.some((r) => r.id === f.rule))
            .map((f, i) => (
              <button
                key={i}
                disabled={!f.mission}
                onClick={() => f.mission && open(f.mission)}
              >
                已删除规则 · {new Date(f.at).toLocaleString()} ·{" "}
                {states[f.state] ?? f.state}
              </button>
            ))}
          {data.rules.map((rule) => (
            <details key={rule.id}>
              <summary>
                {rule.title} · {rule.enabled ? "已启用" : "暂停"}
              </summary>
              <p>{rule.prompt}</p>
              <details key={rule.revision}>
                <summary>编辑自动化</summary>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const d = new FormData(e.currentTarget);
                    try {
                      const schedule = JSON.parse(String(d.get("schedule")));
                      void save(
                        {
                          action: "edit",
                          revision: rule.revision,
                          title: d.get("title"),
                          prompt: d.get("prompt"),
                          startup: d.has("startup"),
                          schedule,
                        },
                        "/" + rule.id,
                      );
                    } catch {
                      report("请检查时间规则的 JSON 格式");
                    }
                  }}
                >
                  <input
                    name="title"
                    required
                    defaultValue={rule.title}
                    aria-label="名称"
                  />
                  <textarea
                    name="prompt"
                    required
                    defaultValue={rule.prompt}
                    aria-label="任务内容"
                  />
                  <label>
                    时间规则（手动填 null）
                    <textarea
                      name="schedule"
                      required
                      defaultValue={rule.schedule}
                    />
                  </label>
                  <label>
                    <input
                      name="startup"
                      type="checkbox"
                      defaultChecked={!!rule.startup}
                    />
                    启动时执行
                  </label>
                  <button disabled={busy}>保存并暂停</button>
                </form>
                <details>
                  <summary>删除规则</summary>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void save(
                        { action: "delete", revision: rule.revision },
                        "/" + rule.id,
                      )
                    }
                  >
                    确认删除，保留记录及任务
                  </button>
                </details>
              </details>
              <p>
                {rule.schedule === "null" ? "手动" : rule.schedule}
                {rule.startup ? " · 启动时执行" : ""}
              </p>
              {rule.due !== null && (
                <p>下次执行 {new Date(rule.due).toLocaleString()}</p>
              )}
              <button
                disabled={busy}
                onClick={() =>
                  void save(
                    {
                      action: rule.enabled ? "pause" : "enable",
                      revision: rule.revision,
                    },
                    "/" + rule.id,
                  )
                }
              >
                {rule.enabled ? "暂停" : "启用"}
              </button>
              {!!rule.enabled && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void save(
                      {
                        action: "run",
                        request: crypto.randomUUID(),
                        revision: rule.revision,
                      },
                      "/" + rule.id,
                    )
                  }
                >
                  立即运行
                </button>
              )}
              {data.fires
                .filter((f) => f.rule === rule.id)
                .slice(0, 5)
                .map((f, n) => (
                  <button
                    key={n}
                    disabled={!f.mission}
                    onClick={() => f.mission && open(f.mission)}
                  >
                    {new Date(f.at).toLocaleString()} ·{" "}
                    {states[f.state] ?? f.state}
                  </button>
                ))}
            </details>
          ))}
        </>
      )}
    </details>
  );
}
