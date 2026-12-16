import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { devicePath } from "../../packages/contracts/device-routes.ts";

export function isCorePath(path: string) {
  return path === "/api/v1" || path.startsWith("/api/v1/");
}

export async function forwardDevice(
  req: IncomingMessage, res: ServerResponse, target: URL,
  portForDevice?: () => Promise<number | null>,
) {
  function refuse(status: number) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    res.writeHead(status, {"cache-control":"no-store"}).end();
  }
  const raw = req.url ?? "";
  const method = req.method ?? "";
  if (raw.split("?")[0] !== target.pathname || !devicePath(method,target.pathname)) return refuse(403);
  const bearer = req.headers.authorization;
  if (!bearer || !/^Bearer [A-Za-z0-9._~+/=-]{16,512}$/i.test(bearer)) return refuse(401);
  // SSE uses the device bearer directly. Never accept a different session from the URL.
  if (target.searchParams.has("ticket")) return refuse(403);
  const port = await portForDevice?.().catch(() => null);
  if (res.destroyed || req.aborted) return;
  if (!port) return refuse(503);
  const headers: Record<string,string> = {
    authorization: bearer, "x-eac-device-forward":"1", "content-type":"application/json",
  };
  const cursor = req.headers["last-event-id"];
  if (typeof cursor === "string" && /^\d{1,20}$/.test(cursor)) headers["last-event-id"] = cursor;
  const upstream = request({hostname:"127.0.0.1",port,path:target.pathname + target.search,method,headers,agent:false}, response => {
    res.writeHead(response.statusCode ?? 502, {
      "cache-control":"private, no-store",
      "content-type":response.headers["content-type"] ?? "application/json",
      "x-content-type-options":"nosniff",
    });
    response.on("error",()=>res.destroy());
    response.pipe(res);
  });
  upstream.on("error",()=>refuse(502));
  res.on("close",()=>upstream.destroy());
  req.on("error",()=>upstream.destroy());
  req.pipe(upstream);
}
