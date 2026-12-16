import type { IdentityService, DeviceGrant } from "../identity/service.ts";
import type { MissionPort } from "./ports.ts";
import type { Caller, Route } from "./context.ts";
import type { Router } from "./router.ts";
import { ApiError } from "./errors.ts";
import {
  requireObject,
  requireString,
  requireOneOf,
  rejectUnknownFields,
} from "./validate.ts";
import { readJsonBody } from "./body.ts";
import type { MissionTreeNode } from "../../packages/contracts/mission.ts";

const deviceRoutes = new Set([
  "DELETE api/v1/sessions/:sessionId",
  "GET api/v1/events",
  "POST api/v1/events/ticket",
  "GET api/v1/missions",
  "GET api/v1/missions/pending-approvals",
  "GET api/v1/missions/:missionId",
  "GET api/v1/missions/:missionId/tree",
  "GET api/v1/missions/:missionId/history",
  "GET api/v1/missions/:missionId/diff/:run",
  "POST api/v1/missions/:missionId/approvals/:approvalId/resolve",
]);
export function restrictDevice(route: Route, caller?: Caller) {
  if (
    caller &&
    caller.scope !== "owner" &&
    !deviceRoutes.has(route.method + " " + route.pattern.join("/"))
  )
    throw new ApiError("forbidden", "此操作仅限主人", 403);
}
export function readable(
  port: MissionPort,
  caller: Caller | undefined,
  id: string,
) {
  return (
    !!caller &&
    (caller.scope === "owner" || port.canRead?.(caller, id) === true)
  );
}
export function visibleTree(
  node: MissionTreeNode,
  port: MissionPort,
  caller?: Caller,
): MissionTreeNode {
  return {
    ...node,
    children: node.children
      .filter((n) => readable(port, caller, n.mission.id))
      .map((n) => visibleTree(n, port, caller)),
  };
}
export function registerGrants(router: Router, identity: IdentityService) {
  async function parse(
    req: Parameters<typeof readJsonBody>[0],
  ): Promise<DeviceGrant> {
    const body = requireObject(await readJsonBody(req));
    rejectUnknownFields(body, ["range", "id", "approve"]);
    const range = requireOneOf(body, "range", [
      "none",
      "all",
      "project",
      "bot",
    ] as const);
    if (typeof body.approve !== "boolean" || (range === "none" && body.approve))
      throw new ApiError("invalid_request", "请先选择读取范围", 400);
    const id =
      range === "bot" || range === "project"
        ? requireString(body, "id", { maxLength: 200 })
        : undefined;
    return { range, id, approve: body.approve };
  }
  router.post("/api/v1/devices/code", "owner", async (ctx) => {
    const grant = await parse(ctx.req);
    const pairing = identity.issuePairingCode("device", grant);
    return {
      status: 201,
      body: { code: pairing.code, pairing: identity.pairingSummary() },
      headers: { "cache-control": "no-store" },
    };
  });
  router.post("/api/v1/devices/:id/grant", "owner", async (ctx) => {
    const grant = await parse(ctx.req);
    identity.updateGrant(ctx.params.id!, grant);
    return { status: 200, body: { grant } };
  });
}
