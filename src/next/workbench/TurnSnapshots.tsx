import { useEffect, useState } from "react";
import { apiClient } from "../../../packages/client-runtime/api.ts";

type Snapshot = {
  state: string;
  readonly?: boolean;
  available?: {side:string; names:string[]}[];
  undo?: boolean;
  recovery?: boolean;
  confirmation?: string;
  files?: { name: string; current: string | null; target: string | null; conflict: boolean }[];
};

export function TurnSnapshots({ runs }: { runs: readonly string[] }) {
  const [run, select] = useState("");
  return <details>
    <summary>回合快照</summary>
    <p>差异包含回合期间你本人和其他任务的改动。每个工作区保留最近 30 个已结束回合。</p>
    <select aria-label="选择快照回合" value={run} onChange={event => select(event.target.value)}>
      <option value="">选择回合</option>
      {runs.map((id, i) => <option key={id} value={id}>第 {i + 1} 回合 · {id.slice(0, 8)}</option>)}
    </select>
    {run && runs.includes(run) && <Preview key={run} run={run} />}
  </details>;
}

function Preview({ run }: { run: string }) {
  const url = "/snapshots/" + encodeURIComponent(run);
  const [version, refresh] = useState(0);
  const [view, setView] = useState<Snapshot>();
  const [paths, select] = useState<string[]>([]);
  const [confirmation, confirm] = useState("");
  const [busy, pending] = useState(false);
  const [error, report] = useState("");
  useEffect(() => {
    let live = true;
    setView(undefined);
    select([]);
    confirm("");
    void apiClient().request<Snapshot>(url).then(result => {
      if (live) setView(result);
    }).catch(() => { if (live) report("快照不可用，仅主人可以查看"); });
    return () => { live = false; };
  }, [url, version]);

  async function apply() {
    pending(true);
    report("");
    try {
      await apiClient().request(url, { method: "POST", body: { paths, confirmation, undo: !!view?.undo, ...(view?.recovery ? {recovery:true} : {}) } });
    } catch (e) {
      report(e instanceof Error ? e.message : "文件状态已变，请重新检查");
    } finally {
      pending(false);
      refresh(n => n + 1);
    }
  }

  return <div className="wb-snapshot">
    <button className="wb-button" disabled={busy} onClick={() => { report(""); refresh(n => n + 1); }}>刷新快照</button>
    {error && <p role="alert">{error}</p>}
    {view && view.state !== "ready" && <p>{view.state === "expired" ? "快照已过期" : view.state === "missing" ? "快照不完整，不能回退" : "回合或快照尚未完成"}</p>}
    {view?.available?.map(part => <details key={part.side}>
      <summary>{part.side === "before" ? "回合开始前" : "回合结束后"}文件清单</summary>
      <pre>{part.names.join("\n")}</pre>
    </details>)}
    {view?.state === "ready" && view.readonly && <p>工作区存在活动回合或本回合与其他回合重叠，仅可查看。</p>}
    <p>多文件回退时强制退出可能只写入部分文件。请等待操作完成。</p>
    {view?.recovery && <p role="alert">上次操作中断。请核对并选择全部待恢复文件，已与备份相同的文件会跳过。</p>}
    {!view?.recovery && view?.files?.length === 0 && <p>没有可回退的文件差异</p>}
    {view?.files?.map(file => <details key={file.name}>
      <summary>{file.name}{file.conflict && "（冲突）"}</summary>
      <pre>预期现状（节选）{file.current ?? "文件不存在"}</pre>
      <pre>操作后（节选）{file.target ?? "删除文件"}</pre>
      <label><input type="checkbox" disabled={busy || view.readonly || file.conflict} checked={paths.includes(file.name)}
        onChange={event => { select(event.target.checked ? [...paths, file.name] : paths.filter(name => name !== file.name)); confirm(""); }} />选择 {file.name}</label>
    </details>)}
    {view?.files && (view.recovery || view.files.length > 0) && !view.readonly && <>
      {view.undo && !view.recovery && <p>撤销时请选中上次回退的全部文件。</p>}
      <label>输入确认摘要 <code>{view.confirmation}</code>
        <input disabled={busy} value={confirmation} onChange={event => confirm(event.target.value)} /></label>
      <button className="wb-button" disabled={busy || (!view.recovery && !paths.length) || confirmation !== view.confirmation || ((view.undo || view.recovery) && paths.length !== view.files.length)}
        onClick={() => void apply()}>{view.recovery ? "用备份恢复" : view.undo ? "撤销这次回退" : "回退所选文件"}</button>
    </>}
  </div>;
}
