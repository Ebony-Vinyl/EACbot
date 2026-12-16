import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

const mac = process.platform === "darwin";
assert(mac || process.platform === "win32");
const source = realpathSync(process.argv[2]);
const root = realpathSync(mac ? "/tmp" : process.env.RUNNER_TEMP || tmpdir());
const outside = relative(process.cwd(), root);
assert(isAbsolute(outside) || outside.split(sep)[0] === "..", "Use a temporary directory outside the checkout");
const work = mkdtempSync(join(root, "desktop-"));
try {
  const fromBundle = relative(source, work);
  assert(isAbsolute(fromBundle) || fromBundle.split(sep)[0] === "..");
  const bundle = join(work, mac ? "EACbot.app" : "app");
  if (mac) execFileSync("/usr/bin/ditto", [source, bundle]);
  else cpSync(source, bundle, { recursive: true });
  const exe = join(bundle, mac ? "Contents/MacOS/EACbot" : "EACbot.exe");
  const home = join(work, "home"), profile = join(home, "profile");
  mkdirSync(profile, { recursive: true });
  const env = {
    HOME: home, CFFIXED_USER_HOME: home, USERPROFILE: home, APPDATA: join(home, "Roaming"),
    TMPDIR: home, TEMP: home, TMP: home, EAC_USER_DATA: profile,
    ELECTRON_DISABLE_DEFAULT_ERROR_DIALOGS: "1", ELECTRON_ENABLE_LOGGING: "1",
    LOCALAPPDATA: join(home, "Local"), EAC_DATA_DIR: join(home, "data"),
    EAC_SMOKE_TEST: "1", EAC_SMOKE_DESKTOP: "1",
  };
  for (const key of ["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "LANG", "USER", "USERNAME"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const child = spawn(exe, ["--user-data-dir=" + profile, "--use-mock-keychain", "--disable-error-dialogs", "--disable-background-networking"], { cwd: work, env, stdio: "inherit" });
  const timer = setTimeout(() => child.kill("SIGKILL"), 150000);
  try {
    const [code, signal] = await once(child, "exit");
    assert.equal(code, 0, "Desktop failed to exit normally: " + (signal ?? code));
  } finally {
    clearTimeout(timer);
  }
  const ready = JSON.parse(readFileSync(join(profile, "smoke-ready.json"), "utf8"));
  assert.equal(ready.arch, process.arch);
  assert.equal(ready.title, "EACbot");
  assert(Number.isInteger(ready.pid) && ready.pid > 0);
  console.log("Desktop visible, bundled server verified, normal exit", ready);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
