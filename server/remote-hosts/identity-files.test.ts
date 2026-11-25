import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { resolveManagedIdentity } from "./identity-files.ts";
it.skipIf(process.platform === "win32")("resolves private owned key references and refuses permission drift", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-identity-"));
  try {
    mkdirSync(join(dir, "ssh"), { mode: 0o700 });
    const key = join(dir, "fixture-key"); writeFileSync(key, "synthetic private key", { mode: 0o600 });
    const registry = join(dir, "ssh", "identity-files.json");
    writeFileSync(registry, JSON.stringify({ version: 1, identities: { "credential:fixture": key } }), { mode: 0o600 });
    expect(resolveManagedIdentity(dir, "credential:fixture")).toBe(key);
    expect(() => resolveManagedIdentity(dir, "missing")).toThrow("no valid");
    chmodSync(key, 0o644);
    expect(() => resolveManagedIdentity(dir, "credential:fixture")).toThrow("group/other");
    chmodSync(key, 0o600); chmodSync(registry, 0o644);
    expect(() => resolveManagedIdentity(dir, "credential:fixture")).toThrow("group/other");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it.skipIf(process.platform === "win32")("rejects symbolic links instead of following a replaced key", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-identity-link-"));
  try {
    mkdirSync(join(dir, "ssh"), { mode: 0o700 });
    const key = join(dir, "target"), link = join(dir, "link"); writeFileSync(key, "synthetic", { mode: 0o600 }); symlinkSync(key, link);
    writeFileSync(join(dir, "ssh", "identity-files.json"), JSON.stringify({ version: 1, identities: { key: link } }), { mode: 0o600 });
    expect(() => resolveManagedIdentity(dir, "key")).toThrow("regular private");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
