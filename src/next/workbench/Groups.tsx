import { useEffect, useState } from "react";
import { apiClient } from "../../../packages/client-runtime/api";
type Member = { id: string; name: string };
type Group = Member & { members: Member[]; lead: string };
type Line = {
  id: string;
  author: string;
  body: string;
  state: string;
  mission: string | null;
};
const message = (e: unknown) =>
  e instanceof Error ? e.message : "读取群聊失败";
export function Groups({
  bots,
  open,
}: {
  bots: Member[];
  open: (id: string) => void;
}) {
  const [groups, show] = useState<Group[]>([]);
  const [id, select] = useState("");
  const [error, report] = useState("");
  const [version, refresh] = useState(0);
  const [busy, lock] = useState(false);
  useEffect(() => {
    let live = true;
    void apiClient()
      .request<{ groups: Group[] }>("/groups")
      .then(
        (d) => {
          if (live) show(d.groups);
        },
        (e) => {
          if (live) report(message(e));
        },
      );
    return () => {
      live = false;
    };
  }, [version, bots]);
  const room = groups.find((g) => g.id === id);
  return (
    <details>
      <summary>群聊 · {groups.length}</summary>
      {error && <p role="alert">{error}</p>}
      <details>
        <summary>创建群聊</summary>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const f = e.currentTarget;
            const d = new FormData(f);
            lock(true);
            report("");
            try {
              const result = await apiClient().request<{ id: string }>(
                "/groups",
                {
                  method: "POST",
                  body: {
                    name: d.get("name"),
                    members: d.getAll("member"),
                    lead: d.get("lead"),
                  },
                },
              );
              select(result.id);
              refresh((v) => v + 1);
              f.reset();
            } catch (err) {
              report(message(err));
            } finally {
              lock(false);
            }
          }}
        >
          <input name="name" placeholder="群名" aria-label="群名" required />
          {bots.map((b) => (
            <label key={b.id}>
              <input type="checkbox" value={b.id} name="member" />
              {b.name}
            </label>
          ))}
          <select name="lead" aria-label="未点名时的回复人">
            <option value="mentions">只回应点名</option>
            <option value="everyone">全员回复</option>
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                默认 · {b.name}
              </option>
            ))}
          </select>
          <button disabled={busy}>创建</button>
        </form>
      </details>
      {groups.map((g) => (
        <button
          key={g.id}
          aria-pressed={id === g.id}
          onClick={() => select(g.id)}
        >
          {g.name}
        </button>
      ))}
      {room && <Conversation room={room} key={room.id} open={open} />}
    </details>
  );
}
function Conversation({
  room,
  open,
}: {
  room: Group;
  open: (id: string) => void;
}) {
  const [lines, show] = useState<Line[]>([]);
  const [text, edit] = useState("");
  const [request, renew] = useState(() => crypto.randomUUID());
  const [busy, lock] = useState(false);
  const [version, refresh] = useState(0);
  const [error, report] = useState("");
  const path = "/groups/" + room.id;
  const active = lines.some(
    (l) => l.state === "running" || l.state === "queued",
  );
  useEffect(() => {
    if (busy) return;
    let live = true;
    void apiClient()
      .request<{ lines: Line[] }>(path)
      .then(
        (d) => {
          if (live) show(d.lines);
        },
        (e) => {
          if (live) report(message(e));
        },
      );
    const timer = setTimeout(
      () => refresh((v) => v + 1),
      active ? 2000 : 15000,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [path, version, busy, active]);
  return (
    <section>
      <p>最近 100 条 · 回复中点名可再交接一次，每人每轮只发言一次。</p>
      {lines.map((l) => (
        <article key={l.id}>
          <strong>
            {l.author === "owner"
              ? "我"
              : room.members.find((m) => m.id === l.author)?.name}
          </strong>
          <p className="whitespace-pre-wrap">
            {l.body ||
              (
                {
                  queued: "等待发言",
                  running: "处理中",
                  failed: "失败",
                  cancelled: "已取消",
                  interrupted: "已中断",
                } as Record<string, string>
              )[l.state]}
          </p>
          {l.mission && (
            <button onClick={() => open(l.mission!)}>查看任务和审批</button>
          )}
        </article>
      ))}
      {error && <p role="alert">{error}</p>}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          lock(true);
          report("");
          try {
            const result = await apiClient().request<{ lines: Line[] }>(path, {
              method: "POST",
              body: { text, request },
            });
            show(result.lines);
            edit("");
            renew(crypto.randomUUID());
          } catch (err) {
            report(message(err));
          } finally {
            lock(false);
          }
        }}
      >
        {room.members.map((m) => (
          <button
            disabled={busy}
            key={m.id}
            type="button"
            onClick={() => {
              edit((t) => t + " @" + m.name + " ");
              renew(crypto.randomUUID());
            }}
          >
            @{m.name}
          </button>
        ))}
        <textarea
          required
          disabled={busy}
          value={text}
          maxLength={12000}
          aria-label="群消息"
          onChange={(e) => {
            edit(e.target.value);
            renew(crypto.randomUUID());
          }}
        />
        <button disabled={busy || active || !text.trim()}>发送</button>
      </form>
    </section>
  );
}
