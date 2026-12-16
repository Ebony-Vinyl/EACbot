import type { Router } from "../http/router.ts";
import { readJsonBody } from "../http/body.ts";
import { requireObject, requireString } from "../http/validate.ts";
import { ApiError } from "../http/errors.ts";
import type { Snapshots } from "./outbox.ts";

export function registerSnapshots(router: Router, service: Snapshots) {
  const path = "/api/v1/snapshots/:run";
  router.get(path, "owner", ctx => ({ status: 200, body: service.view(ctx.params.run!) }));
  router.post(path, "owner", async ctx => {
    const body = requireObject(await readJsonBody(ctx.req));
    const paths = body.paths;
    const confirmation = requireString(body, "confirmation");
    if (!Array.isArray(paths) || !paths.every(p => typeof p === "string")) throw new ApiError("invalid_request", "请选择文件", 400);
    try {
      return { status: 200, body: service.apply(ctx.params.run!, paths, confirmation, body.undo === true, body.recovery === true) };
    } catch (e) {
      throw new ApiError("snapshot_conflict", e instanceof Error && !("code" in e) ? e.message : "快照不可用", 409);
    }
  });
}
