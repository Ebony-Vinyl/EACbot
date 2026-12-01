import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchVerificationServer, type VerificationServer } from "./control-omb.ts";
import { mountPreview, type MountedPreview } from "./testing/preview-fixture.ts";
import { ensureUiBrowser, sessionEnv, agentBrowser } from "./testing/control-omb-ui.ts";
const home = mkdtempSync(join(tmpdir(), "mig-"));
let fixture: VerificationServer | undefined, preview: MountedPreview | undefined;
let browser: { binary: string; env: NodeJS.ProcessEnv } | undefined;
let phase: string | undefined, revision = 1, requests = 0;
let persistent = false;
try {
  fixture = await launchVerificationServer(process.env);
  preview = await mountPreview(fixture, { entry: "/scripts/testing/workspace-migration-preview.tsx", route: "/__migration.html", title: "Migration UI verification", extraRoutes: [{
    path: /^\/api\/computers\/hosts\/fixture-host\/workspaces\/fixture-workspace(?:\/(?:migrate|finish-migration))?$/,
    handler: async (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST") {
        let text = ""; for await (const chunk of req) text += chunk;
        const body = JSON.parse(text);
        if (body.confirmName !== "迁移验收工作区" || body.revision !== revision) { res.statusCode = 409; res.end(JSON.stringify({ error: "stale confirmation" })); return; }
        requests++; phase = req.url?.endsWith("/finish-migration") ? undefined : "complete"; persistent = true; revision++;
        res.end(JSON.stringify({ hostId: "fixture-host", workspaceId: "fixture-workspace", revision, migration: phase ? { phase } : null })); return;
      }
      res.end(JSON.stringify({ hostId: "fixture-host", workspaceId: "fixture-workspace", revision, migration: phase ? { phase } : null, status: { container: "stopped", mounts: persistent ? "workspace" : "none", ready: false, desktopReady: false, problem: null, desktop_error: null } }));
    },
  }] });
  const tools = await ensureUiBrowser(process.env);
  browser = { binary: tools.binary, env: sessionEnv({ home, session: `m-${process.pid}`, chrome: tools.chrome }) };
  const command = (...args: string[]) => agentBrowser(browser!.binary, browser!.env, args);
  await command("open", preview.previewUrl);
  await command("wait", "--fn", "document.querySelector('[aria-label=确认迁移工作区名称]') !== null");
  if ((await command("eval", "[...document.querySelectorAll('button')].find(node=>node.textContent==='迁移工作区').disabled")).result !== true) throw new Error("Migration lacked name confirmation");
  const evidence = process.env.EAC_UI_EVIDENCE_DIR ?? join(process.cwd(), ".omb-scratch/verify-evidence/owned-cloud");
  mkdirSync(evidence, { recursive: true });
  await command("screenshot", join(evidence, "migration-confirm.png"));
  await command("set", "viewport", "390", "844");
  if ((await command("eval", "document.documentElement.scrollWidth <= window.innerWidth")).result !== true) throw new Error("Phone layout overflows");
  await command("screenshot", join(evidence, "migration-phone.png"));
  await command("fill", "input[aria-label='确认迁移工作区名称']", "迁移验收工作区");
  await command("eval", "[...document.querySelectorAll('button')].find(node=>node.textContent==='迁移工作区').click()");
  await command("wait", "--fn", "document.body.innerText.includes('迁移已完成')");
  if (requests !== 1) throw new Error("Unexpected migration request count");
  await command("screenshot", join(evidence, "migration-complete-phone.png"));
  await command("fill", "input[aria-label='确认迁移工作区名称']", "迁移验收工作区");
  await command("eval", "[...document.querySelectorAll('button')].find(node=>node.textContent==='清理迁移副本').click()");
  await command("wait", "--fn", "!document.querySelector('[aria-label=工作区数据迁移]')");
  if (requests !== 2 || phase !== undefined || !persistent) throw new Error("Migration cleanup did not preserve persistent workspace state");
  await command("screenshot", join(evidence, "migration-finalized-phone.png"));
  console.log(JSON.stringify({ ok: true, requests, syntheticMigration: true, evidence, logPath: fixture.info.logPath }));
} finally {
  if (browser) await agentBrowser(browser.binary, browser.env, ["close"]).catch(() => {});
  await preview?.close(); await fixture?.close(); rmSync(home, { recursive: true, force: true });
}
