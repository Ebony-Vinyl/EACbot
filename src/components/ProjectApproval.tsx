import { useState, useEffect } from "react";
import { api } from "@/state/api";
type Summary = {
  bound: boolean;
  bots: {
    id: string;
    name: string;
    project: string;
    proof: string;
    approved: boolean;
    eligible: boolean;
    scopes: Record<string, string>;
    tools: Record<string, { tools: string[] | "*" }>;
  }[];
};
const path = "/api/connectors/project-approval";
export function ProjectApproval({
  id,
  revision,
}: {
  id?: string;
  revision?: string;
}) {
  const [data, set] = useState<Summary>();
  const [error, fail] = useState(false);
  const [refresh, reload] = useState(0);
  useEffect(() => {
    let active = true;
    set(undefined);
    void api<Summary>(path, { background: true }).then(
      (next) => {
        if (active) set(next);
      },
      () => {
        if (active) fail(true);
      },
    );
    return () => {
      active = false;
    };
  }, [id, revision, refresh]);
  if (!data)
    return error && id ? (
      <p role="alert">无法读取项目权限，请在本机重试。</p>
    ) : null;
  if (!data.bound) return <p>需要绑定你自己的 Composio 项目</p>;
  const rows = data.bots.filter((b) => (id ? b.id === id : !b.approved));
  if (!rows.length) return null;
  return (
    <section className="my-2 text-sm text-ink">
      {rows.map((b) => (
        <div key={b.id} className="my-2">
          <p>
            {b.name} · 项目 {b.project} ·{" "}
            {b.approved
              ? "已核准当前项目"
              : "连接器暂停，请在 Bot 访问设置中核准当前项目"}
          </p>
          {id && (
            <>
              <p>触发器仍暂停，需单独审核。</p>
              {b.eligible ? (
                <>
                  <pre className="whitespace-pre-wrap break-all">
                    {JSON.stringify({ 范围: b.scopes, 工具: b.tools }, null, 2)}
                  </pre>
                  <button
                    type="button"
                    className="ui-button"
                    onClick={async () => {
                      fail(false);
                      try {
                        await api(path, {
                          method: "POST",
                          body: JSON.stringify({
                            id: b.id,
                            proof: b.proof,
                            action: b.approved ? "revoke" : "approve",
                          }),
                        });
                      } catch {
                        fail(true);
                      } finally {
                        reload((v) => v + 1);
                      }
                    }}
                  >
                    {b.approved ? "撤销项目授权" : "对此项目沿用上方清单"}
                  </button>
                </>
              ) : (
                <p>请先为同一个应用选择范围和工具并保存。</p>
              )}
            </>
          )}
        </div>
      ))}
      {error && <p role="alert">项目或清单可能已变化，请重新核对。</p>}
    </section>
  );
}
