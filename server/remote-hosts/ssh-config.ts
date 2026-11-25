import type { EnvironmentRecord } from "../../core/environments/types.ts";
import { stableRemoteId } from "./identity.ts";

function quote(value: string): string {
  if (!value || /[\r\n\0]/.test(value)) throw new Error("invalid SSH configuration value");
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function environmentSshAlias(id: string): string {
  return stableRemoteId("eac", id);
}

export function environmentSshConfig(environment: EnvironmentRecord, identityFile: string | null): string {
  if (environment.kind === "local" || !environment.hostKeyFingerprint || !environment.knownHostsFile || !Number.isInteger(environment.port) || environment.port < 1 || environment.port > 65535) throw new Error("SSH environment is not pinned");
  return [
    `Host ${environmentSshAlias(environment.id)}`,
    `  HostName ${quote(environment.host)}`,
    `  Port ${environment.port}`,
    ...(environment.port !== 22 ? [`  HostKeyAlias ${quote(environment.host)}`] : []),
    `  User ${quote(environment.user)}`,
    `  UserKnownHostsFile ${quote(environment.knownHostsFile)}`,
    "  GlobalKnownHostsFile /dev/null",
    "  StrictHostKeyChecking yes",
    "  BatchMode yes",
    "  ForwardAgent no",
    "  ControlMaster no",
    "  ControlPath none",
    ...(identityFile ? [`  IdentityFile ${quote(identityFile)}`, "  IdentitiesOnly yes"] : []),
    "",
  ].join("\n");
}
