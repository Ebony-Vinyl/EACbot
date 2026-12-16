import { useState } from "react";
import { RESUME_MESSAGE, type Mission } from "../../../packages/contracts/mission.ts";
import { apiClient, useAuth } from "../../../packages/client-runtime/http.ts";

export function RecoveryActions({mission,refresh}: {mission:Mission; refresh:()=>void}) {
  const auth = useAuth();
  const [message,edit] = useState(mission.recovery?.normal ? "" : RESUME_MESSAGE);
  const [choice,select] = useState<"继续"|"放弃"|"从头重来">();
  const [busy,setBusy] = useState(false);
  const [error,report] = useState("");
  const recovery = mission.recovery;
  if (!recovery) return null;
  const interrupted = mission.status === "interrupted";
  if (auth.session?.scope !== "owner") return <p>任务已中断，等待主人处理。</p>;
  async function submit() {
    if (!choice || busy || !recovery) return;
    setBusy(true);
    report("");
    const envelope = {commandId:crypto.randomUUID(),expectedRevision:mission.revision,confirmed:true};
    const abandon = choice === "放弃";
    try {
      await apiClient().request("/missions/" + encodeURIComponent(mission.id) + (abandon ? "/reconcile" : "/resume"), {
        method:"POST",body:abandon ? {...envelope,action:"abandon",runId:recovery.runId} :
          choice === "继续" ? {...envelope,message,normalPermissions:!!recovery.normal} : {...envelope,restart:true},
      });
      refresh();
    } catch(e) { report(e instanceof Error ? e.message : "操作失败，请刷新任务"); }
    finally { setBusy(false); select(undefined); }
  }
  return <fieldset className="min-w-0 p-2 text-ink" disabled={busy}>
    <legend>{interrupted ? "需要我处理 · 任务已中断" : "继续此会话"}</legend>
    {recovery.blocked ? <p>{recovery.blocked}，不能继续。</p> : <button className="wb-button" onClick={() => select("继续")}>继续</button>}
    {interrupted && <><button className="wb-button" onClick={() => select("放弃")}>放弃</button></>}
    {(interrupted || (mission.status === "failed" && mission.error?.code === "usage_limit")) && <button className="wb-button" onClick={() => select("从头重来")}>从头重来</button>}
    {choice && <div>
      {choice === "继续" ? <>
        <p>{recovery.normal ? "这次续接会恢复正常权限，Agent 可以修改文件，修改前仍按审批设置询问。" : "续接回合为只读，Agent 只能检查和汇报。需要修改时请在下一条消息里明确让它做。"}</p>
        <textarea aria-label="续接消息" className="w-full bg-app" rows={4} value={message} maxLength={500} onChange={event => edit(event.target.value)} />
      </> : <p>{choice === "放弃" ? "将此回合标为失败。请核对外部进程是否仍在运行。" : "原任务会从头重新执行，可能重复已经产生的副作用（比如文件改动、提交、推送）。"}</p>}
      <button className="wb-button" onClick={() => select(undefined)}>返回</button>
      <button className="wb-button" disabled={choice === "继续" && (!message.trim() || message.trim() === mission.prompt.trim())} onClick={() => void submit()}>确认{choice}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
