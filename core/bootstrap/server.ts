import {registerQq} from "../bots/qq.ts";
import { registerGroups } from "../bots/groups.ts";
import { registerAutomations } from "../bots/automations.ts";
import { registerWorkers } from "../bots/workers.ts";
import type { MissionRuntime } from "../missions/runtime.ts";
import type { connectBotThreads } from "../bots/threads.ts";
import {syncPausedRules} from "../bots/activate-rules.ts";
import {registerActivation} from "../bots/activation.ts";
import { registerBots } from "../bots/routes.ts";
import type { BotHomes } from "../bots/home.ts";
import { registerDelivery } from "../source-control/routes.ts";
import { registerReview } from "../review/routes.ts";
import { registerSnapshots } from "../snapshots/routes.ts";
import type { Snapshots } from "../snapshots/outbox.ts";
import type { Workspaces } from "../workspaces/service.ts";
import { registerWorkspaceRoutes } from "../workspaces/routes.ts";
import type { HerdrSessions } from "../herdr/sessions.ts";
import { registerHerdrRoutes } from "../herdr/routes.ts";
import { EventHub } from "../events/hub.ts";
import type { NotificationKind } from "../events/hub.ts";
import type { IdentityService } from "../identity/service.ts";
import { Router } from "../http/router.ts";
import { createHttpLayer, type HttpLayer } from "../http/server.ts";
import { createStaticHandler } from "../http/static.ts";
import { registerRoutes, type RouteDeps } from "../http/routes.ts";
import { registerEventsRoute } from "../http/events-route.ts";
import { registerTerminalStreamRoute } from "../http/terminal-stream.ts";
import type { AgentCatalogPort, EnvironmentPort, MissionPort, TerminalPort, TerminalStreamHandler } from "../http/ports.ts";

import { turnDiff } from "../review/query.ts";
import { ApiError as GrantError } from "../http/errors.ts";
import { islandAttention } from "../missions/attention.ts";
import { machines } from "../http/machines.ts";
import { EnvironmentStorePort } from "./environments.ts";

export const SERVER_VERSION = "0.2.1-core.2";

export interface ServerComposition {
  readonly snapshots?: Snapshots;
  readonly workerRuntime?: MissionRuntime;
  readonly botThreads?: ReturnType<typeof connectBotThreads>;
  readonly bots?: BotHomes;
  readonly workspaces?: Workspaces;
  readonly herdr?: HerdrSessions;
  readonly missions: MissionPort;
  readonly identity: IdentityService;
  readonly agents: AgentCatalogPort;
  readonly environments: EnvironmentPort;
  readonly terminals: TerminalPort;
  readonly terminalStreams: TerminalStreamHandler;
  readonly now?: () => string;
  readonly allowRemote?: boolean;
  readonly version?: string;
  readonly cors?: { readonly enabled: boolean; readonly allowedOrigins?: readonly string[] };
  /** A built workbench directory to serve beside `/api`. Omitted in tests and
   * in a headless process, where the API is the whole surface. */
  readonly staticRoot?: string;
  readonly replayLimit?: number;
  readonly log?: (line: string) => void;
  readonly onError?: (error: unknown, context: string) => void;
}

export interface ComposedServer {
  readonly layer: HttpLayer;
  readonly events: EventHub;
  readonly router: Router;
  /** Publishes a mission notification. The composition calls this after a
   * durable write; the HTTP layer only reads it. */
  readonly publish: (input: { kind: NotificationKind; missionId?: string; runId?: string; revision?: number; eventId?: string }) => void;
  /** Closes the event stream, then the HTTP layer. Ordered so a client sees
   * `server.shutdown` before its connection drops. */
  shutdown(): Promise<void>;
}

/** Wires the layers without owning any of them. Nothing here decides policy:
 * scopes live in identity, commands in the mission runtime, and this file only
 * states which port each route reads. */
export function composeServer(composition: ServerComposition): ComposedServer {
  const now = composition.now ?? (() => new Date().toISOString());
  const startedAt = now();
  const onError = composition.onError ?? (() => {});
  const events = new EventHub({
    now,
    ...(composition.replayLimit !== undefined ? { replayLimit: composition.replayLimit } : {}),
    onListenerError: (error) => onError(error, "event listener"),
  });
  const unsubscribeMissions = composition.missions.subscribe?.((change) => void events.publish(change));
  const router = new Router();

  const deps: RouteDeps = {
    router,
    missions: composition.missions,
    attention: composition.workerRuntime && composition.bots ? () => islandAttention(composition.workerRuntime!) : undefined,
    agents: composition.agents,
    environments: composition.environments,
    terminals: composition.terminals,
    identity: composition.identity,
    now,
    cursor: () => events.cursor,
    version: composition.version ?? SERVER_VERSION,
    startedAt,
  };
  registerRoutes(deps);
  router.get("/api/v1/missions/:missionId/diff/:run", "readonly", async ctx => {
    const id = ctx.params.missionId!;
    const run = ctx.params.run!;
    const runtime = composition.workerRuntime;
    const visible = () => ctx.caller && composition.missions.canRead?.(ctx.caller,id);
    if (!visible() || !runtime || !composition.snapshots || runtime.store.getRun(run)?.missionId !== id)
      throw new GrantError("not_found","回合不可用",404);
    const mission = runtime.store.getMission(id);
    const workspace = mission?.workspaceId;
    if (mission?.botId && workspace === "default:local")
      return {status:200, body:{files:[],patch:"",truncated:false}};
    if (!workspace) throw new GrantError("not_found","工作区不可用",404);
    try {
      const {before,after} = composition.snapshots.images(workspace,run);
      const body = await turnDiff(before,after,ctx.query.get("file") ?? undefined);
      if (visible()) return {status:200,body};
    } catch {
      throw new GrantError("review_unavailable","回合差异不可用",409);
    }
    throw new GrantError("forbidden","授权已失效",403);
  });
  if (composition.snapshots) registerSnapshots(router, composition.snapshots);
  if (composition.bots) {
    registerBots(router, composition.bots);
    if(composition.workerRuntime) registerActivation(router,composition.bots,composition.workerRuntime);
    const threads = composition.botThreads;
    if (threads) router.get("/api/v1/bots/:id/threads", "owner", (ctx) => ({ status: 200, body: { threads: threads(ctx.params.id!) } }));
  }
  if (composition.workspaces) registerWorkspaceRoutes(router, composition.workspaces);
  if (composition.workspaces) registerReview(router, composition.workspaces, composition.snapshots);
  const delivered = composition.workerRuntime && composition.workspaces && composition.bots
    ? registerWorkers(router, composition.workerRuntime, composition.workspaces, composition.bots,
      missionId => events.publish({ kind: "approval.updated", missionId })) : undefined;
  if (composition.workspaces) registerDelivery(router, composition.workspaces, undefined, delivered);
  if (composition.herdr) registerHerdrRoutes(router, composition.herdr);
  registerEventsRoute(router, { identity: composition.identity, events, now, missions: composition.missions });
  registerTerminalStreamRoute(router, { terminals: composition.terminals, handler: composition.terminalStreams });

  if(process.env.EAC_CORE_TAKEOVER==="1" && composition.workerRuntime && composition.bots)registerQq(router,composition.workerRuntime,composition.bots);
  if(composition.workerRuntime && composition.bots)registerGroups(router,composition.workerRuntime,composition.bots);
  const stopAutomations = composition.workerRuntime && composition.bots ? registerAutomations(router,composition.workerRuntime,composition.bots) : undefined;
  if(composition.workerRuntime && composition.bots)syncPausedRules(composition.bots,composition.workerRuntime);
  function listeningPort(): number | undefined {
    const address = layer.server.address();
    return address && typeof address !== "string" ? address.port : undefined;
  }
  const remote = composition.allowRemote && composition.bots && composition.environments instanceof EnvironmentStorePort
    ? machines(router, composition.identity, listeningPort, composition.bots.dataRoot, composition.environments, composition.version ?? SERVER_VERSION)
    : undefined;
  const layer = createHttpLayer({
    remote,
    identity: composition.identity,
    events,
    router,
    now,
    loopbackOnly: true,
    ...(composition.staticRoot !== undefined
      ? { beforeRoute: createStaticHandler({ root: composition.staticRoot, entryFile: "index.html" }) }
      : {}),
    ...(composition.cors !== undefined ? { cors: composition.cors } : {}),
    ...(composition.log !== undefined ? { log: composition.log } : {}),
    onInternalError: (error, context) => onError(error, context),
  });

  return {
    layer,
    events,
    router,
    publish: (input) => void events.publish(input),
    async shutdown() {
      unsubscribeMissions?.();
      stopAutomations?.();
      events.close();
      await layer.shutdown();
    },
  };
}
