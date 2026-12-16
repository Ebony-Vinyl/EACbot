import { readJsonBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import type { Router } from "../http/router.ts";
import { rejectUnknownFields, requireObject, requireOneOf, requireString } from "../http/validate.ts";
import type { Workspaces } from "../workspaces/service.ts";
import { Delivery, Refusal } from "./service.ts";

export function registerDelivery(router: Router, workspaces: Workspaces, delivery = new Delivery(), delivered?: (workspace:string,url:string)=>void) {
  const path = "/api/v1/workspaces/:id/delivery/";
  router.get(path + "details", "owner", async ctx => {
    const row = workspaces.list().find(item => item.workspaceId === ctx.params.id);
    if (!row || row.kind === "folder" || typeof row.directory !== "string") throw new ApiError("not_found","找不到 Git 工作区",404);
    try {
      return { status: 200, body: await delivery.details(row.directory, ctx.query.get("remote") === "1") };
    } catch {
      throw new ApiError("details_unavailable","读取失败，请检查工作区、GitHub origin 和 gh 登录状态",409);
    }
  });
  for (const step of ["preview", "confirm"]) {
    router.post(path + step, "owner", async ctx => {
      const row = workspaces.list().find(item => item.workspaceId === ctx.params.id);
      if (!row || row.kind === "folder" || typeof row.directory !== "string" || !ctx.caller) throw new ApiError("not_found","找不到 Git 工作区",404);
      const session = ctx.caller.sessionId;
      const body = requireObject(await readJsonBody(ctx.req));
      rejectUnknownFields(body, step === "preview" ? ["action","title","body"] : ["confirmation"]);
      try {
        const result = step === "confirm" ?
          await delivery.confirm(row.directory,session,requireString(body,"confirmation")) :
          await delivery.preview(row.directory,session,{
            action:requireOneOf(body,"action",["commit","push","pr"] as const),
            title:requireString(body,"title",{minLength:0,maxLength:256}),
            body:requireString(body,"body",{minLength:0,maxLength:16000}),
          });
        if (step === "confirm" && "result" in result && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(result.result))
          delivered?.(ctx.params.id!,result.result);
        return {status:200,body:result};
      } catch(e) {
        if (e instanceof ApiError) throw e;
        throw new ApiError("delivery_failed",e instanceof Refusal ? e.message :
          step === "preview" ? "无法生成预览，请检查 Git、分支和远端登录状态" : "操作未确认成功，请核对仓库状态后重新预览",409);
      }
    });
  }
}
