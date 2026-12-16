import { useState, useEffect, useRef } from "react";
import { apiClient } from "../../../packages/client-runtime/api";
import type {
  Mission,
  PendingMissionApproval as Pending,
} from "../../../packages/contracts/mission";

export function ApprovalQueue({
  missions,
  refresh,
  onlyListed,
}: {
  onlyListed?: boolean;
  missions: readonly Mission[];
  refresh: () => void;
}) {
  const [items, setItems] = useState<Pending[]>();
  const [version, reload] = useState(0);
  const [error, report] = useState("");
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const ids = onlyListed
    ? JSON.stringify(missions.map((m) => m.id).sort())
    : "";
  useEffect(() => {
    const allowed = new Set<string>(ids ? JSON.parse(ids) : []);
    let live = true;
    setItems(undefined);
    void apiClient()
      .request<{ approvals: Pending[] }>("/missions/pending-approvals")
      .then(
        (r) => {
          if (live)
            setItems(
              ids
                ? r.approvals.filter((a) => allowed.has(a.missionId))
                : r.approvals,
            );
        },
        () => {
          if (live) report("无法读取待审批请求");
        },
      );
    return () => {
      live = false;
    };
  }, [version, ids]);
  async function decide(
    p: Pending,
    decision: "allow" | "deny" | "answer",
    answer?: string,
  ) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    report("");
    try {
      await apiClient().request(
        "/missions/" +
          encodeURIComponent(p.missionId) +
          "/approvals/" +
          encodeURIComponent(p.approvalId) +
          "/resolve",
        {
          method: "POST",
          body: {
            commandId: crypto.randomUUID(),
            expectedRevision: p.revision,
            requestId: p.requestId,
            runId: p.runId,
            expectedApprovalRevision: p.approvalRevision,
            decision,
            ...(decision === "answer" ? { answer } : {}),
          },
        },
      );
      refresh();
    } catch {
      report("未确认处理成功，请核对最新请求。");
    } finally {
      pending.current = false;
      setBusy(false);
      reload((n) => n + 1);
    }
  }
  return (
    <>
      <button
        className="wb-button"
        disabled={busy}
        onClick={() => {
          report("");
          reload((n) => n + 1);
        }}
      >
        刷新请求
      </button>
      {error && <p role="alert">{error}</p>}
      {!items && !error && <p role="status">正在读取…</p>}
      {items?.length === 0 && <p>暂无待处理请求</p>}
      {items?.map((p) => {
        const q = p.questions?.[0];
        const choices = q?.options.map((o) => o.label) ?? p.choices ?? [];
        return (
          <fieldset
            key={JSON.stringify([p.runId, p.approvalId, p.approvalRevision])}
            disabled={busy}
            className="my-3 min-w-0 break-words border-t border-edge py-2"
          >
            <legend>
              {missions.find((m) => m.id === p.missionId)?.title ?? p.missionId}{" "}
              · {p.title}
            </legend>
            <p className="whitespace-pre-wrap">{p.summary}</p>
            {p.kind === "approval" ? (
              <>
                <button
                  className="wb-button"
                  onClick={() => void decide(p, "deny")}
                >
                  拒绝
                </button>
                <button
                  className="wb-button"
                  onClick={() => void decide(p, "allow")}
                >
                  允许一次
                </button>
              </>
            ) : p.kind === "question" &&
              !q?.multiple &&
              (p.questions?.length ?? 0) <= 1 ? (
              <>
                <p>{q?.question}</p>
                {choices.map((label) => (
                  <button
                    key={label}
                    className="wb-button"
                    onClick={() => void decide(p, "answer", label)}
                  >
                    {label}
                  </button>
                ))}
                {(!choices.length || q?.freeText) && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const value = new FormData(e.currentTarget).get("answer");
                      if (typeof value === "string" && value.trim())
                        void decide(p, "answer", value.trim());
                    }}
                  >
                    <textarea
                      aria-label="回答"
                      className="w-full bg-app"
                      name="answer"
                      required
                    />
                    <button className="wb-button">发送回答</button>
                  </form>
                )}
                {q?.canDecline && (
                  <button
                    className="wb-button"
                    onClick={() => void decide(p, "deny")}
                  >
                    拒绝回答
                  </button>
                )}
              </>
            ) : (
              <p>暂不支持此请求，请使用原生界面。</p>
            )}
          </fieldset>
        );
      })}
    </>
  );
}
