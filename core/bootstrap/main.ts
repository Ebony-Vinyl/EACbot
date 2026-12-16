import {recoverScratch} from "../bots/scratch.ts";
import {retain} from "./retention.ts";
import {startup} from "./trial.ts";
import { lockDirectory } from "./directory-guard.ts";
import { SERVER_VERSION } from "./server.ts";
import { connectBotThreads } from "../bots/threads.ts";
import { protectData } from "../bots/protection.ts";
import { BotHomes } from "../bots/home.ts";
import { cleanupReviews } from "../review/cleanup.ts";
import { Workspaces } from "../workspaces/service.ts";
import { HerdrSessions } from "../herdr/sessions.ts";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { discoverLocalComputer, localAgents } from "../environments/local.ts";
import { EnvironmentStore } from "../environments/store.ts";
import { defaultSshRunner } from "../environments/ssh.ts";
import { resolveIdentityFileReference } from "../environments/identity-files.ts";
import { FakeAdapterRegistry } from "../missions/fake-registry.ts";
import { MissionRuntime } from "../missions/runtime.ts";
import { IdentityService } from "../identity/service.ts";
import {
  createProductionTerminalService,
  createUnconfiguredTerminalComposition,
  type TerminalComposition,
} from "../terminal/bootstrap.ts";
import { AgentCatalog } from "./agents.ts";
import { EnvironmentStorePort, InMemoryEnvironmentStore } from "./environments.ts";
import { buildProductionComposition } from "./production.ts";
import { startServer } from "./start.ts";
import { workspaceOwnerMissionAccess } from "./missions.ts";
import type { AgentKind } from "../../packages/contracts/agents.ts";
import type { AgentCatalogPort, EnvironmentPort } from "../http/ports.ts";
import type { ChildLike, SpawnFn } from "../agents/transport/types.ts";

const pairingScope = process.env.EAC_CORE_PAIR_SCOPE ?? "device";
if (pairingScope !== "owner" && pairingScope !== "device") throw new Error("EAC_CORE_PAIR_SCOPE must be owner or device");
const dataDir = process.env.EAC_CORE_DATA_DIR ?? join(process.cwd(), ".eacbot-core");
void cleanupReviews().catch(() => console.warn("无法清理过期差异临时目录"));
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const desktop = process.send !== undefined && process.env.EAC_CORE_DESKTOP_ORIGIN !== undefined;
const guard = await lockDirectory(dataDir).catch(error => {
  if (error instanceof Error && error.message === "任务服务仍被另一个进程占用") {
    process.send?.({type:"eac-core-busy"});
    console.error(error.message);
    process.exit(73);
  }
  throw error;
});
recoverScratch(dataDir);
if (process.argv[2] === "--snapshot-core") {
  console.log(await guard.snapshot(SERVER_VERSION));
  process.exit(0);
}
if (!desktop && process.argv[2] === "--restore-core") {
  if (process.argv[4] !== "--discard-newer-data") throw Error("恢复后会丢弃快照之后的数据，确认请追加 --discard-newer-data");
  await guard.restore(process.argv[3] ?? "");
  process.exit(0);
}
protectData(dataDir);

/** The adapter contract names signals as strings; Node's child only accepts
 * its own signal union. Everything else on the child is structurally what the
 * adapters read. */
const spawnAgent: SpawnFn = (command, args, options) =>
  spawn(command, [...args], {
    env: options.env,
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  }) as unknown as ChildLike;

const useFake = process.env.EAC_CORE_FAKE_AGENTS === "1" || (!desktop && !existsSync(join(dataDir, "core.json")));
const local = !useFake ? await discoverLocalComputer(process.env) : undefined;
async function boot(){
  const agents = useFake ? fakeAgents() : null;
  const production = agents === null
    ? buildProductionComposition({
        dataDir,
        discoveredAgents: local ? localAgents(local) : [],
        spawn: spawnAgent,
        fetch: (input, init) => fetch(input, init),
        hostEnv: process.env,
        onError: (error, context) => process.stderr.write(`${context}: ${describe(error)}\n`),
      })
    : null;
  const runtime = production?.runtime ?? agents!.runtime;
  const catalog: AgentCatalogPort = production?.agents ?? agents!.catalog;
  const computers = openComputers(dataDir);
  const herdr = local ? new HerdrSessions(computers.terminals.service, local, dataDir) : undefined;
  const staticRoot = join(process.cwd(), "dist");
  const identity = new IdentityService();

  const bots = new BotHomes(dataDir, (kind, id) => runtime.contextValue.resolveInstance?.(kind, id));
  const server = await startServer({
    pairingScope: !desktop && pairingScope === "owner" ? "owner" : "device",
    allowRemote: !useFake,
    bots,
    workerRuntime: runtime,
    botThreads: connectBotThreads(runtime.contextValue.db, bots),
    snapshots: runtime.snapshots,
    workspaces: new Workspaces(runtime.contextValue.db, join(dataDir, "worktrees")),
    runtime,
    identity,
    ...workspaceOwnerMissionAccess(runtime, identity),
    herdr,
    ...(desktop ? { cors: { enabled: true, allowedOrigins: [process.env.EAC_CORE_DESKTOP_ORIGIN!] }, printPairingCode: () => {} } : {}),
    agents: catalog,
    environments: computers.environments,
    terminals: computers.terminals.terminals,
    terminalStreams: computers.terminals.terminalStreams,
    ...(existsSync(join(staticRoot, "index.html")) ? { staticRoot } : {}),
    listen: { host: process.env.EAC_CORE_HOST ?? "127.0.0.1", port: Number(process.env.EAC_CORE_PORT ?? 8789) },
    onError: (error, context) => process.stderr.write(`${context}: ${describe(error)}\n`),
  });
  try { retain(dataDir,runtime.contextValue.db,bots.db); } catch { console.warn("本次未完成历史记录清理"); }
  process.stdout.write(`EACbot core listening at ${server.url}\n`);
  if (desktop) {
    const announce = () => {
      const issued = server.identity.desktopOwner();
      process.send!({ type: "eac-core-ready", connection: { baseUrl: `${server.url}/api/v1`, token: issued.token, session: { ...issued.session, expiresAt: new Date(issued.session.expiresAt).toISOString() } } });

    };
    announce();
    process.on("message", (message: { type?: string }) => {
      if (message?.type === "eac-core-renew") announce();
    });
  }

  for (const skipped of production?.skipped ?? []) {
    process.stderr.write(`agent ${skipped.instanceId} skipped: ${skipped.reason}\n`);
  }

  let closing=false;
  const shutdown = async (): Promise<void> => {
    if(closing)return;
    closing=true;
    await server.shutdown();
    bots.db.close();
    herdr?.close();
    computers.terminals.close();
    if (production !== null) production.close();
    else (runtime as MissionRuntime).close();
    if (process.connected) process.disconnect?.();
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  if (desktop) process.once("disconnect", () => void shutdown());
}
await startup(dataDir,guard,SERVER_VERSION,boot).catch(error=>{
 const message=String(error?.message);
 if(/^(安全只读模式|迁移或自检失败|数据库需要更高版本|接管预检)/.test(message)){
 process.send?.({type:"eac-core-blocked",message});
 console.error(message);process.exitCode=78;process.disconnect?.();setTimeout(()=>process.exit(78),100);
 }else throw error;
});

interface Computers {
  readonly environments: EnvironmentPort;
  readonly terminals: TerminalComposition;
}

/** One durable record of the person's computers, read by both the terminal
 * layer and the HTTP routes: a terminal opened from a route and a computer
 * listed by one are the same record. A store that cannot be read leaves the
 * server with neither, rather than stopping it, and says so once. No connection
 * is opened here: the service reaches a computer only when a route asks. */
function openComputers(directory: string): Computers {
  try {
    const store = EnvironmentStore.open({ dataDir: directory });
    const identity = (reference: string) => resolveIdentityFileReference(process.env.EAC_SSH_IDENTITY_REGISTRY || join(directory, "ssh", "identity-files.json"), reference);
    return {
      environments: new EnvironmentStorePort({ store, runner: defaultSshRunner, local, identity }),
      terminals: createProductionTerminalService({
        identity,
        environments: { get: (id) => id === local?.id ? local : store.get(id) },
        refsPath: join(directory, "terminals.json"),
        log: (line) => process.stderr.write(`${line}\n`),
      }),
    };
  } catch (error) {
    process.stderr.write(`terminals are unavailable: ${describe(error)}\n`);
    return {
      environments: new InMemoryEnvironmentStore({ now: () => new Date().toISOString() }),
      terminals: createUnconfiguredTerminalComposition(),
    };
  }
}

/** Development and the visual fixture only: an explicit switch or an absent
 * `core.json`, never a fallback that could show a fake model in an installation
 * that configured real agents. */
function fakeAgents(): { runtime: MissionRuntime; catalog: AgentCatalog } {
  const registry = new FakeAdapterRegistry();
  const fakeRuntime = new MissionRuntime({
    databasePath: join(dataDir, "missions.db"),
    adapters: (kind: AgentKind) => registry.get(kind),
  });
  return {
    runtime: fakeRuntime,
    catalog: new AgentCatalog({ kinds: ["hermes"], describe: (kind) => registry.get(kind)?.describe() }),
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
