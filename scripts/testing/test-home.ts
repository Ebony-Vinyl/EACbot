import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function createTestHome(): string {
  const home = mkdtempSync(join(tmpdir(), "omb-test-home-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.EAC_DATA_DIR;
  delete process.env.HERMES_HOME;
  process.env.EAC_COMPANION_DIR = join(home, ".eacbot-companion");

  Object.defineProperty(globalThis.navigator, "language", { value: "en", configurable: true });
  return home;
}
