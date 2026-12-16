import { z } from "zod";
import { featureOwner } from "../host/builtin-features.ts";
import { instanceConfigs, type AppConfig } from "../config.ts";
import { policyFor, capability } from "../drivers/legacy-caps.ts";
import { mmxSource } from "../drivers/mmx-source.ts";
import type { RouteHandler } from "./table.ts";

const decision = z
  .object({
    id: z.string(),
    source: z.string(),
    origin: z.string(),
    action: z.union([capability, z.literal("confirm"), z.literal("reload")]),
  })
  .strict();
export function legacyAccess(
  cfg: AppConfig,
  paused: (id: string) => boolean,
  refresh: (id: string) => Promise<void>,
  busy: () => boolean,
): RouteHandler {
  return async ({ auth, method, json, res, readBody, req }) => {
    if (!featureOwner(auth)) return json(res, 403, { error: "仅限本机主人" });
    res.setHeader("cache-control", "no-store");
    const input =
      method === "POST" ? decision.parse(await readBody(req, 4096)) : undefined;
    const items = [];
    for (const [id, entry] of Object.entries(instanceConfigs(cfg))) {
      if (input && input.id !== id) continue;
      const policy = policyFor(id, entry);
      if (!policy) continue;
      const source = entry.driver;
      const mmx =
        source === "minimax"
          ? mmxSource(entry.config, entry.environment)
          : null;
      const origin = mmx?.origin ?? "";
      const pending = Boolean(
        mmx && !mmx.trusted && origin !== policy.data.origin,
      );
      if (input) {
        if (input.source !== source || input.origin !== origin || busy())
          return json(res, 409, { error: "实例状态变化，请刷新" });
        if (input.action === "confirm") {
          if (!pending || !mmx || new URL(mmx.url).protocol !== "https:")
            return json(res, 400, { error: "无法确认此地址" });
          policy.data.origin = origin;
        } else if (input.action !== "reload" && !policy.allowed(input.action)) {
          policy.data.grants.push(input.action);
        }
        policy.update(input.action + " " + origin, "local-owner");
        await refresh(id);
        return json(res, 200, { ok: true });
      }
      items.push({
        id,
        source,
        origin,
        pending,
        paused: paused(id),
        legacyCaps: policy.data.legacyCaps,
        grants: policy.data.grants,
        regionChanged:
          policy.data.audit.filter((a) => a.actor === "system").length > 1,
      });
    }
    return input
      ? json(res, 404, { error: "找不到实例" })
      : json(res, 200, { items });
  };
}
