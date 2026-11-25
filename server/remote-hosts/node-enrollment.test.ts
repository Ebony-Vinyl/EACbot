import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeEnrollmentStore } from "./node-enrollment.ts";
it("uses codes once, persists only token hashes and revokes old enrollments", () => {
  const directory = mkdtempSync(join(tmpdir(), "eac-node-enroll-"));
  try {
    const file = join(directory, "nodes.json"), host = `vps-${"a".repeat(64)}`, identity = "b".repeat(64);
    const store = new NodeEnrollmentStore(file);
    const code = store.issue(host, identity).code;
    const enrolled = store.redeem(code, () => identity);
    expect(() => store.redeem(code, () => identity)).toThrow("expired");
    expect(readFileSync(file, "utf8")).not.toContain(enrolled.token);
    expect(new NodeEnrollmentStore(file).authenticate(enrolled.nodeId, enrolled.token, () => identity)).toBe(host);
    expect(store.authenticate(enrolled.nodeId, enrolled.token, () => "c".repeat(64))).toBeUndefined();
    const replacement = store.redeem(store.issue(host, identity).code, () => identity);
    expect(store.authenticate(enrolled.nodeId, enrolled.token, () => identity)).toBeUndefined();
    store.revoke(host);
    expect(new NodeEnrollmentStore(file).authenticate(replacement.nodeId, replacement.token, () => identity)).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
it("rejects expired codes and a changed host before persisting a node", () => {
  const directory = mkdtempSync(join(tmpdir(), "eac-node-expire-"));
  try {
    let now = 1000;
    const store = new NodeEnrollmentStore(join(directory, "nodes.json"), () => now);
    const host = `vps-${"a".repeat(64)}`, identity = "b".repeat(64);
    const first = store.issue(host, identity);
    now = first.expiresAt;
    expect(() => store.redeem(first.code, () => identity)).toThrow("expired");
    const second = store.issue(host, identity);
    expect(() => store.redeem(second.code, () => undefined)).toThrow("identity changed");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
