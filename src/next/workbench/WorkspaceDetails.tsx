import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { apiClient } from "../../../packages/client-runtime/api.ts";

type Pull = {
  number: number;
  title: string;
  sha: string;
  requested: boolean;
  checks: { name: string; state: string }[];
};
type Local = {
  branch: string;
  head: string;
  total: number;
  changes: { status: string; name: string }[];
  commits: { sha: string; subject: string }[];
};
type Remote = Local & { repo: string; pulls: Pull[] };
type Context = { results: Map<string, Remote>; update: (id: string, result?: Remote) => void };
export const ReviewContext = createContext<Context | null>(null);
export function ReviewProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [results, set] = useState(new Map<string, Remote>());
  function update(id: string, result?: Remote) {
    set((old) => {
      const next = new Map(old);
      if (result) next.set(id, result);
      else next.delete(id);
      return next;
    });
  }
  return <ReviewContext.Provider value={enabled ? { results, update } : null}>{children}</ReviewContext.Provider>;
}
export function WorkspaceDetails({ workspace }: { workspace: string }) {
  const context = useContext(ReviewContext);
  const [query, run] = useState({ remote: false });
  const [local, setLocal] = useState<Local>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const result = context?.results.get(workspace);
  const enabled = !!context;
  const update = context?.update;
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setLoading(true);
    setError("");
    const path =
      "/workspaces/" + encodeURIComponent(workspace) + "/delivery/details" + (query.remote ? "?remote=1" : "");
    void apiClient()
      .request<Local | Remote>(path)
      .then(
        (data) => {
          if (!current) return;
          setLocal(data);
          if ("pulls" in data) update?.(workspace, data);
          else if (query.remote || data.branch !== result?.branch || data.head !== result?.head)
            update?.(workspace);
        },
        () => {
          if (!current) return;
          update?.(workspace);
          setError(query.remote ? "GitHub 查询失败，请检查 origin 和 gh 登录状态" : "无法读取工作区状态");
        },
      )
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [workspace, query, enabled]);
  if (!enabled) return null;
  return (
    <section className="wb-review" aria-label="工作区详情" aria-busy={loading}>
      <div className="wb-commands">
        <button className="wb-button" disabled={loading} onClick={() => run({ remote: false })}>
          刷新变更
        </button>
        {local?.branch && local.head && (
          <button className="wb-button" disabled={loading} onClick={() => run({ remote: true })}>
            查询 GitHub
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {local && (
        <>
          <details>
            <summary>
              {local.branch || "分离的 HEAD"} · 变更 {local.total}
            </summary>
            {local.changes.map((c) => (
              <div key={c.name}>
                <code style={{ whiteSpace: "pre" }}>{c.status}</code> {c.name}
              </div>
            ))}
            {local.total > local.changes.length && <p>仅显示前 {local.changes.length} 项</p>}
          </details>
          <details>
            <summary>最近提交 · {local.commits.length}</summary>
            {local.commits.map((c) => (
              <div key={c.sha}>
                <code title={c.sha}>{c.sha.slice(0, 8)}</code> {c.subject}
              </div>
            ))}
          </details>
          {result && result.branch === local.branch && result.head === local.head && (
            <>
              <p>
                {result.repo} · 开放 PR {result.pulls.length}
              </p>
              {result.pulls.map((p) => (
                <details key={p.number} open>
                  <summary>
                    #{p.number} {p.title}
                    {p.requested ? " · 待我审查" : ""}
                  </summary>
                  <p>
                    检查对应 {p.sha.slice(0, 8)}
                    {p.sha !== local.head ? "（与本地提交不同）" : ""}
                  </p>
                  {p.checks.length === 0 && <p>暂无检查结果</p>}
                  {p.checks.map((c, i) => (
                    <div key={i}>
                      {c.name} · {c.state}
                    </div>
                  ))}
                </details>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}
