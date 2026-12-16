import {ArchiveControls,ArchiveMessages} from "./ArchiveControls";
import { useEffect, useState } from "react";
import { apiClient } from "../../../packages/client-runtime/api";
type Report = {
  counts: Record<string, number>;
  added: Record<string, number>;
  issues: string[];
  active: string[];
  proof: string;
  totals?: Record<string, number>;
  committed?: boolean;
};
type Row = {
  id: string;
  old: string; digest?: string; shared?: boolean;
  active?: boolean;
  changed?: boolean;
  kind: string;
  owner: string;
  title: string;
  original?: string;
  drift: boolean;
  unsupported: boolean;
};
const names: Record<string, string> = {
  privateAbout: "关于我（只读）", private: "私聊归档", privateFile:"个人文件",
  bot: "Bot",
  group: "群聊",
  thread: "会话",
  message: "消息",
  memory: "记忆文件",
  mirror: "人格镜像",
  automation: "自动化",
  assignment: "在途任务",
};
function MemberFile({row}:{row:Row}) {
 const [failed,set]=useState(false);
 async function download(){
  try{
   const file=await apiClient().request<{data:string;digest:string}>("/legacy?privateFile="+row.id);
   const bytes=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0));
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");
   if(digest!==row.digest)throw Error();
   const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([bytes],{type:"application/octet-stream"}));
   a.download=row.title.replace(/[^a-zA-Z0-9._-]/g,"_")+".bin";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  }catch{set(true)}
 }
 return <div className="break-all">{row.digest} {row.shared?"共享附件，仅保留引用":<button type="button" onClick={download}>下载归档文件</button>}{failed&&"文件读取或校验失败"}</div>;
}
function History({ id }: { id: string }) {
  const [page, set] = useState(0);
  const [error, fail] = useState(false);
  const [content, show] = useState<{
    messages: { id: string; role: string; text: string }[];
    more: boolean;
  }>();
  useEffect(() => {
    let current = true;
    show(undefined);
    fail(false);
    void apiClient()
      .request<NonNullable<typeof content>>(
        "/legacy?thread=" + id + "&page=" + page,
      )
      .then(
        (d) => {
          if (current) show(d);
        },
        () => {
          if (current) fail(true);
        },
      );
    return () => {
      current = false;
    };
  }, [page, id]);
  return (
    <section>
      {error && <p role="alert">历史读取失败</p>}
      {content?.messages.map((m) => (
        <article key={m.id}>
          <strong>{m.role}</strong>
          <p className="whitespace-pre-wrap">{m.text}</p>
        </article>
      ))}
      {page > 0 && <button onClick={() => set(page - 1)}>上一页</button>}
      {content?.more && <button onClick={() => set(page + 1)}>下一页</button>}
    </section>
  );
}
export function LegacyImport() {
  const [source, choose] = useState("");
  const [preview, show] = useState<Report>();
  const [rows, list] = useState<Row[]>([]);
  const [thread, select] = useState("");
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [interrupt, allow] = useState(false);
  const [copy, ack] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    void apiClient()
      .request<{ archive: Row[] }>("/legacy")
      .then(
        (r) => {
          if (current) list(r.archive);
        },
        () => {
          if (current) fail("读取档案失败");
        },
      );
    return () => {
      current = false;
    };
  }, [version]);
  function change(value: string) {
    choose(value);
    show(undefined);
    allow(false);
    ack(false);
  }
  async function scan(commit: boolean) {
    lock(true);
    fail("");
    try {
      const result = await apiClient().request<Report>("/legacy", {
        method: "POST",
        body: {
          source,
          copy,
          ...(commit ? { proof: preview?.proof, interrupt } : {}),
        },
      });
      show(result);
      allow(false);
      if (result.committed) refresh((v) => v + 1);
    } catch (e) {
      show(undefined);
      fail(e instanceof Error ? e.message : "导入未完成");
    } finally {
      lock(false);
    }
  }
  return (
    <details>
      <summary>导入旧数据与激活</summary>
      <p>
        选择主机上的离线副本。原文件不会被修改。切换后新增内容不会写回旧库。
      </p>
      <input
        disabled={busy}
        placeholder="副本的绝对路径"
        aria-label="来源目录"
        value={source}
        onChange={(e) => change(e.target.value)}
      />
      {window.ogb?.pickFolder && (
        <button
          disabled={busy}
          onClick={async () => {
            const path = await window.ogb?.pickFolder?.();
            if (path) change(path);
          }}
        >
          选择目录
        </button>
      )}
      <label>
        <input
          type="checkbox"
          disabled={busy}
          checked={copy}
          onChange={(e) => ack(e.target.checked)}
        />
        这是离线副本
      </label>
      <button
        disabled={!copy || !source || busy}
        onClick={() => void scan(false)}
      >
        预检
      </button>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <section>
          <h3>{preview.committed ? "导入完成" : "导入前报告"}</h3>
          {Object.entries(preview.counts).map(([key, count]) => (
            <p key={key}>
              {names[key]} · 来源 {count} / 新增 {preview.added[key]}
              {preview.totals && " / 归档总计 " + (preview.totals[key] ?? 0)}
            </p>
          ))}
          {preview.issues.map((s, i) => (
            <p key={i}>{s}</p>
          ))}
          {preview.active.map((s) => (
            <p key={s}>{s}</p>
          ))}
          {!preview.committed && (
            <>
              {preview.active.length > 0 && (
                <label>
                  <input
                    type="checkbox"
                    checked={interrupt}
                    onChange={(e) => allow(e.target.checked)}
                  />
                  以中断状态导入，不重试。旧提问只能查看。
                </label>
              )}
              <button
                disabled={
                  busy || !copy || (!!preview.active.length && !interrupt)
                }
                onClick={() => void scan(true)}
              >
                确认导入只读档案
              </button>
            </>
          )}
        </section>
      )}
      {rows
        .filter((r) => r.kind !== "thread" && r.kind !== "privateFile")
        .map((r) => (
          <article key={r.id}>
            <strong>
              {names[r.kind]} · {r.title}
            </strong>
            {r.kind==="bot"&&<ArchiveControls key={r.id+source+String(copy)+version} row={r} source={copy?source:""} done={()=>refresh(v=>v+1)}/>}
            {r.drift && <p>人格镜像不同，切换前保留两份</p>}
            {r.original && (
              <p>
                原目录 {r.original} 与数据目录重叠或无效，已分配空白工作区。
              </p>
            )}
            {r.kind === "automation" && (
              <p>{r.unsupported ? "新版本暂不支持 · 已暂停" : "已暂停"}</p>
            )}
            {r.kind === "assignment" && <p>已中断 · 仅历史</p>}
            {r.kind==="private"&&<>原 Bot 编号 {r.old} · 只读{rows.filter(t=>t.kind==="privateFile"&&t.owner===r.owner).map(t=><div key={t.id}>{t.title}<MemberFile row={t}/></div>)}</>}
            {["bot", "group","private"].includes(r.kind) &&
              rows
                .filter((t) => t.kind === "thread" && t.owner === r.owner)
                .map((t) => (
                  <button key={t.id} onClick={() => select(t.id)}>
                    {t.title}
                  </button>
                ))}
          </article>
        ))}
      {rows
        .filter((r) => r.kind === "thread" && r.owner === "orphan")
        .map((t) => (
          <button key={t.id} onClick={() => select(t.id)}>
            未归属 · {t.title}
          </button>
        ))}
      {thread && (
        <>
          <button onClick={() => select("")}>关闭历史</button>
          <History key={thread} id={thread} />
          {rows.some(b=>b.kind==="bot"&&b.active&&b.owner===rows.find(t=>t.id===thread)?.owner)&&<ArchiveMessages key={"new"+thread} id={thread}/>}
        </>
      )}
    </details>
  );
}
