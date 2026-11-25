import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { launchVerificationServer, type VerificationServer } from "./control-omb.ts";
import { fixtureApi } from "./testing/preview-fixture.ts";
import { EnvironmentStore } from "../core/environments/store.ts";
import { environmentSshAlias } from "../server/remote-hosts/ssh-config.ts";
import { stableRemoteId } from "../server/remote-hosts/identity.ts";
const python = promisify(execFile);
const scratch = mkdtempSync(join(tmpdir(), "eac-node-client-"));
let fixture: VerificationServer | undefined;
try {
  fixture = await launchVerificationServer(process.env);
  const environment = await EnvironmentStore.open({ dataDir: join(fixture.info.dataDir, "task-core") }).add({ label: "Node fixture", host: "fixture.invalid", user: "deploy", knownHostsFile: join(scratch, "known-hosts"), hostKeyFingerprint: `SHA256:${"a".repeat(43)}` });
  const hostId = stableRemoteId("vps", environmentSshAlias(environment.id));
  const api = fixtureApi(fixture.info.url), nodePath = `/api/computers/hosts/${hostId}/node`;
  const pairing = await api("POST", nodePath + "/pair", {});
  const configPath = join(scratch, "private", "node.json"), script = resolve("deploy/owned-host/node.py");
  await new Promise<void>((resolve, reject) => {
    const child = spawn("python3", [script, "pair", "--server", fixture!.info.url, "--allow-loopback", "--config", configPath], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.once("error", reject); child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error("Node pairing process failed"));
    });
    child.stdin.end(pairing.code + "\n");
  });
  const paired = await api("GET", nodePath);
  assert.equal(paired.paired, true); assert.equal(paired.online, false);
  const heartbeat = `import importlib.util, pathlib, sys
spec=importlib.util.spec_from_file_location('node',sys.argv[1]); node=importlib.util.module_from_spec(spec); spec.loader.exec_module(node)
config=node.load_config(pathlib.Path(sys.argv[2]))
try:
    result=node.request(config['server'],'/api/owned-nodes/'+config['nodeId']+'/heartbeat',{'os':'Linux','architecture':'fixture','dockerAccessible':False},config['token'])
    assert result.get('accepted') is True
except node.urllib.error.HTTPError as error:
    if sys.argv[3]=='revoked' and error.code==401: sys.exit(0)
    raise
if sys.argv[3]=='revoked': raise AssertionError('revoked credential accepted')
`;
  await python("python3", ["-c", heartbeat, script, configPath, "active"], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, timeout: 30_000 });
  const online = await api("GET", nodePath);
  assert.equal(online.online, true); assert.equal(online.dockerAccessible, false);
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  assert.equal(readFileSync(join(fixture.info.dataDir, "owned-nodes.json"), "utf8").includes(config.token), false);
  await api("POST", nodePath + "/revoke", {});
  await python("python3", ["-c", heartbeat, script, configPath, "revoked"], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, timeout: 30_000 });
  assert.equal((await api("GET", nodePath)).paired, false);
  console.log(JSON.stringify({ ok: true, realPythonClient: true, syntheticObservation: true, revoked: true, logPath: fixture.info.logPath }));
} finally { await fixture?.close(); rmSync(scratch, { recursive: true, force: true }); }
