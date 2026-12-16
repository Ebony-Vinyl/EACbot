import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  builtin,
  hostFeatures,
  type HostFeature,
  type FeatureState,
} from "../../packages/plugin-sdk/builtin.ts";
import { writeFileAtomic } from "../atomic.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import type { RequestAuth } from "../request-auth.ts";

export const featureOwner = (auth: RequestAuth) =>
  auth.kind === "loopback" && !auth.trust && !auth.companionDevice;
const schema = z
  .object({ health: z.boolean(), home: z.boolean(), music: z.boolean() })
  .strict();
function initial(dir: string): FeatureState {
  const read = (file: string) =>
    existsSync(join(dir, file))
      ? JSON.parse(readFileSync(join(dir, file), "utf8"))
      : undefined;
  const bots: Record<string, unknown>[] = read("bots.json") ?? [];
  const config = read("config.json") ?? {};
  function present(id: HostFeature, key: string) {
    const section = config[id];
    if (typeof section?.enabled === "boolean") return section.enabled;
    const legacy = bots.map((b) => b[key]).filter((v) => v !== undefined);
    const fallback =
      id === "health" ? section?.shareWithModels : section?.botAccess;
    const data =
      (id === "home" &&
        (existsSync(join(dir, "home-audit.jsonl")) ||
          existsSync(join(dir, "matter")))) ||
      existsSync(join(dir, id + ".db")) ||
      existsSync(join(dir, id)) ||
      Object.keys(section ?? {}).some(
        (k) => !["shareWithModels", "botAccess", "enabled"].includes(k),
      );
    return (
      data ||
      legacy.some(
        (v) => v === true || ["read", "control", "full"].includes(String(v)),
      ) ||
      fallback === true ||
      ["read", "control", "full"].includes(String(fallback))
    );
  }
  return {
    health: present("health", "healthTools"),
    home: present("home", "homeAccess"),
    music: present("music", "musicAccess"),
  };
}
type Turn = { botId: string; threadId: string; generation: string };
// Only direct sends carrying this process's owner proof can expose personal records or devices.
const proven = new WeakSet<object>();
export function ownerTrigger<T extends object>(auth: RequestAuth, trigger: T) {
  if (featureOwner(auth)) proven.add(trigger);
  return trigger;
}
export function provenTrigger(trigger: object | undefined) {
  return !!trigger && proven.has(trigger);
}

export function builtinFeatures(
  dir: string,
  privateTurn: (turn: Turn) => boolean,
) {
  const file = join(dir, "builtin-features.json");
  const save = (state: FeatureState) =>
    writeFileAtomic(file, JSON.stringify(state), { mode: 0o600 });
  let state: FeatureState = { health: false, home: false, music: false };
  let valid = false;
  try {
    if (existsSync(file))
      state = schema.parse(JSON.parse(readFileSync(file, "utf8")));
    else {
      state = initial(dir);
      save(state);
    }
    valid = true;
  } catch {
    console.warn("内置插件配置不可用，未覆盖原文件");
  }
  const stops = new Map<HostFeature, () => Promise<void>>();
  const allowed = (id: HostFeature, turn: Turn) =>
    state[id] && (id === "music" || privateTurn(turn));
  function plugin<
    T extends { routes: RouteHandler; dispose(): void | Promise<void> },
  >(id: HostFeature, create: () => T): T {
    const lifecycle = builtin(create);
    stops.set(id, lifecycle.stop);
    const routes: RouteHandler = async (ctx) => {
      if (ctx.path !== "/api/" + id && !ctx.path.startsWith("/api/" + id + "/"))
        return PASS;
      if (ctx.path === "/api/health") return PASS;
      if (!state[id] || !featureOwner(ctx.auth))
        return ctx.json(ctx.res, 403, { error: "此功能未启用或仅限主人" });
      return lifecycle.get().routes(ctx);
    };
    return new Proxy({} as T, {
      get(_, key) {
        if (key === "routes") return routes;
        if (key === "dispose") return lifecycle.stop;
        return (...args: unknown[]) => {
          const turn = (
            key === "handle" || key === "mount" ? args[1] : args[0]
          ) as Turn | undefined;
          if (!state[id] || (turn && !allowed(id, turn))) {
            if (key === "handle") throw Error("此回合无法使用该插件");
            if (key === "parts") return [];
            if (key === "status") return {};
            if (key === "integration") return null;
            return "";
          }
          const host = lifecycle.get();
          const method: unknown = Reflect.get(host, key);
          if (typeof method !== "function") throw Error("插件能力不可用");
          return Reflect.apply(method, host, args);
        };
      },
    });
  }
  const route: RouteHandler = async (ctx) => {
    if (ctx.path !== "/api/builtin-features") return PASS;
    if (!featureOwner(ctx.auth))
      return ctx.json(ctx.res, 403, { error: "仅限主人" });
    if (!valid) return ctx.json(ctx.res, 503, { code: "builtin_config_unavailable", error: "内置插件配置不可用" });
    if (ctx.method === "POST") {
      const result = z
        .object({ id: z.enum(hostFeatures), enabled: z.boolean() })
        .strict()
        .safeParse(await ctx.readBody(ctx.req, 1024));
      if (!result.success)
        return ctx.json(ctx.res, 400, { error: "插件设置无效" });
      const { id, enabled } = result.data;
      const next = { ...state, [id]: enabled };
      save(next);
      state = next;
      if (!enabled) await stops.get(id)?.();
    } else if (ctx.method !== "GET") return PASS;
    return ctx.json(ctx.res, 200, state);
  };
  return { plugin, route, allowed };
}
