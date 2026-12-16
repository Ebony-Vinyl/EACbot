import {decision} from "../../packages/contracts/legacy-access.ts";
import { featureOwner } from "../host/builtin-features.ts";
import { instanceConfigs, type AppConfig } from "../config.ts";
import { policyFor } from "../drivers/legacy-caps.ts";
import { mmxSource } from "../drivers/mmx-source.ts";
import type { RouteHandler } from "./table.ts";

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
        if(input.revoke){
          if(input.action==="confirm"||input.action==="reload"||!policy.data.grants.includes(input.action))return json(res,409,{error:"授权已变化"});
          policy.data.grants=policy.data.grants.filter(k=>k!==input.action);
        } else if (input.action === "confirm") {
          if (!pending || !mmx || new URL(mmx.url).protocol !== "https:")
            return json(res, 400, { error: "无法确认此地址" });
          policy.data.origin = origin;
        } else if (input.action !== "reload" && !policy.allowed(input.action)) {
          policy.data.grants.push(input.action);
        }
        policy.update((input.revoke?"revoke ":"")+input.action + " " + origin, "local-owner");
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
