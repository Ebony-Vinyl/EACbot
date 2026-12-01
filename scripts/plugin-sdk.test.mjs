import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";

import { servePlugin } from "../packages/plugin-sdk/index.mjs";
import { verifyHostContext } from "../packages/plugin-testkit/index.mjs";

const inputs = [];
afterEach(() => { for (const input of inputs.splice(0)) input.end(); });

function start(handler, serviceTimeoutMs = 1000) {
  const input = new PassThrough();
  const output = new PassThrough();
  const messages = [];
  inputs.push(input);
  output.on("data", chunk => messages.push(JSON.parse(chunk.toString())));
  servePlugin(handler, { input, output, serviceTimeoutMs });
  const send = message => input.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const call = (id, permissionId) => send({ id, method: "tools/call", params: {
    toolId: "check", arguments: {}, context: { permissionId },
  } });
  const response = async id => {
    await vi.waitFor(() => expect(messages.some(message => message.id === id)).toBe(true));
    return messages.find(message => message.id === id);
  };
  return { input, send, call, messages, response };
}

it("rejects malformed requests without losing the next valid handshake", async () => {
  const handler = vi.fn();
  const rpc = start(handler);
  rpc.input.write("{\n");
  rpc.send({ id: 2, method: "tools/call", params: { toolId: "check", arguments: [], context: {} } });
  rpc.send({ id: 3, method: "unknown" });
  rpc.send({ id: 4, method: "initialize" });
  expect((await rpc.response(null)).error.code).toBe(-32700);
  expect((await rpc.response(2)).error.code).toBe(-32602);
  expect((await rpc.response(3)).error.code).toBe(-32601);
  expect((await rpc.response(4)).result).toEqual({ ok: true });
  expect(handler).not.toHaveBeenCalled();
});

it("matches concurrent grants and host errors to the originating tool", async () => {
  const rpc = start(verifyHostContext);
  rpc.call(10, "alpha");
  rpc.call(11, "beta");
  const requests = () => rpc.messages.filter(message => message.method === "host/services/get");
  expect(requests().map(request => request.params.callId)).toEqual([10, 11]);
  for (const request of requests().reverse()) {
    rpc.send({ id: request.id, result: { permissionId: request.params.permissionId, protocolVersion: 1 } });
  }
  await vi.waitFor(() => expect(requests()).toHaveLength(4));
  for (const request of requests().slice(2)) {
    expect(request.params.permissionId).toMatch(/\.outside$/);
    rpc.send({ id: request.id, error: { code: -32003, message: "denied" } });
  }
  expect((await rpc.response(10)).result.permissionId).toBe("alpha");
  expect((await rpc.response(11)).result.permissionId).toBe("beta");
});

it("times out an unanswered query and ignores a late response", async () => {
  const rpc = start((params, host) => host.service(params.context.permissionId), 20);
  rpc.call(8, "read");
  const pending = rpc.messages[0];
  expect((await rpc.response(8)).error.code).toBe(-32001);
  rpc.send({ id: pending.id, result: { permissionId: "read", protocolVersion: 1 } });
  rpc.send({ id: 9, method: "initialize" });
  expect((await rpc.response(9)).result.ok).toBe(true);
  expect(rpc.messages.filter(message => message.id === 8)).toHaveLength(1);
});

it("checks service arguments and closes the handle when its tool returns", async () => {
  let handle;
  const rpc = start(async (_params, host) => {
    handle = host;
    await expect(host.service(null)).rejects.toMatchObject({ code: -32602 });
    return "done";
  });
  rpc.call(5, "read");
  expect((await rpc.response(5)).result).toBe("done");
  await expect(handle.service("read")).rejects.toMatchObject({ code: -32003 });
  expect(rpc.messages).toHaveLength(1);
});

it("rejects malformed service replies and settles pending work on EOF", async () => {
  let queried;
  const rpc = start(async (params, host) => {
    queried = host.service(params.context.permissionId);
    return await queried;
  });
  rpc.call(6, "read");
  rpc.send({ id: rpc.messages[0].id, result: { permissionId: "other", protocolVersion: 1 } });
  expect((await rpc.response(6)).error.code).toBe(-32603);
  rpc.call(7, "read");
  const closed = expect(queried).rejects.toMatchObject({ code: -32003 });
  rpc.input.end();
  await closed;
});
