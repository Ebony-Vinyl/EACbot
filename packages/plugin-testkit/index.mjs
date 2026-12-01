import assert from "node:assert/strict";

export async function verifyHostContext(params, host) {
  const permissionId = params.context.permissionId;
  const service = await host.service(permissionId);
  assert.deepEqual(service, { permissionId, protocolVersion: 1 });
  await assert.rejects(host.service(permissionId + ".outside"), { code: -32003 });
  await assert.rejects(host.service(""), { code: -32602 });
  return service;
}
