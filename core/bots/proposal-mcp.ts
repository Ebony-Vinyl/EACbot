import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readJsonBody } from "../http/body.ts";
import {
  requireObject,
  rejectUnknownFields,
  requireString,
} from "../http/validate.ts";

type Project = { id: string; name: string };
export type Proposal = { task: string; project: string; needsPR: boolean };
export async function proposalServer(
  projects: Project[],
  submit: (input: Proposal) => void,
) {
  const token = randomBytes(32).toString("hex");
  let active = true;
  let revoked = false;
  let host = "";
  const server = createServer(async (req, res) => {
    if (
      revoked || !active ||
      req.headers.host !== host ||
      req.headers.origin ||
      req.url !== "/mcp" ||
      req.headers.authorization !== "Bearer " + token
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let id: unknown = null;
    function send(value: object) {
      res
        .writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        })
        .end(JSON.stringify({ jsonrpc: "2.0", id, ...value }));
    }
    try {
      const body = requireObject(await readJsonBody(req));
      if (revoked || !active || body.jsonrpc !== "2.0") throw Error();
      if (body.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      if (typeof body.id !== "string" && typeof body.id !== "number")
        throw Error();
      id = body.id;
      switch (body.method) {
        case "initialize": {
          const version = requireObject(body.params).protocolVersion;
          return send({
            result: {
              protocolVersion:
                version === "2025-03-26" || version === "2025-11-25"
                  ? version
                  : "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "eac-proposals", version: "1.0.0" },
            },
          });
        }
        case "ping":
          return send({ result: {} });
        case "tools/list":
          return send({
            result: {
              tools: [
                {
                  name: "propose_worker",
                  description:
                    "向当前会话的主人提议独立工作树任务，只有主人确认后才派发。项目列表：" +
                    JSON.stringify(projects),
                  inputSchema: {
                    type: "object",
                    additionalProperties: false,
                    required: ["project", "task"],
                    properties: {
                      project: {
                        type: "string",
                        enum: projects.map((p) => p.id),
                      },
                      task: { type: "string", maxLength: 12000 },
                      needsPR: { type: "boolean" },
                    },
                  },
                },
              ],
            },
          });
        case "tools/call": {
          const params = requireObject(body.params);
          if (params.name !== "propose_worker") throw Error();
          const args = requireObject(params.arguments);
          rejectUnknownFields(args, ["project", "task", "needsPR"]);
          const task = requireString(args, "task", { maxLength: 12000 }).trim();
          const project = requireString(args, "project");
          if (
            !task ||
            task.includes(token) ||
            !projects.some((p) => p.id === project) ||
            (args.needsPR !== undefined && typeof args.needsPR !== "boolean")
          )
            throw Error();
          submit({ task, project, needsPR: args.needsPR === true });
          return send({
            result: {
              content: [
                {
                  type: "text",
                  text: "已记录提议。本回合成功结束后等待主人确认，尚未派发。",
                },
              ],
            },
          });
        }
        default:
          return send({ error: { code: -32601, message: "Method not found" } });
      }
    } catch {
      send({ error: { code: -32602, message: "提议无效或当前回合不可提议" } });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("无法启动本机提议服务");
  host = "127.0.0.1:" + addr.port;
  return {
    url: "http://" + host + "/mcp",
    token,
    revoke() { revoked = true; },
    close() {
      if (!active) return;
      active = false;
      server.close();
      server.closeAllConnections();
    },
  };
}
