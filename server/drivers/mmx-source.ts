import { existsSync,readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const DEFAULT_URL = "https://api.minimax.io/v1";
const CN_URL = "https://api.minimaxi.com/v1";
export interface MinimaxConfig {
  tools?: boolean;
  url: string;
}

interface LocalMiniMaxConfig {
  apiKey: string;
  url: string;
  defaultModel: string;
}

const localConfigSchema = z.object({
  api_key: z.string().optional(),
  region: z.enum(["global", "cn"]).optional(),
  base_url: z.string().optional(),
  default_text_model: z.string().optional(),
});
const driverConfigSchema = z.object({ url: z.string().optional() });

function normalizedApiUrl(value: string): string {
  const root = value.trim().replace(/\/+$/, "");
  return root.endsWith("/v1") ? root : `${root}/v1`;
}

export function loadLocalMiniMaxConfig(home = homedir()): LocalMiniMaxConfig {
  try {
    const raw = localConfigSchema.parse(
      JSON.parse(readFileSync(join(home, ".mmx", "config.json"), "utf8")),
    );
    const configuredUrl = raw.base_url?.trim()
      ? raw.base_url
      : raw.region === "cn"
        ? CN_URL
        : DEFAULT_URL;
    return {
      apiKey: raw.api_key?.trim() ?? "",
      url: normalizedApiUrl(configuredUrl),
      defaultModel: raw.default_text_model?.trim() ?? "",
    };
  } catch {
    return { apiKey: "", url: DEFAULT_URL, defaultModel: "" };
  }
}

export function decodeMinimaxConfig(raw: unknown): MinimaxConfig {
  const tools = ((raw ?? {}) as Record<string, unknown>).tools;
  if (tools !== undefined && typeof tools !== "boolean")
    throw new Error("tools must be a boolean");
  const parsed = driverConfigSchema.safeParse(raw ?? {});
  const config = parsed.success ? parsed.data : {};
  return {
    ...(tools !== undefined ? { tools } : {}),
    url: normalizedApiUrl(
      config.url?.trim() || process.env.MINIMAX_BASE_URL?.trim() || DEFAULT_URL,
    ),
  };
}

import {metadataCache} from "../../packages/core-gateway/metadata-cache.ts";
const cached=metadataCache(()=>loadLocalMiniMaxConfig());
export function mmxSource(
  config: unknown,
  environment: Record<string, string> = {}, reuse=false,
) {
  const { url: base } = decodeMinimaxConfig(config);
  const local = reuse&&existsSync(join(homedir(),".mmx","config.json"))?cached(join(homedir(),".mmx","config.json")):loadLocalMiniMaxConfig();
  const url = base === DEFAULT_URL ? local.url : base;
  const origin = new URL(url).origin;
  const saved = driverConfigSchema.parse(config ?? {}).url;
  const official = [DEFAULT_URL, CN_URL].some(
    (candidate) => new URL(candidate).origin === origin,
  );
  const trusted =
    official || Boolean(saved && new URL(saved).origin === origin);
  const key =
    environment.MINIMAX_API_KEY?.trim() ||
    process.env.MINIMAX_API_KEY?.trim() ||
    local.apiKey;
  const model = [
    "MiniMax-M3",
    "MiniMax-M2.7",
    "MiniMax-M2.7-highspeed",
  ].includes(local.defaultModel)
    ? local.defaultModel
    : "MiniMax-M3";
  return { url, origin, official, trusted, key, model };
}
