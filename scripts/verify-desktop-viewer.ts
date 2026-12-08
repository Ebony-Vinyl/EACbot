import { stableRemoteId } from "../server/remote-hosts/catalog.ts";
import { vpsContainerName } from "../server/vps-computer.ts";
// Full server + built viewer + synthetic Docker/RFB, in disposable homes.
// Build first, then run with explicit EAC_AGENT_BROWSER_PATH and
// AGENT_BROWSER_EXECUTABLE_PATH if reusing installed browser binaries.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchVerificationServer, runControlOmb, type VerificationServer } from "./control-omb.ts";
import { agentBrowser, ensureUiBrowser, sessionEnv } from "./testing/control-omb-ui.ts";
import { fixtureApi } from "./testing/preview-fixture.ts";
import { fakeVnc } from "./testing/fake-vnc.ts";
import { BASE_IMAGE_DIGEST, CUA_DRIVER_VERSION, IMAGE, IMAGE_LAYER_VERSION } from "../server/container-computer.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "omb-viewer-fixture-"));
const bin = join(scratch, "bin");
mkdirSync(bin);
mkdirSync(join(scratch, "tmp"));
const desktop = await fakeVnc();
let fixture: VerificationServer | undefined;
let browser: { binary: string; env: NodeJS.ProcessEnv } | undefined;
try {
  // This executable answers only read-only inspection. No command can reach
  // the machine's real Docker installation, even during fixture startup.
  const inventoryFile = join(scratch, "inventory");
  writeFileSync(join(bin, "docker"), `#!${process.execPath}
const fs = require('node:fs');
const containerId = name => require('node:crypto').createHash('sha256').update(name).digest('hex');
const inventoryFile = ${JSON.stringify(inventoryFile)};
const inventoryName = fs.existsSync(inventoryFile) ? fs.readFileSync(inventoryFile, 'utf8') : '';
let args = process.argv.slice(2);
if (args[0] === "-H") args = args.slice(2);
const labels = ${JSON.stringify({ "com.eacbot.local-vm": "1", "com.eacbot.cua-driver": CUA_DRIVER_VERSION, "com.eacbot.cua-base": BASE_IMAGE_DIGEST, "com.eacbot.image-layer": IMAGE_LAYER_VERSION, "com.eacbot.workspace": "1" })};
let result;
const imageId = 'sha256:' + 'a'.repeat(64);
const remoteContainer = name => ({
  Id:containerId(name), Name:'/'+name, Image:imageId, State:{Status:'running', Running:true}, Mounts:[],
  Config:{Image:${JSON.stringify(IMAGE)}, Env:['VNC_PW=fixture-password'], Labels:{...labels,
    'com.eacbot.vps':'1', 'com.eacbot.container':name, 'com.eacbot.vps-viewer':'1'}},
  HostConfig:{Privileged:false,NetworkMode:'bridge',PortBindings:{},Memory:4294967296,MemorySwap:4294967296,NanoCpus:2000000000,
    PidsLimit:4096,CapDrop:['ALL'],CapAdd:['CAP_SETUID','CAP_SETGID'],IpcMode:'private',ShmSize:536870912,
    CgroupnsMode:'private',SecurityOpt:[],RestartPolicy:{Name:'unless-stopped',MaximumRetryCount:0}},
  NetworkSettings:{Networks:{bridge:{IPAddress:'172.17.0.5'}}}
});
if (args[0] === 'inspect' && /^eacbot-vps-/.test(args[1])) result = [remoteContainer(args[1])];
else if (args[0] === 'container' && args[1] === 'inspect' && inventoryName && args[2] === containerId(inventoryName)) result = [remoteContainer(inventoryName)];
else if (args[0] === 'container' && args[1] === 'ls') result = inventoryName ? containerId(inventoryName) : '';
else if (args[0] === 'exec') result = args.includes('--version') ? 'cua-driver ${CUA_DRIVER_VERSION}'
  : args.includes('health_report') ? {schema_version:'1',overall:'ok',checks:[]} : {};
else if (args[0] === 'info') result = 'fixture';
else if (args[0] === 'image' && args[1] === 'inspect') result = [{Id:imageId,Config:{Labels:labels}}];
else if (args[0] === 'inspect' && args[1] === 'eacbot-computer') result = [{
  Config:{Image:${JSON.stringify(IMAGE)},Labels:labels,Env:['VNC_PW=fixture-password']},
  State:{Running:true},Image:imageId,
  HostConfig:{PortBindings:{'6901/tcp':[{HostIp:'127.0.0.1',HostPort:'${desktop.port}'}]}},
  NetworkSettings:{Ports:{'6901/tcp':[{HostIp:'127.0.0.1',HostPort:'${desktop.port}'}]}}
}];
else if (args[0] === 'ps') result = '';
else process.exit(1);
process.stdout.write(typeof result === 'string' ? result : JSON.stringify(result));
`, { mode: 0o700 });
  // Stand in for SSH with an owned loopback TCP forward. It cannot dial a VPS.
  writeFileSync(join(bin, "ssh"), `#!${process.execPath}
const net = require('node:net');
const fs = require('node:fs');
const args = process.argv.slice(2);
const forward = args[args.indexOf('-L') + 1];
if (!args.includes('-N') || !/^127\\.0\\.0\\.1:[0-9]+:172\\.17\\.0\\.5:6901$/.test(forward)) process.exit(1);
const log = ${JSON.stringify(join(scratch, "tunnels.log"))};
const server = net.createServer(socket => {
  const peer = net.connect(${desktop.port}, '127.0.0.1');
  socket.on('error',()=>peer.destroy()); peer.on('error',()=>socket.destroy());
  socket.on('close',()=>peer.destroy()); peer.on('close',()=>socket.destroy());
  socket.pipe(peer).pipe(socket);
});
server.listen(Number(forward.split(':')[1]),'127.0.0.1',()=>fs.appendFileSync(log,'open '));
process.on('SIGTERM',()=>{fs.appendFileSync(log,'close ');process.exit(0)});
`, { mode: 0o700 });
  fixture = await launchVerificationServer({ ...process.env, EAC_DEV_TRUST_LOCAL_BROWSER: "0" }, undefined, {
    binDir: bin, host: "ssh://127.0.0.1:1", sshKey: join(scratch, "unused-key"), staticDir: join(root, "dist"),
  });
  console.log(JSON.stringify(fixture.info));
  const api = fixtureApi(fixture.info.url);
  const pairing = await api("POST", "/api/auth/pairing", { scopes: ["admin", "client"] });
  const { binary, chrome } = await ensureUiBrowser(process.env);
  const env = sessionEnv({ home: scratch, session: `viewer-${process.pid}`, chrome });
  browser = { binary, env };
  const command = async (...args: string[]) => {
    try { return await agentBrowser(binary, env, args); }
    catch (cause) {
      if (args[0] === "wait") console.error(JSON.stringify({ failedWait: args.slice(1) }));
      throw cause;
    }
  };
  const evaluate = async <T = unknown>(js: string) => (await command("eval", js)).result as T;
  await command("open", `${fixture.info.url}/desktop-viewer#target=local%2Fshared`);
  // Pair through the actual HTTP endpoint in this disposable browser. The
  // resulting cookie forces both status and upgrades through session auth.
  assert.equal(await evaluate(`(async () => (await fetch('/api/auth/pair', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:${JSON.stringify(pairing.code)},cookie:true,label:'Viewer fixture'})})).status)()`), 200);
  await command("wait", "--fn", "document.getElementById('retry') !== null");
  let nextConnection = desktop.nextConnection();
  await command("click", "#retry");
  await nextConnection;
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  assert.equal(await evaluate("document.querySelector('canvas').width"), 16);
  await command("wait", "--fn", "document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[0] === 255");
  assert.equal(await evaluate("document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[0]"), 255);
  const status = await evaluate<{ viewer_url: string }>("fetch('/api/local-computer').then(r=>r.json())");
  assert.equal(status.viewer_url, "/desktop-viewer#target=local%2Fshared");
  assert.equal(status.viewer_url.includes("password"), false);
  const matchesToken = (id: string, token: string) => `(() => { const probe = document.createElement('span'); probe.style.color = 'var(${token})'; document.body.append(probe); const expected = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(document.getElementById('${id}')).color === expected; })()`;
  const matchingBackgrounds = "getComputedStyle(document.querySelector('#screen > div')).backgroundColor === getComputedStyle(document.querySelector('main')).backgroundColor";
  assert.equal(await evaluate(matchingBackgrounds), true);
  const evidenceDir = process.env.EAC_UI_EVIDENCE_DIR ? resolve(root, process.env.EAC_UI_EVIDENCE_DIR) : dirname(fixture.info.logPath);
  mkdirSync(evidenceDir, { recursive: true });
  const desktopScreenshot = join(evidenceDir, `viewer-${process.pid}-desktop.png`);
  await command("wait", "--fn", "document.getAnimations().every(a => a.playState !== 'running')");
  await command("screenshot", desktopScreenshot);
  await command("click", "#keyboard");
  await command("fill", "#text", "Hello\n世界");
  await command("click", "#send");
  await desktop.untilKey(0x0100754c);
  assert.ok(desktop.keys.includes(72));
  assert.ok(desktop.keys.includes(0xff0d));
  assert.ok(desktop.keys.includes(0x01004e16));
  await command("click", "#ctrl-alt-del");
  await desktop.untilKey(0xffff);
  assert.ok(desktop.keys.includes(0xffff));
  await command("click", "#clipboard");
  desktop.sendClipboard("From the desktop");
  await command("wait", "--fn", "document.getElementById('clipboard-text').value === 'From the desktop'");
  assert.equal(await evaluate("document.getElementById('send') === null"), true);
  await command("wait", "--fn", "document.getAnimations().every(a => a.playState !== 'running')");
  assert.equal(await evaluate("(() => { const title = document.querySelector('section h1').getBoundingClientRect(), close = document.querySelector('section button').getBoundingClientRect(); return close.height <= 32 && Math.abs((title.top + title.bottom - close.top - close.bottom) / 2) < 1; })()"), true);
  const clipboardScreenshot = join(evidenceDir, `viewer-${process.pid}-clipboard.png`);
  await command("screenshot", clipboardScreenshot);
  let nextClipboard = desktop.nextClipboard();
  await command("fill", "#clipboard-text", "To the desktop");
  assert.deepEqual(await nextClipboard, ["To the desktop"]);
  nextClipboard = desktop.nextClipboard();
  await evaluate("document.getElementById('clipboard-text').select()");
  await command("press", "Backspace");
  assert.deepEqual(await nextClipboard, [""]);
  // Editing this field syncs automatically; device clipboard permissions are never requested.
  await command("click", "#clipboard");
  assert.equal(await evaluate("document.getElementById('fit') === null"), true);
  const normalFit = "(() => { const r = document.getElementById('screen').getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect(); return r.width / m.width > .94 && r.width / m.width < .96 && r.height / m.height > .94 && r.height / m.height < .96; })()";
  assert.equal(await evaluate(normalFit), true);
  assert.ok(["Keyboard", "键盘"].includes(await evaluate<string>("document.getElementById('keyboard').title")));
  assert.ok(["noVNC licenses and source", "noVNC 许可与源码"].includes(await evaluate<string>("document.getElementById('viewer-notice').title")));
  assert.equal(await evaluate("document.getElementById('viewer-notice').target"), "_blank");
  assert.ok((await api("GET", "/api/local-computer")).viewer_url);
  const notice = await fetch(await evaluate<string>("document.getElementById('viewer-notice').href"));
  assert.equal(notice.status, 200);
  assert.equal(notice.headers.get("content-type"), "text/plain; charset=utf-8");
  const noticeText = await notice.text();
  assert.equal(noticeText, readFileSync(join(root, "public/novnc-NOTICE.txt"), "utf8"));
  const novncVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies["@novnc/novnc"];
  assert.ok(noticeText.includes(`https://github.com/novnc/noVNC/tree/v${novncVersion}`));
  assert.ok(noticeText.includes(readFileSync(join(root, "node_modules/@novnc/novnc/vendor/pako/LICENSE"), "utf8")));
  const desNotice = readFileSync(join(root, "node_modules/@novnc/novnc/core/crypto/des.js"), "utf8").split("*/", 1)[0] + "*/";
  assert.ok(noticeText.includes(desNotice));
  const dockedWidth = await evaluate<number>("document.querySelector('main').getBoundingClientRect().width");
  await command("click", "#hide-controls");
  await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 0");
  assert.ok(await evaluate<number>("document.querySelector('main').getBoundingClientRect().width") > dockedWidth);
  assert.equal(await evaluate("document.querySelector('aside').inert"), true);
  await command("wait", "--fn", "document.activeElement?.id === 'show-controls'");
  assert.equal(await evaluate("(() => { const link = document.getElementById('viewer-notice'), r = link.getBoundingClientRect(); return !link.closest('[inert]') && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === link; })()"), true);
  const balancedMargins = "(() => { const r = document.querySelector('main').getBoundingClientRect(); return r.left > 0 && Math.abs(r.left - (innerWidth - r.right)) < 1; })()";
  assert.equal(await evaluate(balancedMargins), true);
  await command("click", "#show-controls");
  await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 72");
  await command("wait", "--fn", "document.activeElement?.id === 'hide-controls'");
  if (await evaluate("document.fullscreenEnabled")) {
    await command("click", "#fullscreen");
    await command("wait", "--fn", "Boolean(document.fullscreenElement)");
    const fullscreenFit = "(() => { const r = document.getElementById('screen').getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect(); return r.top === 0 && r.bottom === innerHeight && r.left === m.left && r.right === innerWidth; })()";
    await command("wait", "--fn", fullscreenFit);
    await command("screenshot", join(evidenceDir, `viewer-${process.pid}-fullscreen.png`));
    await command("click", "#hide-controls");
    await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 0");
    assert.equal(await evaluate(fullscreenFit), true);
    assert.equal(await evaluate("document.getElementById('screen').getBoundingClientRect().left"), 0);
    await command("click", "#show-controls");
    await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 72");
    await command("click", "#fullscreen");
    await command("wait", "--fn", "!document.fullscreenElement");
    await command("wait", "--fn", normalFit);
  }
  await command("set", "viewport", "390", "844");
  await command("click", "#hide-controls");
  await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 0");
  assert.equal(await evaluate(balancedMargins), true);
  await command("click", "#show-controls");
  await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 72");
  await command("click", "#keyboard");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  const phoneScreenshot = join(evidenceDir, `viewer-${process.pid}-phone.png`);
  await command("wait", "--fn", "document.getAnimations().every(a => a.playState !== 'running')");
  await command("screenshot", phoneScreenshot);
  assert.equal(await evaluate("(() => { const r = document.querySelector('section').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()"), true);
  await evaluate("document.documentElement.dataset.skin = 'daylight'");
  await command("wait", "--fn", matchesToken("retry", "--color-ink-secondary"));
  assert.equal(await evaluate(matchingBackgrounds), true);
  const lightScreenshot = join(evidenceDir, `viewer-${process.pid}-light.png`);
  await command("screenshot", lightScreenshot);
  // Match the shared skin rules for both enabled and disabled accent buttons.
  await evaluate("document.documentElement.dataset.skin = 'foundry'");
  await command("wait", "--fn", matchesToken("send", "--color-ink-secondary"));
  await command("fill", "#text", "Foundry preview");
  await command("wait", "--fn", matchesToken("send", "--color-accent-ink"));
  const foundryScreenshot = join(evidenceDir, `viewer-${process.pid}-foundry.png`);
  await command("screenshot", foundryScreenshot);
  // A short landscape viewport must keep both the dock and panel scrollable.
  await command("set", "viewport", "844", "390");
  assert.equal(await evaluate("document.documentElement.scrollHeight <= innerHeight && document.querySelector('section').getBoundingClientRect().height <= innerHeight"), true);
  assert.equal(await evaluate("(async () => { document.getElementById('keyboard').click(); await new Promise(requestAnimationFrame); const p = document.querySelector('section'); return !p || p.inert; })()"), true);
  await command("wait", "--fn", "!document.querySelector('section')");
  // Reuse the app's reduced-motion path and verify that a closed panel leaves
  // no focusable controls behind, including during its normal animated exit.
  await evaluate("document.documentElement.dataset.reducedMotion = 'true'");
  await command("click", "#keyboard");
  await command("click", "#keyboard");
  await command("wait", "--fn", "!document.querySelector('section')");
  nextConnection = desktop.nextConnection();
  await command("click", "#retry");
  await nextConnection;
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  // Leaving while the credentials request is in flight must abort it. A
  // persisted-page restore must then establish a fresh connection.
  await evaluate(`(() => {
    const fetch = window.fetch;
    window.fetch = async (input, init) => {
      if (input !== '/api/desktop-viewer/local/shared') return fetch(input, init);
      window.fetch = fetch;
      window.viewerSignal = init.signal;
      const response = await fetch(input, init);
      await new Promise(resolve => { window.releaseViewerRequest = resolve; });
      return response;
    };
  })()`);
  await command("click", "#retry");
  await command("wait", "--fn", "typeof window.releaseViewerRequest === 'function'");
  assert.equal(await evaluate("(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})); return window.viewerSignal.aborted; })()"), true);
  await evaluate("window.releaseViewerRequest()");
  nextConnection = desktop.nextConnection();
  await evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}))");
  await nextConnection;
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  // Exercise the real VPS join route, SSH process lifecycle and the same UI.
  await runControlOmb(["new-bot", "--name", "VPS fixture", "--url", fixture.info.url]);
  const { bots } = await api("GET", "/api/bots?messages=0");
  const vpsBot = bots.find((bot: { name: string }) => bot.name === "VPS fixture");
  await api("PATCH", "/api/config", { vps: { sshAlias: "viewer-fixture" } });
  await api("PATCH", `/api/bots/${vpsBot.id}`, { computer: "cloud", cloudBackend: "vps" });
  // Two tabs opening at once share one join instead of the second being refused.
  const [joined] = await evaluate<{joinUrl:string}[]>(`Promise.all([0, 1].map(() => fetch('/api/bots/${vpsBot.id}/computer/join',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(async r=>{if(!r.ok)throw new Error(await r.text());return r.json()})))`);
  const viewer = new URL(joined.joinUrl, fixture.info.url);
  assert.equal(viewer.pathname, "/desktop-viewer");
  const target = new URLSearchParams(viewer.hash.slice(1));
  assert.equal(target.get("target"), `vps/${vpsBot.id}`);
  assert.ok(target.get("threadId"));
  assert.equal(target.has("password"), false);
  await command("click", "#clipboard");
  desktop.sendClipboard("Only on the previous desktop");
  await command("wait", "--fn", "document.getElementById('clipboard-text').value === 'Only on the previous desktop'");
  nextConnection = desktop.nextConnection();
  await Promise.all([nextConnection, command("open", `${fixture.info.url}${joined.joinUrl}`)]);
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  assert.equal(await evaluate("document.querySelector('section') === null || document.querySelector('section').inert"), true);
  await command("click", "#clipboard");
  assert.equal(await evaluate("document.getElementById('clipboard-text').value"), "");
  await command("click", "#clipboard");
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  await command("wait", "--fn", "document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[0] === 255");
  nextConnection = desktop.nextConnection();
  await command("click", "#retry");
  await nextConnection;
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  assert.equal(readFileSync(join(scratch, "tunnels.log"), "utf8").split("open").length - 1, 1);
  const hostId = stableRemoteId("vps", "viewer-fixture");
  const workspaceId = stableRemoteId("workspace", JSON.stringify(["viewer-fixture", vpsContainerName(vpsBot.id)]));
  const workspacePath = `/api/computers/hosts/${hostId}/workspaces/${workspaceId}`;
  const controlled = await evaluate<{ sessionId: string; viewerUrl: string }>(`fetch(${JSON.stringify(workspacePath + "/join")},{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(async r=>{if(!r.ok)throw new Error(await r.text());return r.json()})`);
  nextConnection = desktop.nextConnection();
  await Promise.all([nextConnection, command("open", `${fixture.info.url}${controlled.viewerUrl}`)]);
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  const sessionPath = `/api/computers/desktop-sessions/${controlled.sessionId}`;
  assert.equal(await evaluate(`fetch(${JSON.stringify(sessionPath + "/renew")},{method:'POST',headers:{'content-type':'application/json'},body:${JSON.stringify(JSON.stringify({ hostId, workspaceId }))}}).then(r=>r.status)`), 200);
  const screenViewer = new URL(controlled.viewerUrl, fixture.info.url);
  screenViewer.hash += "&presentation=screen";
  await command("open", screenViewer.href);
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  assert.equal(await evaluate("document.querySelector('aside, #show-controls, #viewer-notice, button') === null"), true);
  const fillsScreen = "(() => { const r = document.getElementById('screen').getBoundingClientRect(); return r.left === 0 && r.top === 0 && r.right === innerWidth && r.bottom === innerHeight && document.documentElement.scrollWidth === innerWidth && document.documentElement.scrollHeight === innerHeight; })()";
  assert.equal(await evaluate(fillsScreen), true);
  await command("wait", "--fn", "document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[0] === 255");
  const screenScreenshot = join(evidenceDir, `viewer-${process.pid}-screen.png`);
  await command("screenshot", screenScreenshot);
  await command("set", "viewport", "390", "844");
  assert.equal(await evaluate(fillsScreen), true);
  assert.equal(await evaluate(`fetch(${JSON.stringify(sessionPath + "/close")},{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status)`), 200);
  await command("wait", "--fn", "/disconnected|已断开|连接已断开/.test(document.getElementById('status').textContent)");
  assert.equal(await evaluate("document.querySelectorAll('button').length === 1 && document.querySelector('button').id === 'retry'"), true);
  nextConnection = desktop.nextConnection();
  await Promise.all([nextConnection, command("open", `${fixture.info.url}${joined.joinUrl}`)]);
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  const createdWorkspace = await evaluate<{ workspace: { id: string } }>(`fetch(${JSON.stringify(`/api/computers/hosts/${hostId}/workspaces`)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Independent fixture'})}).then(async r=>{if(!r.ok)throw new Error(await r.text());return r.json()})`);
  const independentPath = `/api/computers/hosts/${hostId}/workspaces/${createdWorkspace.workspace.id}`;
  const independent = await evaluate<{ sessionId: string; viewerUrl: string }>(`fetch(${JSON.stringify(independentPath + "/join")},{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(async r=>{if(!r.ok)throw new Error(await r.text());return r.json()})`);
  nextConnection = desktop.nextConnection();
  await Promise.all([nextConnection, command("open", `${fixture.info.url}${independent.viewerUrl}`)]);
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  await command("wait", "--fn", "document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[0] === 255");
  assert.equal(await evaluate(`fetch(${JSON.stringify(`/api/computers/desktop-sessions/${independent.sessionId}/close`)},{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status)`), 200);
  await command("wait", "--fn", "/disconnected|已断开|连接已断开/.test(document.getElementById('status').textContent)");
  writeFileSync(inventoryFile, vpsContainerName(createdWorkspace.workspace.id));
  const { hosts } = await api("GET", "/api/computers/vps");
  assert.ok(hosts.some((host: { workspaces: { id: string; state: string }[] }) => host.workspaces.some(workspace => workspace.id === createdWorkspace.workspace.id && workspace.state === "running")));
  await api("PATCH", "/api/config", { language: "en" });
  const { bots: fixtureBots } = await api("GET", "/api/bots");
  for (const bot of fixtureBots.filter((candidate: { defaultBot?: object }) => candidate.defaultBot)) {
    await api("PATCH", `/api/bots/${bot.id}`, { welcomed: true });
  }
  await command("set", "device", "iPhone 14");
  await command("open", fixture.info.url);
  await command("wait", "--fn", "document.querySelector('button[aria-label=\"Workspace navigation\"]') !== null");
  if (await evaluate("Boolean(document.querySelector('[data-welcome=meet]'))")) {
    await command("click", "[data-welcome=meet] [data-primary]");
    await command("wait", "--fn", "!document.querySelector('[data-welcome=meet]')");
  }
  if (await evaluate("Boolean(document.querySelector('[data-welcome=chief]'))")) {
    await command("click", "[data-chief-later]");
    await command("wait", "--fn", "!document.querySelector('[data-welcome]')");
  }
  await evaluate(`(() => {
    const fetchOriginal = window.fetch.bind(window);
    window.cloudJoins = [];
    window.cloudRenewals = [];
    window.fetch = async (...args) => {
      const response = await fetchOriginal(...args);
      if (String(args[0]).endsWith('/join') && response.ok) window.cloudJoins.push(await response.clone().json());
      if (String(args[0]).endsWith('/renew') && response.ok) window.cloudRenewals.push(String(args[0]));
      return response;
    };
  })()`);
  const openWorkspacePage = async (name: "chat" | "computers") => {
    await command("click", 'button[aria-label="Workspace navigation"]');
    const selector = `.workspace-drawer [data-workspace-page="${name}"]`;
    await command("wait", "--fn", `(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button) return false;
      const bounds = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
    })()`);
    await command("click", selector);
  };
  const desktopFrame = `document.querySelector('[data-testid=cloud-computer-screen] iframe')`;
  const desktopPixels = `${desktopFrame}?.contentDocument?.querySelector('canvas')?.getContext('2d')?.getImageData(0,0,1,1).data[0] === 255`;
  await openWorkspacePage("computers");
  await command("wait", "--fn", desktopPixels);
  const phoneLayout = await evaluate<{ width: number; height: number; fits: boolean; keyboard: boolean }>(`(() => {
    const frame = ${desktopFrame};
    const doc = frame.contentDocument;
    const key = doc.getElementById('keyboard')?.getBoundingClientRect();
    return { width: innerWidth, height: innerHeight, fits: document.documentElement.scrollWidth === innerWidth && doc.documentElement.scrollWidth === frame.clientWidth, keyboard: key.width >= 44 && key.right <= frame.clientWidth };
  })()`);
  assert.deepEqual(phoneLayout, { width: 390, height: 844, fits: true, keyboard: true });
  await evaluate(`${desktopFrame}.contentDocument.getElementById('keyboard').click()`);
  await command("wait", "--fn", `${desktopFrame}.contentDocument.getElementById('text') !== null`);
  assert.equal(await evaluate(`(() => {
    const frame = ${desktopFrame};
    const panel = frame.contentDocument.querySelector('textarea').closest('section').getBoundingClientRect();
    return panel.left >= 0 && panel.right <= frame.clientWidth && panel.top >= 0 && panel.bottom <= frame.clientHeight;
  })()`), true);
  const mobileKeyboard = join(evidenceDir, `viewer-${process.pid}-mobile-keyboard.png`);
  await command("screenshot", mobileKeyboard);
  await evaluate(`(() => {
    const frame = ${desktopFrame};
    const field = frame.contentDocument.getElementById('text');
    Object.getOwnPropertyDescriptor(frame.contentWindow.HTMLTextAreaElement.prototype, 'value').set.call(field, '续');
    field.dispatchEvent(new frame.contentWindow.Event('input', { bubbles: true }));
  })()`);
  await command("wait", "--fn", `!${desktopFrame}.contentDocument.getElementById('send').disabled`);
  await evaluate(`${desktopFrame}.contentDocument.getElementById('send').click()`);
  await desktop.untilKey(0x01000000 | "续".codePointAt(0)!);
  await command("wait", "--fn", "window.cloudRenewals[0]?.includes(window.cloudJoins[0].sessionId)");

  await command("set", "offline", "on");
  await command("wait", "--fn", `!navigator.onLine && !${desktopFrame}`);
  await command("set", "offline", "off");
  await command("wait", "--fn", `window.cloudJoins.length === 2 && (${desktopPixels})`);
  const renewStatus = async (index: number) => await evaluate<number>(`(() => {
    const {sessionId, hostId, workspaceId} = window.cloudJoins[${index}];
    return fetch('/api/computers/desktop-sessions/' + sessionId + '/renew', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({hostId, workspaceId}) }).then(r => r.status);
  })()`);
  assert.equal(await renewStatus(0), 409);
  assert.equal(await renewStatus(1), 200);

  desktop.disconnect();
  await command("wait", "--fn", `window.cloudJoins.length === 3 && (${desktopPixels})`);
  assert.equal(await renewStatus(1), 409);
  const mobileRecovered = join(evidenceDir, `viewer-${process.pid}-mobile-recovered.png`);
  await command("screenshot", mobileRecovered);
  await openWorkspacePage("chat");
  await command("wait", "--fn", `!${desktopFrame}`);
  await command("wait", "--fn", `(() => {
    const {sessionId, hostId, workspaceId} = window.cloudJoins[2];
    return fetch('/api/computers/desktop-sessions/' + sessionId + '/renew', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({hostId, workspaceId}) }).then(r => r.status === 409);
  })()`);
  const left = await evaluate<{ hostId: string; workspaceId: string }>("window.cloudJoins[2]");
  const secondPairing = await api("POST", "/api/auth/pairing", { scopes: ["admin", "client"] });
  const secondDevice = await api("POST", "/api/auth/pair", { code: secondPairing.code, label: "Second viewer fixture" });
  assert.equal(typeof secondDevice.token, "string");
  const fromSecondDevice = (path: string) => fetch(new URL(path, fixture!.info.url), {
    method: "POST",
    headers: { authorization: `Bearer ${secondDevice.token}`, "content-type": "application/json" },
    body: "{}",
  });
  const anotherJoin = await fromSecondDevice(`/api/computers/hosts/${left.hostId}/workspaces/${left.workspaceId}/join`);
  assert.equal(anotherJoin.status, 200);
  const secondOwner = await anotherJoin.json() as { sessionId: string };
  assert.equal((await fromSecondDevice(`/api/computers/desktop-sessions/${secondOwner.sessionId}/close`)).status, 200);

  await command("network", "route", "**/api/computers/vps", "--body", '{"hosts":[]}');
  await openWorkspacePage("computers");
  await command("wait", "--fn", "document.querySelector('[data-testid=workbench-pairing]') !== null");
  const taskPairingFits = await evaluate(`(() => {
    const box = document.querySelector('[data-testid=workbench-pairing]').getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth === innerWidth;
  })()`);
  assert.equal(taskPairingFits, true);
  const taskSession = { id: "fixture-task-core", label: "Fixture", scope: "owner", expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  await command("network", "route", "**/api/v1/pairing/claim", "--body", JSON.stringify({ token: "fixture-task-token", session: taskSession }));
  await command("network", "route", "**/api/v1/environments", "--body", '{"environments":[]}');
  await command("fill", '[data-testid="workbench-pairing-code"]', "fixture-code");
  await command("click", '[data-testid="workbench-pairing-submit"]');
  await command("wait", "--fn", "document.querySelector('[data-testid=add-computer-form]') !== null");
  const formLayout = `(() => {
    const form = document.querySelector('[data-testid=add-computer-form]');
    const area = form.getBoundingClientRect();
    return {
      fits: area.left >= 0 && area.right <= innerWidth && form.scrollWidth <= form.clientWidth && document.documentElement.scrollWidth === innerWidth,
      inputFonts: [...form.querySelectorAll('input')].map(field => getComputedStyle(field).fontSize),
      buttonsFit: [...form.querySelectorAll('button')].every(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= innerWidth && bounds.height >= 44;
      }),
    };
  })()`;
  assert.deepEqual(await evaluate(formLayout), { fits: true, inputFonts: Array(5).fill("16px"), buttonsFit: true });
  const mobileConfiguration = join(evidenceDir, `viewer-${process.pid}-mobile-configuration.png`);
  await command("screenshot", mobileConfiguration);
  await command("network", "unroute", "**/api/computers/vps");
  await command("set", "viewport", "1440", "900");

  const binding = await api("GET", `${independentPath}/bind`);
  assert.ok(binding.choices.some((choice: { id: string }) => choice.id === vpsBot.id));
  const bound = await api("POST", `${independentPath}/bind`, { revision: binding.revision, botId: vpsBot.id });
  assert.equal(bound.workspace.botId, vpsBot.id);
  await assert.rejects(api("PATCH", `/api/bots/${vpsBot.id}`, { cloudBackend: "box" }), /Unbind/);
  const boundStatus = await api("GET", `/api/bots/${vpsBot.id}/computer`);
  assert.equal(boundStatus.container_name, vpsContainerName(createdWorkspace.workspace.id));
  const botControlPath = `/api/bots/${vpsBot.id}/computer/control`;
  const bindingLease = "binding-fixture-lease-123456";
  const taken = await api("POST", botControlPath, { action: "take", controlLeaseId: bindingLease });
  assert.equal(taken.owned, true);
  await assert.rejects(api("POST", `${independentPath}/bind`, { revision: bound.workspace.revision, botId: null }), /release desktop control/);
  await assert.rejects(api("POST", `${independentPath}/stop`, { revision: bound.workspace.revision }), /release desktop control/);
  const wrongRelease = await api("POST", botControlPath, { action: "release", controlLeaseId: "other-fixture-lease-123456" });
  assert.equal(wrongRelease.released, false);
  assert.equal((await api("POST", botControlPath, { action: "check", controlLeaseId: bindingLease })).owned, true);
  assert.equal((await api("POST", botControlPath, { action: "release", controlLeaseId: bindingLease })).released, true);
  assert.equal((await api("GET", `${independentPath}/bind`)).botId, vpsBot.id);
  await api("POST", `/api/bots/${vpsBot.id}/computer/provision`, {});
  const afterPower = await api("GET", `${independentPath}/bind`);
  assert.equal(afterPower.revision, bound.workspace.revision + 1);
  assert.equal(afterPower.botId, vpsBot.id);
  await assert.rejects(api("POST", `${independentPath}/stop`, { revision: bound.workspace.revision }), /refresh the workspace/);
  await runControlOmb(["send", "--bot", vpsBot.id, "--text", "Confirm the isolated workspace fixture target.", "--url", fixture.info.url]);
  await runControlOmb(["wait", "--bot", vpsBot.id, "--timeout", "30", "--url", fixture.info.url]);
  const dispatched = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
  const expectedContainerId = createHash("sha256").update(vpsContainerName(createdWorkspace.workspace.id)).digest("hex");
  const computerTools = Object.values(dispatched.mcpConfig?.mcpServers ?? {}) as Array<{ args?: string[] }>;
  assert.ok(computerTools.some(tool => tool.args?.includes("viewer-fixture") && tool.args.includes(expectedContainerId)), "dispatched computer tools must name the bound workspace container");
  const boundJoin = await api("POST", `/api/bots/${vpsBot.id}/computer/join`, {});
  nextConnection = desktop.nextConnection();
  await Promise.all([nextConnection, command("open", new URL(boundJoin.joinUrl, fixture.info.url).href)]);
  await command("wait", "--fn", "['Desktop connected', '桌面已连接'].includes(document.getElementById('status').textContent)");
  const beforeLogout = desktop.connections();
  assert.equal(await evaluate("fetch('/api/auth/session').then(r=>r.json()).then(s=>s.kind)"), "session");
  assert.equal(await evaluate("fetch('/api/auth/logout',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status)"), 200);
  await command("wait", "--fn", "/disconnected|已断开|连接已断开/.test(document.getElementById('status').textContent)");
  assert.ok(beforeLogout >= 2);
  await api("PATCH", `/api/bots/${vpsBot.id}`, { computer: null });
  await api("PATCH", "/api/config", { vps: { sshAlias: "" } });
  await assert.rejects(api("GET", `/api/bots/${vpsBot.id}/computer`), /bound workspace server is unavailable/);
  const priorDispatch = readFileSync(fixture.fixtureDumpPath, "utf8");
  let sendFailure = "";
  try { await runControlOmb(["send", "--bot", vpsBot.id, "--text", "Unavailable workspace must not use a local desktop.", "--url", fixture.info.url]); }
  catch (error) { sendFailure = error instanceof Error ? error.message : String(error); }
  await runControlOmb(["wait", "--bot", vpsBot.id, "--timeout", "30", "--url", fixture.info.url]);
  const failureMessages = await runControlOmb(["messages", "--bot", vpsBot.id, "--limit", "10", "--url", fixture.info.url]);
  assert.match(JSON.stringify({ sendFailure, failureMessages }), /bound workspace server is unavailable/);
  assert.equal(readFileSync(fixture.fixtureDumpPath, "utf8"), priorDispatch, "unavailable bound workspace must not launch a model with local fallback tools");
  const afterFailure = await api("GET", "/api/bots?messages=0");
  assert.equal(afterFailure.bots.find((entry: { id: string }) => entry.id === vpsBot.id)?.busy, false);
  for (const helper of afterFailure.bots.filter((entry: { id: string; busy?: boolean }) => entry.id !== vpsBot.id && entry.busy)) {
    for (const task of helper.tasks ?? [{ threadId: helper.threadId }]) {
      await runControlOmb(["wait", "--bot", helper.id, "--task", task.threadId, "--timeout", "30", "--url", fixture.info.url]);
    }
  }
  try { await api("PATCH", "/api/config", { vps: { sshAlias: "viewer-fixture" } }); }
  catch (error) {
    const observed = await api("GET", "/api/bots?messages=0");
    console.error(JSON.stringify({ failedRestore: true, bots: observed.bots.map((entry: { id: string; busy?: boolean; activity?: string }) => ({ id: entry.id, busy: entry.busy, activity: entry.activity })), control: await api("GET", botControlPath) }));
    throw error;
  }
  const deleted = await api("DELETE", `/api/bots/${vpsBot.id}`);
  assert.equal(deleted.ok, true);
  assert.match(deleted.notice, /files were kept/);
  const keptBinding = await api("GET", `${independentPath}/bind`);
  assert.equal(keptBinding.botId, null);
  const keptWorkspace = await api("GET", independentPath);
  assert.equal(keptWorkspace.status.container_name, vpsContainerName(createdWorkspace.workspace.id));
  console.log(JSON.stringify({ ok: true, checks: ["built noVNC renders RFB pixels", "paired status uses app URL", "keyboard, Unicode and Ctrl-Alt-Del", "clipboard sync without Send, including clearing", "matching desktop backgrounds in both themes", "Foundry accent text", "95% fit, full-height fullscreen and fit restoration", "balanced collapsed margins and compact panel header", "native tooltips and reduced-motion panels", "phone and landscape viewports", "reconnect", "page exit aborts pending connection and restore reconnects", "VPS join, synthetic SSH forward and reconnect", "independent workspace session renders pixels and closes", "paired H5 recovers from offline and RFB loss with fresh sessions", "mobile configuration and keyboard fit 390x844", "desktop-only mode fills desktop and phone viewports with no controls", "bot binding updates status container and viewer target", "bound bot power action advances revision and rejects stale workspace requests", "unavailable bound host refuses Auto dispatch without local fallback", "deleting the bound bot preserves the workspace and removes its binding", "logout closes socket"], logPath: fixture.info.logPath, screenshots: [desktopScreenshot, clipboardScreenshot, phoneScreenshot, lightScreenshot, foundryScreenshot, screenScreenshot, mobileKeyboard, mobileRecovered, mobileConfiguration] }));
} catch (error) {
  if (browser) console.error(await agentBrowser(browser.binary, browser.env, ["eval", "document.body.innerText"]).catch(() => "Browser unavailable"));
  throw error;
} finally {
  if (browser) await agentBrowser(browser.binary, browser.env, ["close"], 10_000).catch(() => {});
  await fixture?.close();
  await desktop.close();
  rmSync(scratch, { recursive: true, force: true });
}
