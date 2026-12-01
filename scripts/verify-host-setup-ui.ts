import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchVerificationServer, type VerificationServer } from "./control-omb.ts";
import { mountPreview, type MountedPreview } from "./testing/preview-fixture.ts";
import { ensureUiBrowser, sessionEnv, agentBrowser } from "./testing/control-omb-ui.ts";
const home = mkdtempSync(join(tmpdir(), "eac-host-ui-"));
let fixture: VerificationServer | undefined, preview: MountedPreview | undefined;
let browser: { binary: string; env: NodeJS.ProcessEnv } | undefined;
let installs = 0, pairings = 0, revoked = false;
try {
  fixture = await launchVerificationServer(process.env);
  preview = await mountPreview(fixture, { entry: "/scripts/testing/host-setup-preview.tsx", route: "/__host.html", title: "Host setup verification", extraRoutes: [{
    path: /^\/api\/computers\/hosts\/fixture-host\/(setup|node)(?:\/(check|install|pair|revoke))?$/,
    handler: async (req, res, match) => {
      const action = match![2], area = match![1];
      res.setHeader("content-type", "application/json");
      let payload;
      if (area === "setup" && !action) payload = { plan: { digest: "a".repeat(64), user: "deploy", changes: ["安装 Docker、Python 3 和 OpenSSH", "启用服务并授予 Docker 管理权限"], requiresPasswordlessSudo: true }, busy: false };
      else if (action === "install" || action === "check") {
        if (action === "install") {
          let body = ""; for await (const chunk of req) body += chunk;
          assert.equal(JSON.parse(body).digest, "a".repeat(64)); installs++;
        }
        payload = { report: { dockerInstalled: installs > 0, dockerAccessible: installs > 0, architecture: "x86_64", freeBytes: 10 * 1024 ** 3 } };
      } else if (action === "pair") { pairings++; payload = { code: "b".repeat(43), expiresAt: Date.now() + 600000 }; }
      else if (action === "revoke") { revoked = true; payload = { revoked: true }; }
      else payload = { paired: false, online: false, lastSeen: null, publicUrl: "https://fixture.invalid" };
      res.end(JSON.stringify({ hostId: "fixture-host", ...payload }));
    },
  }] });
  const tools = await ensureUiBrowser(process.env);
  browser = { binary: tools.binary, env: sessionEnv({ home, session: `host-${process.pid}`, chrome: tools.chrome }) };
  const command = (...args: string[]) => agentBrowser(browser!.binary, browser!.env, args);
  const click = (label: string) => command("eval", `[...document.querySelectorAll('button')].find(node=>node.textContent===${JSON.stringify(label)}).click()`);
  await command("open", preview.previewUrl);
  await command("wait", "--fn", "document.querySelector('button') !== null");
  await click("检查与安装环境");
  await command("wait", "--fn", "document.querySelector('input[type=checkbox]') !== null");
  assert.equal((await command("eval", "[...document.querySelectorAll('button')].find(node=>node.textContent==='安装并检查').disabled")).result, true);
  assert.equal(installs, 0);
  await click("只检查环境");
  await command("wait", "--fn", "document.body.innerText.includes('尚未安装 Docker')");
  await command("click", "input[type=checkbox]"); await click("安装并检查");
  await command("wait", "--fn", "document.body.innerText.includes('Docker 已可用')"); assert.equal(installs, 1);
  await click("节点配对");
  await command("wait", "--fn", "document.body.innerText.includes('生成一次性配对码')");
  await click("生成一次性配对码");
  await command("wait", "--fn", "[...document.querySelectorAll('button')].some(node=>node.textContent==='撤销节点连接与配对码'&&!node.disabled)");
  await click("撤销节点连接与配对码");
  await command("wait", "--fn", "![...document.querySelectorAll('button')].some(node=>node.textContent==='撤销节点连接与配对码')");
  assert.equal(pairings, 1); assert.equal(revoked, true);
  const evidence = process.env.EAC_UI_EVIDENCE_DIR ?? join(process.cwd(), ".omb-scratch/verify-evidence/owned-cloud");
  mkdirSync(evidence, { recursive: true });
  await command("screenshot", join(evidence, "host-setup-desktop.png"));
  await command("set", "viewport", "390", "844");
  assert.equal((await command("eval", "document.documentElement.scrollWidth <= window.innerWidth")).result, true);
  await command("screenshot", join(evidence, "host-setup-phone.png"));
  console.log(JSON.stringify({ ok: true, syntheticInstallation: true, installs, pairings, revoked, evidence, logPath: fixture.info.logPath }));
} finally {
  if (browser) await agentBrowser(browser.binary, browser.env, ["close"]).catch(() => {});
  await preview?.close(); await fixture?.close(); rmSync(home, { recursive: true, force: true });
}
