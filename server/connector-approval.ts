import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR, type AppConfig } from "./config.ts";
import { apiBase } from "./composio-project.ts";
import { projectApiKey } from "./composio-session.ts";
import { featureOwner } from "./host/builtin-features.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";

type Bot = {
  id: string;
  name: string;
  composio?: boolean;
  connectorScopes?: { apps: Record<string, string> };
  connectorTools?: Record<string, { tools: "*" | readonly string[] }>;
};
const secret = randomBytes(32);
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const path = () => join(DATA_DIR, "personal-connector-approvals.json");
type Audit = {
  bot: string;
  digest: string;
  at: string;
  actor: string;
  action: string;
};
function records(): Audit[] {
  try {
    const rows = JSON.parse(readFileSync(path(), "utf8"));
    if (!Array.isArray(rows)) throw Error("授权记录不可用");
    return rows;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}
function describe(cfg: AppConfig, bot: Bot, rows: Audit[]) {
  const key = projectApiKey(cfg);
  const scopes = bot.connectorScopes?.apps ?? {};
  const tools = bot.connectorTools ?? {};
  const eligible = Boolean(
    key &&
    bot.composio !== false &&
    Object.keys(scopes).some(
      (k) => Object.hasOwn(tools, k) && tools[k]?.tools.length,
    ),
  );
  const project = hash([apiBase(), key, cfg.composio?.userId]);
  const digest = hash([bot.id, project, scopes, tools]);
  const previous = rows.findLast((r) => r.bot === bot.id);
  const approved =
    eligible && previous?.digest === digest && previous.action === "approve";
  const proof = createHmac("sha256", secret)
    .update(JSON.stringify([digest, previous, eligible]))
    .digest("hex");
  return {
    digest,
    view: {
      project: project.slice(0, 12),
      id: bot.id,
      name: bot.name,
      approved,
      eligible,
      scopes,
      tools,
      proof,
    },
  };
}
import {metadataCache} from "../packages/core-gateway/metadata-cache.ts";
const cached=metadataCache(records);
export function approvedProject(cfg: AppConfig, bot: Bot) {
  try {
    return describe(cfg, bot, cached(path())).view.approved;
  } catch {
    return false;
  }
}
export function approvalRoutes(
  cfg: AppConfig,
  bots: () => Bot[],
): RouteHandler {
  return async ({ auth, method, path: route, json, res, readBody, req }) => {
    if (route !== "/api/connectors/project-approval") return PASS;
    if (!featureOwner(auth)) return json(res, 403, { error: "仅限本机主人" });
    res.setHeader("cache-control", "no-store");
    if (method === "GET") {
      const rows = records();
      return json(res, 200, {
        bound: Boolean(projectApiKey(cfg)),
        bots: bots().map((b) => describe(cfg, b, rows).view),
      });
    }
    if (method !== "POST") return json(res, 405, { error: "不支持此操作" });
    const body = (await readBody(req, 4096)) as {
      id?: string;
      proof?: string;
      action?: string;
    };
    const bot = bots().find((b) => b.id === body?.id);
    if (!bot) return json(res, 404, { error: "找不到 Bot" });
    const rows = records();
    const { view, digest } = describe(cfg, bot, rows);
    if (
      body.proof !== view.proof ||
      !view.eligible ||
      body.action !== (view.approved ? "revoke" : "approve")
    )
      return json(res, 409, { error: "请重新核对项目和清单" });
    rows.push({
      bot: bot.id,
      digest,
      at: new Date().toISOString(),
      actor: "local-owner",
      action: body.action,
    });
    writeFileAtomic(path(), JSON.stringify(rows), { mode: 0o600 });
    return json(res, 200, { ok: true });
  };
}
