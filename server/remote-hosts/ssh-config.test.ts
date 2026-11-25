import { expect, it } from "vitest";
import type { EnvironmentRecord } from "../../core/environments/types.ts";
import { environmentSshConfig } from "./ssh-config.ts";
const record = { id: "a", host: "example.test", user: "deploy", port: 22, hostKeyFingerprint: "pinned", knownHostsFile: "/tmp/test known-hosts", kind: "ssh" } as EnvironmentRecord;
it("keeps the existing host-key pin and quotes credential paths", () => {
  const text = environmentSshConfig(record, "/tmp/key with spaces");
  expect(text).toContain('UserKnownHostsFile "/tmp/test known-hosts"');
  expect(text).toContain("StrictHostKeyChecking yes");
  expect(text).toContain('IdentityFile "/tmp/key with spaces"');
});
it("refuses config-line injection", () => {
  expect(() => environmentSshConfig({ ...record, host: "host\nProxyCommand evil" }, null)).toThrow();
  expect(() => environmentSshConfig(record, "key\nProxyCommand evil")).toThrow();
});
it("uses the pinned hostname lookup for a nonstandard SSH port", () => {
  expect(environmentSshConfig({ ...record, port: 2222 }, null)).toContain('HostKeyAlias "example.test"');
});
