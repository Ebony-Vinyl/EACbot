import { useEffect, useState } from "react";
import { api } from "@/state/api";

const path = "/api/platforms/qq/receipts";
type Item = {
  id: string;
  state: string;
  label: string;
  bot: string;
  text?: string;
};
type Status = { items: Item[]; upgrade: boolean; full?:boolean; warnings?:{accountId:string;message:string}[] };
export function QqReceipts({ onCount }: { onCount?: (n: number) => void }) {
  const [status, setStatus] = useState<Status>();
  const [revision, refresh] = useState(0);
  const [error, report] = useState("");
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next = await api<Status>(path, { background: true });
        if (live) {
          setStatus(next);
          onCount?.(next.items.length + Number(next.upgrade)+Number(!!next.full)+(next.warnings?.length??0));
        }
      } catch {
        if (live) {
          setStatus(undefined);
          onCount?.(0);
        }
      } finally {
        if (live) timer = setTimeout(read, 15000);
      }
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [revision, onCount]);
  async function decide(item: Item, action: "retry" | "close") {
    report("");
    try {
      await api(path, {
        method: "POST",
        body: JSON.stringify({ id: item.id, state: item.state, action }),
      });
    } catch {
      report("回执状态可能已变化，请核对后再操作。");
    }
    refresh((n) => n + 1);
  }
  if (!status) return null;
  return (
    <>
      {status.full && <p role="alert">QQ 回执已满，请核对并处理积压记录。已关闭的记录保留 30 天后自动清理。</p>}
      {status.warnings?.map(w=><p key={w.accountId}>{w.accountId} · {w.message}</p>)}
      {status.upgrade && <p role="alert">QQ 插件需要升级</p>}
      {error && <p role="alert">{error}</p>}
      {status.items.map((item) => (
        <details key={item.id}>
          <summary>
            {item.label} · {item.bot} · {item.id.slice(0, 8)}
          </summary>
          {item.text && (
            <>
              <p>{item.text}</p>
              <p>请先在 QQ 核对，重发可能造成重复。</p>
              <button type="button" onClick={() => void decide(item, "retry")}>
                重发
              </button>
            </>
          )}
          <button type="button" onClick={() => void decide(item, "close")}>
            标记已处理
          </button>
        </details>
      ))}
    </>
  );
}
