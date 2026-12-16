import { request, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Connection } from "./host.ts";

type Principal =
  | { kind: "loopback"; trust?: "service"; companionDevice?: string }
  | { kind: "session"; scopes: readonly string[]; via: string; session: {
    membershipAuthority?: string; teamRole?: string; moveIn?: string; owner?: string;
  } };

export const ownsCore = (path: string) => path === "/api/v1" || path.startsWith("/api/v1/");
export const refusal = { code: "core_owner_required", error: "仅限本机主人或个人自托管管理员" };

export function allowed(auth: Principal, shared: boolean, req: IncomingMessage): boolean {
  if (shared || req.headers["x-eacbot-companion-auth"] !== undefined) return false;
  if (auth.kind === "loopback") {
    return !auth.trust && auth.companionDevice === undefined && req.headers.authorization === undefined;
  }
  const s = auth.session;
  return auth.scopes.includes("admin") && auth.via !== "ticket" && !s.teamRole && !s.membershipAuthority && !s.moveIn && !s.owner;
}

interface Upgrade { socket: Socket; head: Buffer; release(): void }

export async function proxyCore(req: IncomingMessage, res: ServerResponse, url: URL,
  upgrade: Upgrade | undefined, connect: () => Promise<Connection>, tunnel?: import("node:http").Agent) {
  if (url.pathname.startsWith("/api/v1/pairing/")) {
    res.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify(refusal));
    return;
  }
  let error:string|undefined;
  const connection = await connect().catch(reason => {
    if (/^(安全只读模式|迁移或自检失败|数据库需要更高版本|接管预检)/.test(reason?.message)) error=reason.message;
    return null;
  });
  if (!connection) {
    res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ code: "core_unavailable",error }));
    return;
  }
  if (res.destroyed || upgrade?.socket.destroyed) return;
  const target = new URL(connection.baseUrl);
  const headers: Record<string,string> = { authorization: "Bearer " + connection.token };
  if (tunnel) headers["x-eac-workbench"] = "remote";
  for (const key of ["content-type", "accept", "last-event-id", "sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol"]) {
    const value = req.headers[key];
    if (typeof value === "string") headers[key] = value;
  }
  if (upgrade) Object.assign(headers, { connection: "Upgrade", upgrade: "websocket" });
  await new Promise<void>(resolve => {
    const upstream = request({ hostname: target.hostname, port: target.port, method: req.method,
      path: url.pathname + url.search, headers, agent: tunnel ?? false });
    const fail = () => {
      if (!res.headersSent && !res.destroyed) res.writeHead(502).end();
      else res.destroy();
      resolve();
    };
    upstream.on("error", fail);
    res.once("close", () => { upstream.destroy(); resolve(); });
    req.once("aborted", () => upstream.destroy());
    upstream.on("response", response => {
      res.statusCode = response.statusCode ?? 502;
      res.setHeader("cache-control", "no-store");
      const type = response.headers["content-type"];
      if (type) res.setHeader("content-type", type);
      response.on("error", fail);
      response.once("end", resolve);
      response.pipe(res);
    });
    if (upgrade) {
      const client = upgrade.socket;
      client.once("close", () => { upstream.destroy(); resolve(); });
      upstream.on("upgrade", (reply, remote, head) => {
        if (client.destroyed) { remote.destroy(); resolve(); return; }
        upgrade.release();
        res.detachSocket(client);
        const lines = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket"];
        for (const key of ["sec-websocket-accept", "sec-websocket-protocol"]) {
          if (reply.headers[key]) lines.push(key + ": " + reply.headers[key]);
        }
        remote.on("error", () => client.destroy());
        remote.once("close", () => client.destroy());
        client.once("close", () => remote.destroy());
        client.write(lines.join("\r\n") + "\r\n\r\n");
        if (head.length) client.write(head);
        if (upgrade.head.length) remote.write(upgrade.head);
        remote.pipe(client).pipe(remote);
        resolve();
      });
      upstream.end();
    } else req.pipe(upstream);
  });
}
