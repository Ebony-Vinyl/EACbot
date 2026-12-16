import type { InstanceConfig } from "../contracts.ts";

import { mmxSource } from "./mmx-source.ts";
import { policyFor } from "./legacy-caps.ts";

const defaults = new Map([
  ["minimax", ["https://api.minimax.io/v1", "MiniMax-M3", "MINIMAX_API_KEY"]],
  [
    "mistral",
    ["https://api.mistral.ai/v1", "mistral-large-latest", "MISTRAL_API_KEY"],
  ],
  [
    "groq",
    ["https://api.groq.com/openai/v1", "openai/gpt-oss-120b", "GROQ_API_KEY"],
  ],
  [
    "cerebras",
    ["https://api.cerebras.ai/v1", "gpt-oss-120b", "CEREBRAS_API_KEY"],
  ],
  [
    "greenference",
    [
      "https://llm.eu.greenference.com/v1",
      "greenference/glm-5.3-flash",
      "GREENFERENCE_API_KEY",
    ],
  ],
  ["meta", ["https://api.meta.ai/v1", "muse-wonder-1.0", "META_API_KEY"]],
  ["grok", ["https://api.x.ai/v1", "grok-4.7", "XAI_API_KEY"]],
]);

export function compatibleInstance(
  entry: InstanceConfig,
  id: string,
  root?: string,
): InstanceConfig {
  const source = defaults.get(entry.driver);
  if (!source) return entry;
  const [endpoint, fallback, variable] = source;
  const raw = (entry.config ?? {}) as Record<string, unknown>;
  if (typeof raw !== "object" || Array.isArray(raw))
    throw Error("实例配置需要确认");
  const policy = policyFor(id, entry, root)!;
  const mmx =
    entry.driver === "minimax" ? mmxSource(raw, entry.environment) : undefined;
  if (raw.url !== undefined && typeof raw.url !== "string")
    throw Error("实例地址无效");
  const url = mmx
    ? mmx.url
    : raw.url === undefined
      ? endpoint
      : String(raw.url).trim();
  const target = new URL(url);
  if (
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    !(
      target.protocol === "https:" ||
      (target.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname))
    )
  ) {
    throw Error("实例需要 HTTPS 或本机回环地址");
  }
  if (mmx && policy.data.origin !== mmx.origin) {
    if (!mmx.trusted) throw Error("地址来自外部配置，请确认后启用");
    policy.data.origin = mmx.origin;
    policy.update("锁定 " + mmx.origin, "system");
  }
  const apiKeyEnv =
    entry.driver === "grok" && typeof raw.apiKeyEnv === "string"
      ? raw.apiKeyEnv
      : variable;
  if (!apiKeyEnv.trim()) throw Error("需要确认实例凭据来源");
  const model = raw.model ?? mmx?.model ?? fallback;
  if (typeof model !== "string" || !model.trim())
    throw Error("需要确认实例模型");
  const environment = { ...entry.environment };
  // An explicit empty value prevents process-wide keys from reaching a custom endpoint.
  if (
    url !== endpoint &&
    ["meta", "groq", "greenference"].includes(entry.driver)
  ) {
    environment[apiKeyEnv] ??= "";
  }
  if (mmx) environment.MINIMAX_API_KEY = mmx.key;
  return {
    ...entry,
    driver: "openai-compat",
    environment,
    config: {
      url,
      apiKeyEnv,
      model,
      provider: "",
      tools: policy.allowed("tools") ? raw.tools : false,
    },
  };
}

export function directGuard(
  id: string,
  original: InstanceConfig,
  resolved: InstanceConfig,
  root?: string,
) {
  const policy = policyFor(id, original, root)!;
  const url = (resolved.config as { url: string }).url;
  const check = (reuse=false) => {
    if (original.driver !== "minimax") return;
    const next = mmxSource(original.config, original.environment,reuse);
    if (next.url !== url || next.key !== resolved.environment?.MINIMAX_API_KEY)
      throw Error("实例配置已变化，请在设置中重新核对");
  };
  return {
    legacySource: original.driver,
    check,
    computer: policy.allowed("computerUse"),
    images: policy.allowed("images"),
    extraImages: policy.data.grants.includes("images"),
  };
}
