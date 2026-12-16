import { useState, useEffect } from "react";
import { apiClient } from "../../../packages/client-runtime/api";
type Data = {
  rules: {
    id: string;
    sources: string[];
    enabled: boolean;
    revision: number;
    reason: string;
  }[];
  notices: { mission: string; at: string }[];
};
const names: Record<string, string> = {
  mail: "邮件",
  calendar: "日历",
  runs: "本 Bot 的自动化结果",
};
export function PrivateChecks({
  bot,
  open,
}: {
  bot: string;
  open: (id: string) => void;
}) {
  const [data, set] = useState<Data>();
  const [busy, lock] = useState(false);
  const [error, report] = useState("");
  const [version, refresh] = useState(0);
  const path = "/bots/" + bot + "/private-checks";
  useEffect(() => {
    let live = true;
    void apiClient()
      .request<Data>(path)
      .then(
        (d) => {
          if (live) set(d);
        },
        () => {
          if (live) report("读取私人检查失败");
        },
      );
    return () => {
      live = false;
    };
  }, [path, version]);
  async function send(body: Record<string, unknown>) {
    lock(true);
    report("");
    try {
      set(await apiClient().request<Data>(path, { method: "POST", body }));
      if (body.action === "view") open(String(body.mission));
    } catch {
      report("操作失败，请刷新后核对授权");
    } finally {
      lock(false);
    }
  }
  return (
    <details>
      <summary>私人检查 · {data?.notices.length ?? 0} 条未读</summary>
      <fieldset disabled={busy}>
        <button onClick={() => refresh((v) => v + 1)}>刷新</button>
        <p>每小时检查一次，仅主人能查看。新检查默认暂停。</p>
        {error && <p role="alert">{error}</p>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send({
              action: "create",
              sources: new FormData(e.currentTarget).getAll("source"),
            });
          }}
        >
          {Object.entries(names).map(([id, label]) => (
            <label key={id}>
              <input type="checkbox" name="source" value={id} />
              {label}
            </label>
          ))}
          <button>新建检查</button>
        </form>
        {data?.rules.map((t) => (
          <div key={t.id}>
            {t.sources.map((s) => names[s]).join("、")} · {t.reason || "已开启"}
            <button
              onClick={() =>
                void send({
                  id: t.id,
                  revision: t.revision,
                  action: t.enabled ? "pause" : "enable",
                })
              }
            >
              {t.enabled ? "暂停" : "核对并启用"}
            </button>
          </div>
        ))}
        {data?.notices.map((t) => (
          <button
            key={t.mission}
            onClick={() => void send({ action: "view", mission: t.mission })}
          >
            私人摘要 · {new Date(t.at).toLocaleString()}
          </button>
        ))}
      </fieldset>
    </details>
  );
}
