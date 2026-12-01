import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { launchVerificationServer, runControlOmb } from "./control-omb.ts";

const toolId = "health-record-add";
const toolName = "plugin_eac_health__health-record-add";
const fixture = await launchVerificationServer({
  ...process.env,
  EAC_PLUGIN_PROCESS: "1",
  FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ server: "eac-plugins", name: toolName, input: { metric: "steps", value: 734 } }]),
});
const control = (...args) => runControlOmb([...args, "--url", fixture.info.url]);
async function api(method, path, body) {
  const response = await fetch(fixture.info.url + path, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}

const brokerProbe = process.argv.includes("--host-context");
const scratch = mkdtempSync(resolve(tmpdir(), "eac-plugin-probe-"));
try {
  let packagePath = resolve("plugins/eac/health");
  if (brokerProbe) {
    cpSync(packagePath, scratch, { recursive: true });
    cpSync(resolve("packages/plugin-sdk/index.mjs"), resolve(scratch, "sdk.mjs"));
    cpSync(resolve("packages/plugin-testkit/index.mjs"), resolve(scratch, "testkit.mjs"));
    writeFileSync(resolve(scratch, "entry.mjs"), [
      'import { servePlugin } from "./sdk.mjs";',
      'import { verifyHostContext } from "./testkit.mjs";',
      'servePlugin(async (params, host) => ({ status: "succeeded", value: await verifyHostContext(params, host) }));',
    ].join("\n"));
    packagePath = scratch;
  }
  console.log(JSON.stringify(fixture.info));
  const { bot } = await control("new-bot", "--name", "Plugin acceptance");
  const { plugin } = await api("POST", "/api/plugins/local", { path: packagePath });
  assert.equal(plugin.state, "installed-disabled");
  const path = "/api/plugins/" + plugin.installationId;
  assert.equal((await api("POST", path + "/activate", {})).plugin.state, "active");
  const principal = "bot:" + bot.id;
  const { grant } = await api("POST", path + "/grants", {
    toolId, botId: bot.id, principalId: principal, audienceId: principal, epoch: 0, maxUses: 3,
  });
  async function callInTurn(text) {
    await control("send", "--bot", bot.id, "--text", text);
    assert.equal((await control("wait", "--bot", bot.id, "--timeout", "30")).status, "settled");
    const { bots } = await api("GET", "/api/bots?messages=100");
    return bots.find(entry => entry.id === bot.id).messages.findLast(message => message.tool?.name === toolName);
  }
  const first = await callInTurn("Record a fixture measurement");
  assert.equal(first.tool.ok, true);
  const value = JSON.parse(first.tool.output)[0].text;
  if (brokerProbe) {
    assert.deepEqual(value, { permissionId: "health-write", protocolVersion: 1 });
  } else {
    assert.equal(value.value, 734);
    assert.equal(value.metric, "steps");
    assert.ok(value.added);
  }
  assert.equal((await api("GET", path + "/grants")).grants.find(entry => entry.grantId === grant.grantId).uses, 1);
  await api("DELETE", path + "/grants/" + grant.grantId);
  const second = await callInTurn("Repeat the fixture measurement");
  assert.notEqual(second.turnId, first.turnId);
  assert.equal(second.tool.ok, false);
  assert.match(second.tool.output, /NO_GRANT/);
  console.log(JSON.stringify({ installed: plugin.state, active: true, toolName, value, revoked: "NO_GRANT" }));
} finally {
  await fixture.close();
  rmSync(scratch, { recursive: true, force: true });
}
