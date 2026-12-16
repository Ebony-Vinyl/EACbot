import { useEffect, useState } from "react";
import { api } from "@/state/api";

const labels = {
  computerUse: "使用电脑工具",
  images: "发送图片给模型",
  tools: "调用工具",
};
type Cap = keyof typeof labels;
type Row = {
  id: string;
  source: string;
  origin: string;
  pending: boolean;
  paused: boolean;
  regionChanged: boolean;
  legacyCaps: Record<Cap, boolean>;
  grants: Cap[];
};
const path = "/api/instances/legacy-access";
export function LegacyAccess({ onCount }: { onCount?: (n: number) => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    const load = () =>
      void api<{ items: Row[] }>(path, { background: true }).then(
        ({ items }) => {
          if (!active) return;
          const list = onCount
            ? items.filter((x) => x.pending || x.paused)
            : items;
          setRows(list);
          onCount?.(list.length);
        },
        () => {
          if (active) {
            setRows([]);
            onCount?.(0);
          }
        },
      );
    load();
    const timer = setInterval(load, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [revision, onCount]);
  async function decide(
    { id, origin, source, grants }: Row,
    action: Cap | "confirm" | "reload",
  ) {
    setBusy(true);
    setError(false);
    try {
      await api(path, {
        method: "POST",
        body: JSON.stringify({ id, origin, source, action, revoke:grants.some(k=>k===action) }),
      });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
      setRevision((v) => v + 1);
    }
  }
  if (onCount)
    return (
      <>
        {rows.map((row) => (
          <p key={row.id}>实例待确认 · {row.id} · 请前往引擎设置</p>
        ))}
      </>
    );
  if (!rows.length) return null;
  return (
    <details
      className="mx-4 text-sm text-ink"
      open={rows.some((r) => r.pending || r.paused)}
    >
      <summary>自定义接口迁移报告</summary>
      {error && <p role="alert">修改失败，请检查实例状态后重试。</p>}
      {rows.map((row) => (
        <section key={row.id} className="my-3 border-t border-edge py-2">
          <strong>
            {row.id} · {row.source}
          </strong>
          <p className="break-all">{row.origin}</p>
          {row.regionChanged && <p>官方服务区域已变更，已记录地址变化。</p>}
          {row.pending ? (
            <p>
              地址来自外部配置，请确认后启用。
              <button
                disabled={busy}
                onClick={() => void decide(row, "confirm")}
              >
                确认将密钥发送至此地址
              </button>
            </p>
          ) : (
            row.paused && (
              <button
                disabled={busy}
                onClick={() => void decide(row, "reload")}
              >
                实例已暂停，重新读取配置
              </button>
            )
          )}
          {row.source === "greenference" && !row.grants.includes("images") && (
            <p>模型图片能力尚未核实，已停用图片。</p>
          )}
          {(Object.keys(labels) as Cap[])
            .filter((k) => !row.legacyCaps[k])
            .map((k) => (
              <label key={k} className="block">
                <input
                  type="checkbox"
                  disabled={busy || (!row.grants.includes(k) && row.paused)}
                  checked={row.grants.includes(k)}
                  onChange={() => void decide(row, k)}
                />{" "}
                {row.grants.includes(k)?"取消勾选以撤销":"额外允许"}{labels[k]}（记录到审计日志）
              </label>
            ))}
        </section>
      ))}
    </details>
  );
}
