import { registerLegacy } from "./legacy-import.ts";
import { registerItems } from "./items.ts";
import { AGENT_KINDS } from "../../packages/contracts/agents.ts";
import { readJsonBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import type { Router } from "../http/router.ts";
import { requireObject, requireOneOf, requireString, rejectUnknownFields } from "../http/validate.ts";
import type { BotHomes } from "./home.ts";

export function registerBots(router: Router, bots: BotHomes) {
  registerItems(router,bots);
  registerLegacy(router,bots);
  const root = "/api/v1/bots";
  router.get(root, "owner", () => ({ status: 200, body: { bots: bots.list().map(bot => ({...bot,noTools:bots.activation(bot.id)?.mode==="none"})) } }));
  for (const suffix of ["", "/:id"]) {
    router.post(root + suffix, "owner", async (ctx) => {
      const input = requireObject(await readJsonBody(ctx.req));
      rejectUnknownFields(input, ["name", "agent", "instanceId", "skills", ...(suffix ? ["revision"] : ["preset"])]);
      if(input.preset!==undefined&&(input.preset!=="hermes"||!["claudeCode","codex"].includes(String(input.agent))))throw new ApiError("invalid_request","请选择 Claude 或 Codex 实例",400);
      const skills = input.skills;
      const name = requireString(input, "name", { maxLength: 128 }).trim();
      if (
        !name ||
        !Array.isArray(skills) ||
        skills.length > 128 ||
        !skills.every((s) => typeof s === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(s))
      )
        throw new ApiError("invalid_request", "名称或技能标识无效", 400);
      if (suffix && !Number.isSafeInteger(input.revision)) throw new ApiError("invalid_request", "缺少版本", 400);
      const bot = bots.save(
        {
          name,
          skills: [...new Set<string>(skills)],
          agent: requireOneOf(input, "agent", AGENT_KINDS),
          instanceId: requireString(input, "instanceId"),
        },
        suffix ? { id: ctx.params.id!, revision: Number(input.revision) } : undefined,
      );
      return { status: 200, body: { bot } };
    });
  }
  router.get(root + "/:id/soul", "owner", (ctx) => ({ status: 200, body: bots.soul(ctx.params.id!) }));
  for (const action of ["apply-file", "discard-file", "save"]) {
    router.post(root + "/:id/soul/" + action, "owner", async (ctx) => {
      const input = requireObject(await readJsonBody(ctx.req));
      rejectUnknownFields(input, ["expectedRevision", "fileText", ...(action === "save" ? ["soul"] : [])]);
      if (!Number.isSafeInteger(input.expectedRevision)) throw new ApiError("invalid_request", "缺少版本", 400);
      const opts = { minLength: 0, maxLength: 24000 };
      return {
        status: 200,
        body: bots.decide(
          ctx.params.id!,
          Number(input.expectedRevision),
          requireString(input, "fileText", opts),
          action,
          action === "save" ? requireString(input, "soul", opts) : undefined,
        ),
      };
    });
  }
  router.get(root + "/:id/document", "owner", (ctx) => ({
    status: 200,
    body: bots.document(ctx.params.id!, ctx.query.get("path") ?? ""),
  }));
  router.post(root + "/:id/document", "owner", async (ctx) => {
    const input = requireObject(await readJsonBody(ctx.req));
    rejectUnknownFields(input, ["path", "hash", "text"]);
    return {
      status: 200,
      body: bots.document(ctx.params.id!, requireString(input, "path"), {
        hash: input.hash === null ? null : requireString(input, "hash"),
        text: requireString(input, "text", { minLength: 0, maxLength: 262144 }),
      }),
    };
  });
}
