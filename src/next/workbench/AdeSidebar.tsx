import {QqReceipts} from "./QqReceipts";
import { LegacyAccess } from "@/components/LegacyAccess";
import { remoteMachine } from "../../../packages/client-runtime/http";
import { Workers } from "./Workers";
import { BotHome } from "./BotHome";
import { ReviewContext } from "./WorkspaceDetails";
import { useContext, useEffect, useState } from "react";
import { Circle, CircleAlert, CircleCheck, CircleHelp, CirclePause, CircleX, Clock, Play } from "lucide-react";
import { StoreContext } from "@/state/store";
import { attentionJumpAction, crossBotAttentionThreads } from "@/components/SidebarBotActivity";
import { apiClient } from "../../../packages/client-runtime/api";
import type { Mission } from "../../../packages/contracts/mission";
import { missionLabel, sortMissions } from "./status";
import type { WorkbenchSidebarProps } from "./WorkbenchSidebar";
import "./ade-sidebar.css";

type Workspace = { workspaceId: string; projectId: string; directory: string; branch?: string };
const icons = {
  queued: Clock,
  provisioning: Circle,
  running: Play,
  waiting_input: CircleHelp,
  waiting_children: Clock,
  interrupted: CirclePause,
  resuming: Play,
  succeeded: CircleCheck,
  failed: CircleAlert,
  cancelled: CircleX,
};
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;

export function projectTree(rows: Workspace[], missions: readonly Mission[]) {
  const tree = new Map<string, { name: string; spaces: Map<string, { name: string; path?: string; tasks: Mission[] }> }>();
  const index = new Map(rows.map((row) => [row.workspaceId, row]));
  function space(project: string, name: string, id: string, label: string, path?: string) {
    if (!tree.has(project)) tree.set(project, { name, spaces: new Map() });
    const group = tree.get(project)!;
    if (!group.spaces.has(id)) group.spaces.set(id, { name: label, ...(path ? {path} : {}), tasks: [] });
    return group.spaces.get(id)!;
  }
  for (const row of rows) {
    const root = rows.find((item) => item.projectId === row.projectId && !item.branch);
    space(row.projectId, basename(root?.directory || row.directory), row.workspaceId, row.branch || basename(row.directory), row.directory);
  }
  for (const task of sortMissions(missions)) {
    if (task.botId) continue;
    const row = index.get(task.workspaceId ?? "");
    const env = task.environment;
    const group = row
      ? tree.get(row.projectId)!.spaces.get(row.workspaceId)!
      : space(
          "env:" + env.id,
          env.label,
          task.workspaceId ?? env.id,
          task.workspaceId && !task.workspaceId.startsWith("default:") ? task.workspaceId : "默认工作区",
        );
    group.tasks.push(task);
  }
  return tree;
}

export function AdeSidebar({
  missions,
  onOpenMission,
}: Pick<WorkbenchSidebarProps, "missions" | "onOpenMission">) {
  const app = useContext(StoreContext);
  const [botCount,setBotCount]=useState(0);
  const [bot, setBot] = useState(false);
  const [rows, setRows] = useState<Workspace[]>([]);
  const [failed, setFailed] = useState(false);
  const key = JSON.stringify([...new Set(missions.map((m) => m.workspaceId))].sort());
  useEffect(() => {
    let current = true;
    void apiClient()
      .request<{ workspaces: Workspace[] }>("/workspaces")
      .then(
        (result) => {
          if (current) {
            setRows(result.workspaces);
            setFailed(false);
          }
        },
        () => {
          if (current) {
            setRows([]);
            setFailed(true);
          }
        },
      );
    return () => {
      current = false;
    };
  }, [key]);
  const [receipts,setReceipts]=useState(0);
  const [pendingInstances,setPendingInstances]=useState(0);
  const tasks = sortMissions(missions).filter((m) =>
    !m.botId && !m.workerBotId && ["waiting_input", "interrupted", "failed"].includes(m.status),
  );
  const reviews = useContext(ReviewContext);
  const candidates = [...(reviews?.results ?? [])].flatMap(([workspace, result]) => {
    const mission = missions.find(m => m.workspaceId === workspace);
    return mission ? result.pulls.filter(p => p.requested).map(p => ({ ...p, mission, repo: result.repo })) : [];
  });
  const requested = [...new Map(candidates.map(p => [p.repo + "#" + p.number, p])).values()];
  const attention = app && !remoteMachine
    ? crossBotAttentionThreads(app.state.bots, app.state.pendingQueued, undefined, app.state.groups).filter(
        (entry) => entry.task.activity === "waiting-on-you",
      )
    : [];
  function item(m: Mission) {
    const Icon = icons[m.status];
    return (
      <button key={m.id} type="button" onClick={() => onOpenMission(m.id)} title={missionLabel(m.status)}>
        <Icon size={15} aria-label={missionLabel(m.status)} />
        <span>{m.title}</span>
      </button>
    );
  }
  return (
    <section className="wb-side-section ade-tree">
      <div role="group" aria-label="模式">
        <button type="button" aria-pressed={!bot} onClick={() => setBot(false)}>
          开发
        </button>
        <button hidden={!!remoteMachine} type="button" aria-pressed={bot} onClick={() => setBot(true)}>
          Bot
        </button>
      </div>
      <details open>
        <summary>需要我 · {(remoteMachine ? 0 : receipts) + pendingInstances + botCount + tasks.length + attention.length + requested.length}</summary>
        {!remoteMachine && <QqReceipts onCount={setReceipts} />}
        {!remoteMachine && <LegacyAccess onCount={setPendingInstances} />}
        {!remoteMachine && <Workers onCount={setBotCount} missions={missions} open={onOpenMission} />}
        {tasks.map(item)}
        {requested.map(p => <button key={p.repo + "#" + p.number} type="button" onClick={() => onOpenMission(p.mission.id)}>
          <CircleHelp size={15} />待我审查 · {p.repo} #{p.number} {p.title}
        </button>)}
        {attention.map((entry) => (
          <button
            type="button"
            key={entry.task.threadId}
            onClick={() => {
              app?.dispatch(attentionJumpAction(entry));
            }}
          >
            <CircleHelp size={15} />
            {entry.task.title}
          </button>
        ))}
      </details>
      {bot ? (
        <>
          <BotHome missions={missions} open={onOpenMission} />
          {app &&
            [...app.state.bots.filter((b) => !b.hidden), ...app.state.groups].map((b) => (
              <button key={b.id} type="button" onClick={() => app.dispatch({ type: "select", id: b.id })}>
                {b.name}
              </button>
            ))}
          {!app && <p>当前未连接 Bot 列表</p>}
        </>
      ) : (
        <>
          {failed && <p role="status">无法读取工作区，按电脑列出任务</p>}
          {[...projectTree(rows, missions)].map(([id, group]) => (
            <details key={id} open>
              <summary>{group.name}</summary>
              {[...group.spaces].map(([wid, w]) => (
                <details key={wid} open>
                  <summary title={w.path}>{w.name}</summary>
                  {w.tasks.map(item)}
                  {!w.tasks.length && <p>暂无任务</p>}
                </details>
              ))}
            </details>
          ))}
        </>
      )}
    </section>
  );
}
