import { randomUUID } from "node:crypto";
import { itemStates, linkKinds } from "../../packages/contracts/bot-items.ts";
import { readJsonBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import type { Router } from "../http/router.ts";
import {
  requireObject,
  requireOneOf,
  requireString,
  rejectUnknownFields,
} from "../http/validate.ts";
import type { BotHomes } from "./home.ts";

export function registerItems(router: Router, bots: BotHomes) {
  const db = bots.db;
  db.exec(`CREATE TABLE IF NOT EXISTS bot_items(
    id TEXT PRIMARY KEY,bot_id TEXT NOT NULL REFERENCES bot_profiles(id),
    title TEXT NOT NULL,state TEXT NOT NULL,links TEXT NOT NULL,revision INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS items_by_bot ON bot_items(bot_id)`);
  const path = "/api/v1/bots/:id/items";
  function list(id: string) {
    return db
      .prepare(
        "SELECT id,title,state,links,revision FROM bot_items WHERE bot_id=? ORDER BY rowid DESC",
      )
      .all(id)
      .map((row) => ({ ...row, state:row.state==="waiting"?"active":row.state, links: JSON.parse(String(row.links)) }));
  }
  router.get(path, "owner", (ctx) => ({
    status: 200,
    body: { items: list(bots.get(ctx.params.id!).id) },
  }));
  router.post(path, "owner", async (ctx) => {
    const input = requireObject(await readJsonBody(ctx.req));
    const bot = bots.get(ctx.params.id!).id;
    rejectUnknownFields(input, ["id", "revision", "title", "state", "links"]);
    const title = requireString(input, "title", { maxLength: 200 }).trim();
    const state = requireOneOf(input, "state", itemStates);
    if(state==="waiting") throw new ApiError("invalid_request","等你由待处理请求决定",400);
    if (!title || !Array.isArray(input.links) || input.links.length > 32)
      throw new ApiError("invalid_request", "请填写标题，最多关联 32 项", 400);
    const links = JSON.stringify(
      input.links.map((value) => {
        const link = requireObject(value);
        rejectUnknownFields(link, ["kind", "value"]);
        return {
          kind: requireOneOf(link, "kind", linkKinds),
          value: requireString(link, "value", { maxLength: 2048 }),
        };
      }),
    );
    if (input.id === undefined && input.revision === undefined) {
      db.prepare("INSERT INTO bot_items VALUES(?,?,?,?,?,1)").run(
        randomUUID(),
        bot,
        title,
        state,
        links,
      );
    } else if (
      !Number.isSafeInteger(input.revision) ||
      !db
        .prepare(
          "UPDATE bot_items SET title=?,state=?,links=?,revision=revision+1 WHERE bot_id=? AND id=? AND revision=?",
        )
        .run(
          title,
          state,
          links,
          bot,
          requireString(input, "id"),
          Number(input.revision),
        ).changes
    ) {
      throw new ApiError("conflict", "事项已变化，请刷新后重试", 409);
    }
    return { status: 200, body: { items: list(bot) } };
  });
}
