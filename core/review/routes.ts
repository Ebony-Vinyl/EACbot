import type { Router } from "../http/router.ts";
import { ApiError } from "../http/errors.ts";
import type { Workspaces } from "../workspaces/service.ts";
import type { Snapshots } from "../snapshots/outbox.ts";
import { branches, branchDiff, turnDiff } from "./query.ts";

export function registerReview(router: Router, workspaces: Workspaces, snapshots?: Snapshots) {
  const root = "/api/v1/workspaces/:id/review";
  function directory(id: string) {
    const row = workspaces.list().find(item => item.workspaceId === id);
    if (!row || typeof row.directory !== "string") throw new ApiError("not_found", "工作区不可用", 404);
    return row.kind === "folder" ? null : row.directory;
  }
  router.get(root, "owner", async ctx => {
    const dir = directory(ctx.params.id!);
    if (!dir) return {status:200, body:{git:false}};
    try { return {status:200, body:{git:true, branches:await branches(dir)}}; }
    catch { throw new ApiError("review_unavailable", "无法读取分支", 409); }
  });
  router.get(root + "/branch", "owner", async ctx => {
    const dir = directory(ctx.params.id!);
    if (!dir) throw new ApiError("invalid_request", "此文件夹没有分支", 400);
    try {
      return {status:200, body:await branchDiff(dir, ctx.query.get("base") ?? "", ctx.query.get("file") ?? undefined)};
    } catch { throw new ApiError("review_unavailable", "基准分支或文件已变化，或没有共同祖先，请刷新", 409); }
  });
  router.get(root + "/turn/:run", "owner", async ctx => {
    const id = ctx.params.id!;
    if (!directory(id) || !snapshots) throw new ApiError("invalid_request", "此工作区没有回合差异", 400);
    try {
      const {before, after} = snapshots.images(id, ctx.params.run!);
      return {status:200, body:await turnDiff(before, after, ctx.query.get("file") ?? undefined)};
    } catch { throw new ApiError("review_unavailable", "回合快照不完整、已过期或文件不可用", 409); }
  });
}
