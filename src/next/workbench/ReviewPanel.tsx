import { InlineComment, type Destination } from "./InlineComment";
import { ReviewContext, WorkspaceDetails } from "./WorkspaceDetails";
import { DeliveryPanel } from "./DeliveryPanel.tsx";
import { lazy, Suspense, useContext, useEffect, useState } from "react";
import { apiClient } from "../../../packages/client-runtime/api.ts";

const Diff = lazy(() => import("../../components/CodeBlock.tsx").then(module => ({ default: module.CodeBlock })));
type Source = { git: boolean; branches?: string[] };
type Result = { files: {name:string; status:string}[]; patch:string; truncated:boolean; ancestor?:string; head?:string };

function useQuery<T>(url: string, version: number) {
  const [response, setResponse] = useState<{url:string; version:number; data?:T; error?:string}>();
  useEffect(() => {
    if (!url) return;
    let live = true;
    void apiClient().request<T>(url).then(data => {
      if (live) setResponse({url,version,data});
    }).catch(e => {
      if (live) setResponse({url,version,error:e instanceof Error ? e.message : "差异不可用"});
    });
    return () => { live = false; };
  }, [url, version]);
  return response?.url === url && response.version === version ? response : undefined;
}

export function ReviewPanel({workspace, runs,destination}: {workspace:string; runs:readonly string[];destination?:Destination}) {
  const modern=useContext(ReviewContext);
  const [annotate,setAnnotate]=useState(false);
  const url = "/workspaces/" + encodeURIComponent(workspace) + "/review";
  const [version, refresh] = useState(0);
  const source = useQuery<Source>(url, version);
  const [mode, switchMode] = useState<"branch"|"turn">("branch");
  const [base, selectBase] = useState("");
  const [run, selectRun] = useState("");
  const [file, selectFile] = useState("");
  const branch = mode === "branch";
  const query = branch ? base && "/branch?base=" + encodeURIComponent(base) : run && "/turn/" + encodeURIComponent(run);
  const response = useQuery<Result>(source?.data?.git && query ? url + query + (file ? (branch ? "&" : "?") + "file=" + encodeURIComponent(file) : "") : "", version);
  const result = response?.data;
  if (!source || source.data?.git === false) return null;
  return <>
    {source.data?.git && <WorkspaceDetails key={workspace} workspace={workspace} />}
    <details className="wb-review">
    <summary>查看差异</summary>
    <button className="wb-link-button" onClick={() => { selectFile(""); refresh(v => v+1); }}>刷新差异</button>
    {source.error ? <p role="alert">{source.error}</p> : <>
      <div className="wb-commands">
        <button className="wb-button" aria-pressed={branch} onClick={() => { switchMode("branch"); selectFile(""); }}>整条分支</button>
        <button className="wb-button" aria-pressed={!branch} onClick={() => { switchMode("turn"); selectFile(""); }}>单个回合</button>
      </div>
      {branch ? <>
        <p>从共同祖先到当前提交，不含未提交的修改。</p>
        <select aria-label="基准分支" value={base} onChange={e => {selectBase(e.target.value); selectFile("");}}>
          <option value="">选择基准分支</option>
          {source.data?.branches?.map(ref => <option key={ref} value={ref}>{ref.replace(/^refs\/(heads|remotes)\//,"")}</option>)}
        </select>
      </> : <>
        <p>包括回合期间你本人和其他任务的改动。重叠回合的改动可能混在一起。</p>
        <select aria-label="对比回合" value={run} onChange={e => {selectRun(e.target.value); selectFile("");}}>
          <option value="">选择回合</option>
          {runs.map((id,i) => <option key={id} value={id}>第 {i+1} 回合 · {id.slice(0,8)}</option>)}
        </select>
      </>}
      {query && !response && <p role="status">正在读取差异…</p>}
      {response?.error && <p role="alert">{response.error}</p>}
      {result?.ancestor && <p><code>{result.ancestor.slice(0,8)} → {result.head?.slice(0,8)}</code></p>}
      {result?.files.length === 0 && <p>没有文件差异</p>}
      {result?.files.map(entry => <button key={entry.name} className="wb-link-button" aria-pressed={file === entry.name} onClick={() => selectFile(entry.name)}>
        {entry.status === "A" ? "新增" : entry.status === "D" ? "删除" : "修改"} · {entry.name}
      </button>)}
      {file && result && <>
        <strong>{file}</strong>
        {result.truncated && <p>仅显示前 256 KiB。</p>}
        {modern && destination && <button type="button" className="wb-button" aria-pressed={annotate} onClick={()=>setAnnotate(!annotate)}>{annotate?"返回差异":"行内批注"}</button>}
        {modern && destination && annotate ? <InlineComment key={JSON.stringify([destination.mission.id,destination.mission.activeRunId,destination.mission.recovery?.runId,file,query,result.head,result.ancestor])}
          destination={destination} file={file} version={branch ? result.ancestor+" → "+result.head : "回合 "+run} patch={result.patch} truncated={result.truncated} /> :
        <Suspense fallback={<pre>{result.patch}</pre>}><Diff code={result.patch} lang="diff" /></Suspense>}
      </>}
    </>}
  </details>
    {source.data?.git && <DeliveryPanel key={workspace} workspace={workspace} />}
  </>;
}
