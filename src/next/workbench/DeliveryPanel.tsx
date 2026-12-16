import { useState } from "react";
import { apiClient } from "../../../packages/client-runtime/api.ts";

const labels = { commit: "提交暂存修改", push: "推送分支", pr: "创建 PR" };
type Action = keyof typeof labels;
type Preview = { confirmation:string; target:string; branch:string; head:string; base:string; summary:string };

export function DeliveryPanel({workspace}: {workspace:string}) {
  const [action, setAction] = useState<Action>("commit");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [message, setMessage] = useState("");
  const url = "/workspaces/" + encodeURIComponent(workspace) + "/delivery/";

  function invalidate() {
    setPreview(undefined);
    setMessage("");
  }

  async function submit() {
    setBusy(true);
    invalidate();
    try {
      if (preview) {
        const response = await apiClient().request<{result:string}>(url + "confirm", {
          method:"POST",body:{confirmation:preview.confirmation},
        });
        setMessage(labels[action] + "成功 · " + response.result);
        if (action !== "push") setTitle("");
        if (action === "pr") setBody("");
      } else {
        const next = await apiClient().request<Preview>(url + "preview", {
          method:"POST",body:{action,title:action === "push" ? "" : title, body:action === "pr" ? body : ""},
        });
        setPreview(next);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "操作未完成，请核对目标后重试");
    } finally { setBusy(false); }
  }

  return <details className="wb-delivery">
    <summary>提交、推送与 PR</summary>
    <fieldset disabled={busy}>
      <p>工作台不会运行仓库钩子。需要钩子时请在受信任的终端操作。</p>
      <select aria-label="交付操作" value={action} onChange={e => { invalidate(); setAction(e.target.value as Action); setTitle(""); }}>
        {Object.entries(labels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      {action === "commit" && <p>先在终端用 git add 选择文件。只提交暂存内容，不自动推送。</p>}
      {action !== "commit" && <p>使用 origin 的 GitHub 地址和当前分支。仅包含已提交的改动。</p>}
      {action !== "push" && <label>{action === "pr" ? "PR 标题" : "提交说明"}
        <input value={title} maxLength={256} onChange={e => { invalidate(); setTitle(e.target.value); }} /></label>}
      {action === "pr" && <label>PR 正文<textarea value={body} rows={5} maxLength={16000} onChange={e => { invalidate(); setBody(e.target.value); }} /></label>}
      {preview && <div>
        {preview.target && <p>目标远端 <bdi>{preview.target}</bdi></p>}
        <p>分支 <bdi>{preview.branch}</bdi>{action === "pr" && <> → <bdi>{preview.base}</bdi></>}</p>
        <p>当前提交 <code>{preview.head}</code></p>
        <pre>{preview.summary}</pre>
        <p>预览两分钟内有效，确认后立即执行。</p>
        <button className="wb-link-button" onClick={invalidate}>取消</button>
      </div>}
      <button className="wb-button" onClick={() => void submit()} disabled={busy || (action !== "push" && !title.trim()) || (action === "pr" && !body.trim())}>
        {busy ? "处理中…" : preview ? "确认" + labels[action] : "预览" + labels[action]}
      </button>
    </fieldset>
    {message && <p role="status">{message}</p>}
  </details>;
}
