import {QqReceipts} from "./QqReceipts";
import { t } from "@/lib/i18n";
import { ProjectApproval } from "@/components/ProjectApproval";
import { LegacyImport } from "./LegacyImport";
import { Groups } from "./Groups";
import { Automations } from "./Automations";
import { Workers } from "./Workers";
import { useState, useEffect } from "react";
import { apiClient } from "../../../packages/client-runtime/api";
import {
  itemStates,
  linkKinds,
  type BotItem,
} from "../../../packages/contracts/bot-items";
import type { Mission } from "../../../packages/contracts/mission";
import { missionLabel } from "./status";

type Bot = { noTools?: boolean; id: string; name: string; agent: string; instanceId: string };
type Props = { missions: readonly Mission[]; open: (id: string) => void };
const labels = {
  waiting: "等你",
  active: "进行中",
  external: "等外部",
  planned: "计划",
  done: "完成",
};
const kinds = { dispatch: "派发", pr: "PR", url: "网址", file: "文件" };
const failure = (error: unknown) =>
  error instanceof Error ? error.message : "操作失败，请重试";
export function BotHome(props: Props) {
  const [instances, setInstances] = useState<{ kind: string; id: string }[]>(
    [],
  );
  const [preset, setPreset] = useState(false);
  const [agent, choose] = useState("");
  const [bots, setBots] = useState<Bot[]>([]);
  const [id, select] = useState("");
  const [error, report] = useState("");
  const [busy, lock] = useState(false);
  useEffect(() => {
    let current = true;
    void apiClient()
      .request<{ instances?: { kind: string; id: string }[] }>("/agents")
      .then(
        (data) => {
          if (!current) return;
          const usable = (data.instances ?? []).filter(
            (i) => !["hermes", "openCode"].includes(i.kind),
          );
          setInstances(usable);
          choose(usable[0]?.kind ?? "");
        },
        (e) => {
          if (current) report(failure(e));
        },
      );
    void apiClient()
      .request<{ bots: Bot[] }>("/bots")
      .then(
        (data) => {
          if (current) setBots(data.bots);
        },
        (e) => {
          if (current) report(failure(e));
        },
      );
    return () => {
      current = false;
    };
  }, []);
  const bot = bots.find((b) => b.id === id) ?? bots[0];
  return (
    <div className="bot-home">
      <LegacyImport />
      <QqReceipts />
      <ProjectApproval />
      <Groups bots={bots.filter(b=>b.agent!=="hermes"&&b.agent!=="openCode")} open={props.open} />
      <details open={!bots.length}>
        <summary>新建 Bot</summary>
        <label><input type="checkbox" checked={preset} onChange={e=>{
          setPreset(e.target.checked);
          choose(e.target.checked?"":instances[0]?.kind??"");
        }}/>Hermes 预置 Bot</label>
        {preset&&<p>这是本地助手，不使用 Hermes 引擎。请选择实际运行的引擎和实例。旧任务仍在任务标签中。</p>}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            lock(true);
            report("");
            try {
              const result = await apiClient().request<{ bot: Bot }>("/bots", {
                method: "POST",
                body: { ...Object.fromEntries(new FormData(form)), skills: [], ...(preset?{preset:"hermes"}:{}) },
              });
              setBots((old) => [
                result.bot,
                ...old.filter((b) => b.id !== result.bot.id),
              ]);
              select(result.bot.id);
              form.reset();
            } catch (err) {
              report(failure(err));
            } finally {
              lock(false);
            }
          }}
        >
          <input
            required
            key={String(preset)}
            defaultValue={preset?"Hermes":""}
            name="name"
            placeholder="Bot 名称"
            aria-label="Bot 名称"
          />
          <select
            required
            name="agent"
            aria-label="Agent"
            value={agent}
            onChange={(e) => choose(e.target.value)}
          >
            {preset&&<option value="">选择引擎</option>}
            {[...new Set(instances.filter(i=>!preset||i.kind==="claudeCode"||i.kind==="codex").map((i) => i.kind))].map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
          <select required key={agent} name="instanceId" aria-label="实例">
            {preset&&<option value="">选择本机实例</option>}
            {instances
              .filter((i) => i.kind === agent)
              .map((i) => (
                <option key={i.id}>{i.id}</option>
              ))}
          </select>
          {!instances.some(i=>!preset||["claudeCode","codex"].includes(i.kind)) && <p>暂无可用实例，请先配置本机 Agent</p>}
          <button disabled={busy || !agent}>创建</button>
        </form>
      </details>
      {error && <p role="alert">{error}</p>}
      {bot && (
        <>
          <select
            aria-label="选择 Bot"
            value={bot.id}
            onChange={(e) => select(e.target.value)}
          >
            {bots.map((b) => (
              <option value={b.id} key={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <Profile key={bot.id} bot={bot} {...props} />
        </>
      )}
    </div>
  );
}

function Profile({ missions, open, bot }: Props & { bot: Bot }) {
  const path = "/bots/" + bot.id + "/items";
  const [items, setItems] = useState<BotItem[]>();
  const [error, report] = useState("");
  const [busy, lock] = useState(false);
  const [refresh, reload] = useState(0);
  const [command, setCommand] = useState<{ key: string; id: string }>();
  const threads = missions.filter((m) => m.botId === bot.id);
  function threadButton(m:Mission){
    return <button type="button" key={m.id} onClick={()=>open(m.id)}>
      {m===main?"主会话 · "+m.agent:m.title} · {missionLabel(m.status)}
    </button>;
  }
  const main = threads.find((m) => m.botThread === "main");
  useEffect(() => {
    let live = true;
    void apiClient()
      .request<{ items: BotItem[] }>(path)
      .then(
        (r) => {
          if (live) setItems(r.items);
        },
        (e) => {
          if (live) report(failure(e));
        },
      );
    return () => {
      live = false;
    };
  }, [path, refresh]);
  async function save(body: Partial<BotItem>) {
    lock(true);
    report("");
    try {
      setItems(
        (
          await apiClient().request<{ items: BotItem[] }>(path, {
            method: "POST",
            body,
          })
        ).items,
      );
      return true;
    } catch (e) {
      report(failure(e));
      return false;
    } finally {
      lock(false);
    }
  }
  return (
    <>
      <h3>
        {bot.name} · {bot.agent}
      </h3>
      {bot.noTools && <p>{t("workspaceTabs.noToolsContext")}</p>}
      {error && <p role="alert">{error}</p>}
      <Automations bot={bot.id} open={open} />
      <Workers bot={bot.id} missions={missions} open={open} />
      {threads.filter(m=>!m.foldGroup).map(threadButton)}
      {Array.from(new Set(threads.flatMap(m=>m.foldGroup?[m.foldGroup]:[]))).map(group=>{
        const rows=threads.filter(m=>m.foldGroup===group);
        return <details key={group}><summary>{group} · {rows.length}</summary>{rows.map(threadButton)}</details>;
      })}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const prompt = String(new FormData(form).get("prompt")).trim();
          if (!prompt) return;
          const botThread = main ? "other" : "main";
          const key = botThread + prompt;
          const commandId =
            command?.key === key ? command.id : crypto.randomUUID();
          setCommand({ key, id: commandId });
          lock(true);
          report("");
          try {
            const result = await apiClient().request<{ missionId: string }>(
              "/missions",
              {
                method: "POST",
                body: {
                  botId: bot.id,
                  botThread,
                  agent: bot.agent,
                  agentInstanceId: bot.instanceId,
                  commandId,
                  prompt,
                  title: bot.name.slice(0,80)+" · "+bot.agent+" · "+prompt.slice(0,80),
                  environment: {
                    id: "local",
                    kind: "local",
                    label: "这台电脑",
                    authMode: "subscription",
                  },
                },
              },
            );
            form.reset();
            setCommand(undefined);
            open(result.missionId);
          } catch (err) {
            report(failure(err));
          } finally {
            lock(false);
          }
        }}
      >
        <textarea
          required
          name="prompt"
          aria-label="首条消息"
          placeholder="首条消息"
        />
        <button disabled={busy}>{main ? "新建其他会话" : "开启主会话"}</button>
      </form>
      <button
        disabled={busy}
        onClick={() => {
          setItems(undefined);
          report("");
          reload((n) => n + 1);
        }}
      >
        刷新事项
      </button>
      {items && (
        <>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = e.currentTarget;
              if (
                await save({
                  title: String(new FormData(f).get("title")),
                  state: "planned",
                  links: [],
                })
              )
                f.reset();
            }}
          >
            <input
              required
              name="title"
              maxLength={200}
              aria-label="事项标题"
              placeholder="计划做什么？"
            />
            <button disabled={busy}>加入计划</button>
          </form>
          {itemStates
            .filter((s) => s !== "external" && s !== "waiting")
            .map((group) => {
              const rows = items.filter(
                (i) =>
                  (i.state === "external" || i.state === "waiting"
                    ? "active"
                    : i.state) === group,
              );
              return (
                <details open key={group}>
                  <summary>
                    {labels[group]} · {rows.length}
                  </summary>
                  {rows.map((i) => (
                    <article key={i.id}>
                      <strong>{i.title}</strong>
                      <select
                        disabled={busy}
                        aria-label={i.title + " 状态"}
                        value={i.state}
                        onChange={(e) =>
                          void save({
                            ...i,
                            state: e.target.value as BotItem["state"],
                          })
                        }
                      >
                        {itemStates
                          .filter((s) => s !== "waiting")
                          .map((s) => (
                            <option key={s} value={s}>
                              {labels[s]}
                            </option>
                          ))}
                      </select>
                      {i.links.map((l, n) => (
                        <p key={n}>
                          {kinds[l.kind]} ·{" "}
                          {l.kind === "dispatch" &&
                          threads.some((m) => m.id === l.value) ? (
                            <button onClick={() => open(l.value)}>
                              {threads.find((m) => m.id === l.value)?.title}
                            </button>
                          ) : (
                            l.value
                          )}
                        </p>
                      ))}
                      {threads.length > 0 && (
                        <select
                          disabled={busy}
                          aria-label="关联会话"
                          value=""
                          onChange={(e) => {
                            if (e.target.value)
                              void save({
                                ...i,
                                links: [
                                  ...i.links,
                                  { kind: "dispatch", value: e.target.value },
                                ],
                              });
                          }}
                        >
                          <option value="">关联会话…</option>
                          {threads
                            .filter(
                              (m) =>
                                !i.links.some(
                                  (l) =>
                                    l.kind === "dispatch" && l.value === m.id,
                                ),
                            )
                            .map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.title}
                              </option>
                            ))}
                        </select>
                      )}
                      <details>
                        <summary>添加关联</summary>
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            const f = e.currentTarget;
                            const data = new FormData(f);
                            if (
                              await save({
                                ...i,
                                links: [
                                  ...i.links,
                                  {
                                    kind: data.get(
                                      "kind",
                                    ) as (typeof linkKinds)[number],
                                    value: String(data.get("value")),
                                  },
                                ],
                              })
                            )
                              f.reset();
                          }}
                        >
                          <select name="kind" aria-label="关联类型">
                            {linkKinds.map((k) => (
                              <option key={k} value={k}>
                                {kinds[k]}
                              </option>
                            ))}
                          </select>
                          <input
                            required
                            name="value"
                            placeholder="编号、地址或路径"
                            aria-label="关联内容"
                          />
                          <button disabled={busy}>添加</button>
                        </form>
                      </details>
                    </article>
                  ))}
                </details>
              );
            })}
        </>
      )}
    </>
  );
}
