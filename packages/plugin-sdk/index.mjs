import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const identifier = value => typeof value === "string" && value.trim().length > 0;
const failure = (code, message) => Object.assign(new Error(message), { code });

export function servePlugin(callTool, { input = process.stdin, output = process.stdout, serviceTimeoutMs = 5000 } = {}) {
  if (!Number.isSafeInteger(serviceTimeoutMs) || serviceTimeoutMs <= 0 || serviceTimeoutMs > 2_147_483_647) {
    throw new RangeError("serviceTimeoutMs must be a positive timer duration");
  }
  const lines = createInterface({ input });
  const pending = new Map();
  let closed = false;
  function send(message) {
    if (!closed) output.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  function replyError(id, code, message) {
    send({ id, error: { code, message } });
  }

  function receiveReply(message) {
    const query = pending.get(message.id);
    if (!query) return;
    const { error, result } = message;
    if (message.jsonrpc === "2.0" && record(error) && Number.isInteger(error.code) && typeof error.message === "string" && !("result" in message)) {
      query.finish(failure(error.code, error.message));
    } else if (message.jsonrpc === "2.0" && !("error" in message) && record(result) && result.permissionId === query.permissionId && result.protocolVersion === 1) {
      query.finish(null, result);
    } else {
      query.finish(failure(-32603, "Invalid host service response"));
    }
  }

  async function runTool(id, params) {
    if (!record(params) || !identifier(params.toolId) || !record(params.arguments) || !record(params.context) || !identifier(params.context.permissionId)) {
      replyError(id, -32602, "Invalid tools/call parameters");
      return;
    }
    const queries = new Set();
    let active = true;
    const unavailable = () => failure(-32003, "Host service unavailable for this call");
    const host = {
      async service(permissionId) {
        if (!active || closed) throw unavailable();
        if (!identifier(permissionId)) throw failure(-32602, "Invalid permissionId");
        const requestId = randomUUID();
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => finish(failure(-32001, "Host service query timed out")), serviceTimeoutMs);
          function finish(error, result) {
            clearTimeout(timer);
            queries.delete(requestId);
            pending.delete(requestId);
            if (error) reject(error);
            else resolve(result);
          }
          queries.add(requestId);
          pending.set(requestId, { permissionId, finish });
          try {
            send({ id: requestId, method: "host/services/get", params: { callId: id, permissionId } });
          } catch (error) {
            finish(error);
          }
        });
      },
    };
    try {
      send({ id, result: await callTool(params, host) });
    } catch (error) {
      replyError(id, Number.isInteger(error?.code) ? error.code : -32000, error instanceof Error ? error.message : "Plugin tool failed");
    } finally {
      active = false;
      for (const requestId of queries) pending.get(requestId).finish(unavailable());
    }
  }

  lines.on("close", () => {
    closed = true;
    for (const query of pending.values()) query.finish(failure(-32003, "Host connection closed"));
  });
  lines.on("line", line => {
    let message;
    try { message = JSON.parse(line); } catch { replyError(null, -32700, "Invalid JSON"); return; }
    if (record(message) && typeof message.id === "string" && !("method" in message)) {
      receiveReply(message);
      return;
    }
    if (!record(message) || message.jsonrpc !== "2.0" || !Number.isSafeInteger(message.id) || typeof message.method !== "string") {
      replyError(null, -32600, "Invalid host request");
      return;
    }
    const { id, method, params } = message;
    if (method === "tools/call") void runTool(id, params);
    else if (method === "initialize") send({ id, result: { ok: true } });
    else if (method === "shutdown") {
      send({ id, result: { ok: true } });
      lines.close();
      input.pause();
    } else replyError(id, -32601, "Unknown plugin method");
  });
}
