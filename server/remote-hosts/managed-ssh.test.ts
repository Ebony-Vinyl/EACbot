import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { synchronizeManagedSsh } from "./managed-ssh.ts";
it("writes an empty configuration when no managed hosts exist", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-managed-ssh-"));
  try {
    expect(synchronizeManagedSsh(dir)).toEqual([]);
    expect(readFileSync(join(dir, "ssh", "managed-hosts.conf"), "utf8")).toBe("");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it("removes stale generated aliases when the authoritative store is corrupt", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-managed-ssh-"));
  try {
    mkdirSync(join(dir, "task-core")); mkdirSync(join(dir, "ssh"));
    writeFileSync(join(dir, "task-core", "environments.json"), "not-json");
    const file = join(dir, "ssh", "managed-hosts.conf"); writeFileSync(file, "stale");
    expect(() => synchronizeManagedSsh(dir)).toThrow();
    expect(existsSync(file)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
