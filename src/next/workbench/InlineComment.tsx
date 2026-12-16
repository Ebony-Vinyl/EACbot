import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useMemo, useState, useRef } from "react";
import type { Mission } from "../../../packages/contracts/mission";
import { apiClient, steerMission } from "../../../packages/client-runtime/api";
import { diffLines } from "./diff-lines";
export type Destination = { mission: Mission; enabled: boolean; refresh: () => void };
export function InlineComment({
  destination,
  file,
  version,
  patch,
  truncated,
}: {
  destination: Destination;
  file: string;
  version: string;
  patch: string;
  truncated: boolean;
}) {
  const { mission, enabled, refresh } = destination;
  const [active, select] = useState<number>();
  const [draft, edit] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, report] = useState("");
  const pending = useRef(false);
  const previous = useRef<{ message: string; revision: number; id: string } | undefined>(undefined);
  const lines = useMemo(() => diffLines(patch, truncated), [patch, truncated]);
  const [limit, expand] = useState(100);
  const line = active === undefined ? undefined : lines[active];
  const message = line
    ? "差异批注 " +
      JSON.stringify(file) +
      " · " +
      line.side +
      "第 " +
      line.number +
      " 行 · " +
      version +
      "\n" +
      draft.trim()
    : "";
  const recovery = mission.recovery;
  const running = mission.status === "running" && !!mission.activeRunId;
  const canResume = !running && !!recovery && !recovery.blocked;
  const [confirmation, confirm] = useState<{ line: number } | { revision: number; normal: boolean }>();
  async function submit(confirmed = false) {
    if (pending.current || !enabled || !line || !draft.trim() || (!running && !canResume) || message.length > 500)
      return;
    if (canResume && !confirmed) {
      confirm({ revision: mission.revision, normal: !!recovery?.normal });
      return;
    }
    pending.current = true;
    setBusy(true);
    report("");
    try {
      const revision = mission.revision;
      if (previous.current?.message !== message || previous.current.revision !== revision)
        previous.current = { message, revision, id: crypto.randomUUID() };
      const commandId = previous.current.id;
      if (running) await steerMission(mission.id, revision, message, { commandId });
      else
        await apiClient().request("/missions/" + encodeURIComponent(mission.id) + "/resume", {
          method: "POST",
          body: {
            commandId,
            expectedRevision: revision,
            confirmed: true,
            normalPermissions: !!recovery?.normal,
            message,
          },
        });
      edit("");
      select(undefined);
      report("批注已提交到当前会话");
      refresh();
    } catch {
      report("未确认提交成功，请核对会话后重试。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  if (!lines.length) return <p>没有可批注的文本行</p>;
  return (
    <div className="wb-comments">
      {confirmation && (
        <ConfirmDialog
          open
          title={"line" in confirmation ? "切换批注行" : "发送批注"}
          body={
            "line" in confirmation
              ? "放弃当前行未发送的批注？"
              : confirmation.normal
                ? "这次续接会恢复正常权限，Agent 可以修改文件，修改前仍按审批设置询问。确认发送批注？"
                : "本次仅恢复只读检查，Agent 只能检查和汇报。确认发送批注？"
          }
          tone={"line" in confirmation ? "danger" : "neutral"}
          confirmLabel={"line" in confirmation ? "放弃批注" : "确认发送"}
          cancelLabel="取消"
          onCancel={() => confirm(undefined)}
          onConfirm={() => {
            confirm(undefined);
            if ("line" in confirmation) {
              select(confirmation.line);
              edit("");
              report("");
              return;
            }
            if (
              !canResume ||
              confirmation.revision !== mission.revision ||
              confirmation.normal !== !!recovery?.normal
            ) {
              report("任务状态已变化，请重新确认。");
              return;
            }
            void submit(true);
          }}
        />
      )}
      <p>选择行号添加批注。仅发送位置和批注内容。</p>
      {lines.slice(0, limit).map((row, i) => (
        <div key={i}>
          <button
            className="wb-comment-line"
            type="button"
            disabled={busy}
            aria-pressed={active === i}
            onClick={() => {
              if (active !== i && draft.trim()) {
                confirm({ line: i });
                return;
              }
              select(i);
              if (active !== i) edit("");
              report("");
            }}
          >
            <span>
              {row.side} {row.number}
            </span>
            <code>{row.text}</code>
          </button>
          {active === i && (
            <div>
              <textarea
                aria-label="行内批注"
                className="w-full bg-app"
                rows={3}
                value={draft}
                disabled={busy}
                onChange={(e) => edit(e.target.value)}
              />
              <p>
                {mission.title} · {message.length}/500
              </p>
              {(!enabled || (!running && !canResume)) && <p>{recovery?.blocked || "当前会话暂不可发送"}</p>}
              <button
                type="button"
                className="wb-button"
                disabled={busy || !enabled || (!running && !canResume) || !draft.trim() || message.length > 500}
                onClick={() => void submit()}
              >
                发回当前会话
              </button>
              <button
                type="button"
                className="wb-button"
                disabled={busy}
                onClick={() => {
                  select(undefined);
                  edit("");
                  report("");
                }}
              >
                取消
              </button>
            </div>
          )}
        </div>
      ))}
      {limit < lines.length && (
        <button className="wb-button" onClick={() => expand(limit + 100)}>
          显示更多行
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
