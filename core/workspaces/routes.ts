import { readJsonBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import type { Router } from "../http/router.ts";
import { optionalString, requireObject, requireString } from "../http/validate.ts";
import type { Workspaces } from "./service.ts";

async function run<T>(action: () => Promise<T> | T) {
  try {
    return await action();
  } catch (error) {
    const message = error instanceof Error && !("cmd" in error) && !("code" in error) ? error.message : "工作区操作失败";
    throw new ApiError("workspace_error", message, 409);
  }
}

export function registerWorkspaceRoutes(router: Router, service: Workspaces) {
  const path = "/api/v1/workspaces";
  router.get(path, "owner", () => ({ status: 200, body: { workspaces: service.list(), failures: service.failures() } }));
  router.post(path, "owner", async ctx => {
    const body = requireObject(await readJsonBody(ctx.req));
    const root = requireString(body, "path");
    const environment = requireString(body, "environmentId");
    return { status: 201, body: await run(() => service.register(root, environment, body.folder === true)) };
  });
  router.post(path + "/create", "owner", async ctx => {
    const body = requireObject(await readJsonBody(ctx.req));
    return { status: 202, body: service.start(requireString(body, "projectId"), requireString(body, "branch"), optionalString(body, "base")) };
  });
  router.get(path + "/:id/status", "owner", async ctx => ({ status: 200, body: await run(() => service.status(ctx.params.id!)) }));
  router.post(path + "/:id/approve", "owner", async ctx => {
    const body = requireObject(await readJsonBody(ctx.req));
    const digest = requireString(body, "digest");
    return { status: 200, body: await run(() => service.approve(ctx.params.id!, digest, body.skip === true)) };
  });
  router.get(path + "/:id/removal", "owner", async ctx => ({ status: 200, body: await run(() => service.preview(ctx.params.id!)) }));
  router.post(path + "/:id/remove", "owner", async ctx => {
    const confirmation = optionalString(requireObject(await readJsonBody(ctx.req)), "confirmation");
    await run(() => service.remove(ctx.params.id!, confirmation));
    return { status: 200, body: { removed: true } };
  });
}
