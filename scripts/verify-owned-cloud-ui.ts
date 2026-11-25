import { EnvironmentStore } from "../core/environments/store.ts";
import { environmentSshAlias } from "../server/remote-hosts/ssh-config.ts";
import { copyFileSync, existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { launchVerificationServer, type VerificationServer } from "./control-omb.ts";
import { mountPreview, fixtureApi, type MountedPreview } from "./testing/preview-fixture.ts";
import { ensureUiBrowser, sessionEnv, agentBrowser } from "./testing/control-omb-ui.ts";

const source = process.env.EAC_VERIFY_OWNED_ENVIRONMENTS;
if (!source) throw new Error("EAC_VERIFY_OWNED_ENVIRONMENTS must name the dedicated test environment file");
const scratch = mkdtempSync(join(tmpdir(), "eac-owned-ui-"));
let fixture: VerificationServer | undefined;
let preview: MountedPreview | undefined;
let cleanupWorkspace: { hostId: string; id: string; name: string; revision: number } | undefined;
let browser: { binary: string; env: NodeJS.ProcessEnv } | undefined;
try {
  const inputs = join(scratch, "inputs"); mkdirSync(inputs); copyFileSync(source, join(inputs, "environments.json"));
  const aliases = EnvironmentStore.open({ dataDir: inputs }).list().map(record => `ssh://${environmentSshAlias(record.id)}`);
  const bin = join(scratch, "bin"); mkdirSync(bin);
  writeFileSync(join(bin, "docker"), `#!${process.execPath}
const {spawn}=require('node:child_process');
const args=process.argv.slice(2);
if(args[0]!=='-H'||!${JSON.stringify(aliases)}.includes(args[1]))process.exit(2);
const child=spawn('/usr/local/bin/docker',args,{stdio:'inherit',env:process.env});
child.on('error',()=>process.exit(1));child.on('exit',code=>process.exit(code??1));
`, {mode:0o700});
  writeFileSync(join(bin, "ssh"), '#!/bin/sh\nexec /usr/bin/ssh "$@"\n', {mode:0o700});
  fixture = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, { ownedVpsBinDir: bin });
  const core = join(fixture.info.dataDir, "task-core"); mkdirSync(core, { mode: 0o700 });
  copyFileSync(source, join(core, "environments.json"));
  const api = fixtureApi(fixture.info.url);
  const pairing = await api("POST", "/api/auth/pairing", { scopes: ["admin", "client"] });
  preview = await mountPreview(fixture, { entry: "/scripts/testing/owned-cloud-preview.tsx", route: "/__owned-cloud.html", title: "Owned cloud verification" });
  const tools = await ensureUiBrowser(process.env);
  browser = { binary: tools.binary, env: sessionEnv({ home: scratch, session: `owned-${process.pid}`, chrome: tools.chrome }) };
  const command = (...args: string[]) => agentBrowser(browser!.binary, browser!.env, args);
  await command("open", preview.previewUrl);
  await command("eval", `fetch('/api/auth/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:${JSON.stringify(pairing.code)},cookie:true,label:'Owned cloud test'})}).then(r=>{if(!r.ok)throw new Error('pair failed');return true})`);
  await command("open", preview.previewUrl);
  await command("wait", "--fn", "document.querySelector('article h3') !== null");
  const observation = await command("eval", "({errors:[...document.querySelectorAll('[role=alert]')].map(node=>node.textContent), text:document.body.innerText})");
  if ((observation.result as { errors: string[] }).errors.length) throw new Error(`Cloud directory has an error: ${JSON.stringify(observation.result)}`);
  await command("eval", `(() => {
    const original = window.fetch;
    window.__ownedRequests = [];
    window.fetch = async (...args) => {
      const entry = { path: String(args[0]), started: Date.now(), finished: null, status: null, error: null };
      window.__ownedRequests.push(entry);
      try { const response = await original(...args); entry.status = response.status; return response; }
      catch (error) { entry.error = String(error); throw error; }
      finally { entry.finished = Date.now(); }
    };
  })()`);
  await command("click", "article details summary");
  await command("fill", "input[aria-label='新工作区名称']", "UI verification workspace");
  await command("click", "button[type='submit']");
  await command("wait", "--fn", "[...document.querySelectorAll('article button')].some(button=>button.textContent==='UI verification workspace')");
  await command("click", "article ul button");
  await command("wait", "--fn", "[...document.querySelectorAll('button')].some(button=>button.textContent==='部署工作区')");
  const detail = await command("eval", "({errors:[...document.querySelectorAll('[role=alert]')].map(node=>node.textContent), text:document.body.innerText})");
  if ((detail.result as { errors: string[] }).errors.length) throw new Error("Workspace detail has an error");
  cleanupWorkspace = JSON.parse(readFileSync(join(fixture.info.dataDir, "remote-workspaces.json"), "utf8")).workspaces.find((record: { name: string }) => record.name === "UI verification workspace");
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='部署工作区').click()");
  const deadline = Date.now() + 600_000;
  let ready = false;
  while (Date.now() < deadline) {
    const state = await command("eval", "({ready:[...document.querySelectorAll('[role=status]')].some(node=>node.textContent==='桌面已就绪'),errors:[...document.querySelectorAll('[role=alert]')].map(node=>node.textContent)})");
    const result = state.result as { ready: boolean; errors: string[] };
    if (result.errors.length) throw new Error(`Workspace deployment failed: ${result.errors.join('; ')}`);
    if (result.ready) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  if (!ready) throw new Error("Workspace deployment did not become ready");
  console.log("REAL_WORKSPACE_READY");
  const waitFor = async (expression: string, timeout = 240_000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if ((await command("eval", expression)).result === true) return;
      const errors = (await command("eval", "[...document.querySelectorAll('[role=alert]')].map(node=>node.textContent)")).result as string[];
      if (errors.length) throw new Error(errors.join('; '));
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    console.error("UI_TIMEOUT_STATE", JSON.stringify((await command("eval", "({text:document.body.innerText,requests:window.__ownedRequests})")).result));
    throw new Error("UI condition timed out: " + expression);
  };
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='命令').click()");
  await command("fill", "textarea", "printf 'EAC UI file 中文\\n' > eac-ui-check.txt; printf UI_COMMAND_OK");
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='执行命令').click()");
  await waitFor("document.querySelector('[aria-label=命令输出]')?.textContent.includes('UI_COMMAND_OK') === true");
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='文件').click()");
  await waitFor("document.querySelector('[aria-label=工作区文件]')?.textContent.includes('eac-ui-check.txt') === true");
  if (process.env.EAC_VERIFY_OWNED_SURFACE !== "desktop") {
  const uploadPath = join(scratch, "upload-中文.txt");
  writeFileSync(uploadPath, "EAC upload 中文\n".repeat(40_000));
  console.log("REAL_COMMAND_AND_DIRECTORY_OK");
  await command("upload", "input[type=file]", uploadPath);
  await waitFor("[...document.querySelectorAll('[aria-label=工作区文件] li')].some(row=>row.textContent.includes('upload-中文.txt') && row.querySelector('button')?.disabled === false)", 600_000);
  await command("eval", "[...document.querySelectorAll('[aria-label=工作区文件] li')].find(row=>row.textContent.includes('eac-ui-check.txt')).querySelector('button').click()");
  await waitFor("document.querySelector('textarea[aria-label=文件内容]')?.disabled === false");
  await command("fill", "textarea[aria-label='文件内容']", "EAC UI edited 中文");
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='保存文件').click()");
  await waitFor("document.querySelector('[aria-label=工作区文件]')?.textContent.includes('eac-ui-check.txt') === true");
  await command("eval", "[...document.querySelectorAll('[aria-label=工作区文件] li')].find(row=>row.textContent.includes('eac-ui-check.txt')).querySelector('button').click()");
  await waitFor("document.querySelector('textarea[aria-label=文件内容]')?.value === 'EAC UI edited 中文'");
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='返回文件列表').click()");
  await waitFor("document.querySelector('[aria-label=工作区文件]')?.textContent.includes('eac-ui-check.txt') === true");
  }
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='终端').click()");
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='连接终端').click()");
  await waitFor("document.querySelector('.xterm-rows')?.textContent.includes('$') === true");
  await command("click", ".xterm-helper-textarea");
  console.log("REAL_TERMINAL_CONNECTED");
  await command("keyboard", "type", "printf '\\x50\\x54\\x59\\x5f\\x4f\\x4b\\n'");
  await command("press", "Enter");
  await waitFor("document.querySelector('.xterm-rows')?.textContent.includes('PTY_OK') === true");
  await command("screenshot", join(process.cwd(), ".omb-scratch/verify-evidence/owned-cloud/workspace-terminal.png"));
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='关闭终端').click()");
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='文件').click()");
  await waitFor("document.querySelector('[aria-label=工作区文件]')?.textContent.includes('eac-ui-check.txt') === true");
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='桌面').click()");
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='打开实时桌面').click()");
  await waitFor("['Desktop connected','桌面已连接'].includes(document.querySelector('iframe[title=云电脑实时桌面]')?.contentDocument?.getElementById('status')?.textContent)");
  await waitFor("document.querySelector('iframe[title=云电脑实时桌面]')?.contentDocument?.querySelector('canvas')?.width > 100");
  await command("screenshot", join(process.cwd(), ".omb-scratch/verify-evidence/owned-cloud/workspace-live-desktop.png"));
  const interactive = process.env.EAC_VERIFY_OWNED_INTERACTIVE;
  if (interactive) {
    writeFileSync(join(scratch, "interactive.json"), JSON.stringify({ home: scratch, session: `owned-${process.pid}`, chrome: tools.chrome, binary: tools.binary, url: fixture.info.url, workspace: cleanupWorkspace }), { mode: 0o600 });
    console.log("REAL_DESKTOP_INTERACTIVE_READY", join(scratch, "interactive.json"));
    const deadline = Date.now() + 600_000;
    while (!existsSync(interactive)) {
      if (Date.now() >= deadline) throw new Error("Interactive desktop verification timed out");
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  await command("eval", "[...document.querySelectorAll('button')].find(button=>button.textContent==='退出桌面控制').click()");
  await waitFor("document.querySelector('iframe[title=云电脑实时桌面]') === null");
  const evidence = join(process.cwd(), ".omb-scratch/verify-evidence/owned-cloud"); mkdirSync(evidence, { recursive: true });
  await command("screenshot", join(evidence, "workspace-files.png"));
  console.log(JSON.stringify({ ok: true, stage: process.env.EAC_VERIFY_OWNED_SURFACE === "desktop" ? "workspace-terminal-desktop" : "workspace-command-files-editor-terminal-desktop", fixture: fixture.info.url, screenshot: join(evidence, "workspace-files.png") }));
} finally {
  if (browser) await agentBrowser(browser.binary, browser.env, ["close"]).catch(() => {});
  if (fixture && cleanupWorkspace) {
    const workspace = JSON.parse(readFileSync(join(fixture.info.dataDir, "remote-workspaces.json"), "utf8")).workspaces.find(
      (record: { id: string }) => record.id === cleanupWorkspace!.id,
    ) as typeof cleanupWorkspace;
    if (!workspace) console.error("Test workspace disappeared before cleanup");
    if (workspace) {
      const deadline = Date.now() + 180_000;
      for (;;) {
        try {
          await fixtureApi(fixture.info.url)("POST", `/api/computers/hosts/${workspace.hostId}/workspaces/${workspace.id}/remove`, { confirmName: workspace.name, revision: workspace.revision });
          console.log("REAL_WORKSPACE_CLEANED");
          break;
        } catch (error) {
          if (Date.now() >= deadline || !(error instanceof Error) || !error.message.includes("being changed")) {
            console.error("Test workspace cleanup failed", error);
            process.exitCode = 1;
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
    }
  }
  await preview?.close(); await fixture?.close(); rmSync(scratch, { recursive: true, force: true });
}
