import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { confirmDesktop } from "./desktop-smoke.mjs";

test("the packaged desktop must display content from its own server and complete preload IPC", async t => {
  const profile = mkdtempSync(join(tmpdir(), "desktop-ready-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const file = join(profile, "smoke-ready.json");
  const result = { title: "EACbot", health: { app: "eacbot", static: true, pid: 42 } };
  const win = { isVisible: () => true, webContents: { executeJavaScript: async () => true } };
  await assert.rejects(confirmDesktop(win, result, 99, profile), /bundled server/);
  await assert.rejects(confirmDesktop(win, { ...result, health: { ...result.health, static: false } }, 42, profile), /bundled server/);
  let calls = 0;
  win.webContents.executeJavaScript = async () => {
    if (++calls === 2) throw new Error("IPC unavailable");
    return true;
  };
  await assert.rejects(confirmDesktop(win, result, 42, profile), /IPC unavailable/);
  assert.equal(existsSync(file), false);
  await confirmDesktop(win, result, 42, profile);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { pid: 42, title: "EACbot", arch: process.arch });
});
