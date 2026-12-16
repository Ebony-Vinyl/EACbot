import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function confirmDesktop(win, result, pid, userData) {
  const { health, title } = result;
  if (!pid || health.pid !== pid || health.app !== "eacbot" || health.static !== true || title !== "EACbot") {
    throw new Error("Packaged renderer did not reach its bundled server");
  }
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (win.isVisible() && await win.webContents.executeJavaScript(
      "document.visibilityState === 'visible' && !!document.querySelector('#root .workspace-shell') && !!document.getElementById('root').innerText.trim()",
    )) {
      await win.webContents.executeJavaScript(`
        new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          .then(() => window.ogb.daozaiDesktop.getPrefs())
      `);
      writeFileSync(join(userData, "smoke-ready.json"), JSON.stringify({ pid, title, arch: process.arch }), { flag: "wx" });
      return;
    }
    await delay(100);
  }
  throw new Error("Packaged desktop did not display its first screen");
}
