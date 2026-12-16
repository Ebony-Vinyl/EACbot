import type { EnvironmentRecord } from "../environments/types.ts";

export function localCodex(homeDir: string): EnvironmentRecord {
  const now = "2026-01-01T00:00:00Z";
  return {
    id: "local", kind: "local", label: "Local", host: "", port: 0, user: "fixture",
    knownHostsFile: "", hostKeyFingerprint: "", identityFileRef: null,
    status: "online", lastSeen: now, createdAt: now, updatedAt: now, revision: 1,
    capabilities: { os: null, arch: null, shell: null, homeDir, diskFreeBytes: null, nonRoot: true },
    tools: [{ name: "codex", status: "installed", path: null, version: null }],
  };
}
