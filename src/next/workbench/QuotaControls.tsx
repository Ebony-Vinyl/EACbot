import { useEffect, useState } from "react";
import { apiClient } from "../../../packages/client-runtime/api";
type Target = {
  mission: string;
  run: string;
  title: string;
  due: number | null;
};
type Data = {
  rules: (Target & { enabled: number; note: string; repeat: string })[];
  candidates: Target[];
};
export function QuotaControls({
  bot,
  open,
}: {
  bot: string;
  open: (id: string) => void;
}) {
  const path = "/bots/" + bot + "/limit-reset";
  const [data, set] = useState<Data>();
  const [error, report] = useState("");
  const [busy, lock] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    void apiClient()
      .request<Data>(path)
      .then(
        (d) => {
          if (live) set(d);
        },
        () => {
          if (live) report("读取额度失败");
        },
      );
    return () => {
      live = false;
    };
  }, [path, version]);
  async function change(t: Target, repeat: string) {
    lock(true);
    report("");
    try {
      set(
        await apiClient().request<Data>(path, {
          method: "POST",
          body: { mission: t.mission, run: t.run, repeat },
        }),
      );
    } catch {
      report("无法更新，请刷新并核对实例和回合");
    } finally {
      lock(false);
    }
  }
  return (
    <details>
      <summary>额度恢复后续接</summary>
      <button onClick={() => refresh((v) => v + 1)}>刷新额度</button>
      <p>仅续接原会话，沿用原权限。每个会话每次重置只续接一次，同实例至少间隔一分钟。</p>
      {error && <p role="alert">{error}</p>}
      {data?.rules.map((t) => (
        <div key={t.mission}>
          <button onClick={() => open(t.mission)}>{t.title}</button> ·{" "}
          {t.repeat === "once" ? "一次" : "每次重置"} · {t.note}
          {!!t.enabled && (
            <button disabled={busy} onClick={() => void change(t, "pause")}>
              暂停
            </button>
          )}
        </div>
      ))}
      {data?.candidates
        .filter(
          (t) => !data.rules.some((w) => w.mission === t.mission && w.enabled),
        )
        .map((t) => (
          <div key={t.mission}>
            <button onClick={() => open(t.mission)}>{t.title}</button>
            {t.due ? (
              <>
                {new Date(t.due).toLocaleString()}
                <button disabled={busy} onClick={() => void change(t, "once")}>
                  仅下次续接
                </button>
                <button
                  disabled={busy}
                  onClick={() => void change(t, "every_reset")}
                >
                  每次重置续接
                </button>
              </>
            ) : (
              "引擎未提供重置时间"
            )}
          </div>
        ))}
    </details>
  );
}
