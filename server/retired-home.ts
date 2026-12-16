import { homedir } from "node:os";
import { join } from "node:path";

export function rejectPersonalHome(env: NodeJS.ProcessEnv, home = homedir()) {
  if (env.EAC_CLOUD_ROLE !== "home") return;
  const directory = env.EAC_DATA_DIR || join(home, ".eacbot");
  throw new Error(`个人托管已停止。你的数据还在 ${directory}，请按 docs/personal-home-migration.md 导出，并在自己的主机上部署常驻 core。`);
}

rejectPersonalHome(process.env, process.env.HOME || homedir());
