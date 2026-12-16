import {boundMcpFiles} from "./archive-bindings.ts";
import type { Database } from "../missions/db.ts";
import { CommandError, type MissionCommand } from "../../packages/contracts/commands.ts";
import type { BotHomes } from "./home.ts";

const homes = new WeakMap<Database, BotHomes>();

export function connectBotThreads(db: Database, bots: BotHomes) {
  homes.set(db, bots);
  return (id: string) => {
    bots.get(id);
    return db.prepare(`SELECT t.id AS threadId,t.mission_id AS missionId,t.title,t.created_at AS createdAt,b.kind
      FROM bot_threads b JOIN threads t ON t.mission_id=b.mission_id
      WHERE b.bot_id=? ORDER BY b.kind,t.created_at DESC`).all(id);
  };
}

function profiles(db: Database) {
  const bots = homes.get(db);
  if (!bots) throw new CommandError("capability_missing", "Bot 服务不可用");
  return bots;
}

export function bindBot(db: Database, command: Extract<MissionCommand,{type:"mission.create"}>, mission: string) {
  if (command.botId === undefined && command.botThread === undefined) return;
  const id = command.botId;
  if (!id || !command.botThread || command.workspaceId !== undefined || command.parentMissionId !== undefined ||
      command.environment.kind !== "local" || command.agent === "hermes" || command.agent === "openCode")
    throw new CommandError("invalid_request","Bot 会话需要独立的本地工作目录");
  const bot = profiles(db).get(id);
  checkImported(db,id);
  if (bot.agent !== command.agent || bot.instanceId !== command.agentInstanceId)
    throw new CommandError("invalid_request","请使用 Bot 当前绑定的实例");
  if (!db.prepare("INSERT INTO bot_threads VALUES(?,?,?) ON CONFLICT DO NOTHING").run(mission,id,command.botThread).changes)
    throw new CommandError("invalid_request","此 Bot 已有主会话");
}

export function botIdentity(db: Database, mission: string) {
  const id = db.prepare("SELECT bot_id FROM bot_threads WHERE mission_id=?").get(mission)?.bot_id;
  if (typeof id !== "string") return "";
  const bots = profiles(db);
  return "Bot " + JSON.stringify(bots.get(id).name) + bots.prompt(id) + "\n\n";
}

function checkImported(db: Database,id:string){
  const bots=profiles(db);
  const record=bots.activation(id);
  if(record && (process.env.EAC_CORE_TAKEOVER!=="1" || bots.get(id).agent!=="claudeCode" ||
    (record.mode==="none" && process.env.EAC_CORE_QQ_GUEST_CLAUDE_VERIFIED!=="1")))
    throw new CommandError("invalid_request","归档助手当前只读");
  return record;
}

export function botContext(db: Database, mission: string) {
  const id = db.prepare("SELECT bot_id FROM bot_threads WHERE mission_id=?").get(mission)?.bot_id;
  if (typeof id !== "string") return;
  const bots = profiles(db);
  const record=checkImported(db,id);
  return {
    noTools:record?.mode==="none",
    configs:record?.mode==="default"?boundMcpFiles(bots,id):[],
    policy: { workspaceId: "bot:" + id, cwd: bots.workingDirectory(id), permissions: "native-default" as const },
    identity: botIdentity(db, mission),
  };
}
