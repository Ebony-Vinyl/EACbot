import { HerdrSessionError, type HerdrSessions } from "./sessions.ts";
import type { Router } from "../http/router.ts";
import { readJsonBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import { optionalString, rejectUnknownFields, requireInteger, requireObject, requireOneOf, requireString } from "../http/validate.ts";
import { TOOL_NAMES } from "../environments/types.ts";

export function registerHerdrRoutes(router: Router, sessions: HerdrSessions): void {
  router.get("/api/v1/herdr/sessions", "readonly", () => {
    const listed = sessions.list();
    return { status: 200, body: { sessions: listed, totalCount: sessions.totalCount, truncated: sessions.totalCount > listed.length } };
  });
  router.post("/api/v1/herdr/sessions", "device", async context => {
    const body = requireObject(await readJsonBody(context.req));
    rejectUnknownFields(body, ["project", "tool", "title"]);
    const session = await operation(() => sessions.create({
      project: requireString(body, "project", { maxLength: 4096 }),
      tool: requireOneOf(body, "tool", TOOL_NAMES),
      title: optionalString(body, "title", { maxLength: 200 }) ?? "",
    }));
    return { status: 201, body: { session } };
  });
  router.get("/api/v1/herdr/sessions/:id/conversation", "readonly", async context => ({ status: 200, body: await operation(() => sessions.conversation(context.params.id!)) }));
  router.get("/api/v1/herdr/sessions/:id/messages/:messageId/images/:offset", "readonly", async context => ({ status: 200, body: await operation(() => sessions.image(context.params.id!, context.params.messageId!, Number(context.params.offset))), headers: { "Cache-Control": "no-store" } }));
  router.post("/api/v1/herdr/sessions/:id/messages", "device", async context => {
    const body = requireObject(await readJsonBody(context.req));
    rejectUnknownFields(body, ["text", "commandId"]);
    const text = requireString(body, "text", { maxLength: 32000 });
    if (!text.trim()) throw new ApiError("invalid_params", "消息不能为空", 400);
    const commandId = requireString(body, "commandId", { maxLength: 160 });
    const receipt = await operation(() => sessions.send(context.params.id!, text, { commandId }));
    return { status: 200, body: { accepted: true, receipt } };
  });
  router.post("/api/v1/herdr/sessions/:id/interrupt", "device", async context => {
    const body = requireObject(await readJsonBody(context.req));
    rejectUnknownFields(body, ["commandId", "expectedExecutionId"]);
    const commandId = requireString(body, "commandId", { maxLength: 160 });
    const expectedExecutionId = requireInteger(body, "expectedExecutionId");
    const receipt = await operation(() => sessions.interrupt(context.params.id!, { commandId, expectedExecutionId }));
    return { status: 200, body: { accepted: true, receipt } };
  });
  router.post("/api/v1/herdr/sessions/:id/end", "device", async context => {
    const body = requireObject(await readJsonBody(context.req));
    rejectUnknownFields(body, ["commandId", "confirm"]);
    const commandId = requireString(body, "commandId", { maxLength: 160 });
    if (body.confirm !== true) throw new ApiError("invalid_request", "结束会话需要 confirm: true", 400);
    const receipt = await operation(() => sessions.end(context.params.id!, { commandId, confirm: true }));
    return { status: 200, body: { accepted: true, receipt } };
  });

}
async function operation<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof HerdrSessionError) throw new ApiError(error.code, error.message, error.status);
    throw new ApiError("herdr_unavailable", "Herdr 服务不可用", 502);
  }
}
