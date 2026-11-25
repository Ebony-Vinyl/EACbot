import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EnvironmentStore } from "../../core/environments/store.ts";
import type { EnvironmentRecord } from "../../core/environments/types.ts";
import { environmentSshConfig, environmentSshAlias } from "./ssh-config.ts";
import { resolveManagedIdentity } from "./identity-files.ts";

export function managedSshEnvironments(dataDir: string): EnvironmentRecord[] {
  const directory = join(dataDir, "task-core");
  if (!existsSync(join(directory, "environments.json"))) return [];
  return EnvironmentStore.open({ dataDir: directory }).list().filter(record => record.kind !== "local");
}

export function synchronizeManagedSsh(dataDir: string): string[] {
  const directory = join(dataDir, "ssh");
  const target = join(directory, "managed-hosts.conf");
  let records: EnvironmentRecord[];
  let text: string;
  try {
    records = managedSshEnvironments(dataDir);
    text = records.map(record => {
      const identity = record.identityFileRef ? resolveManagedIdentity(dataDir, record.identityFileRef) : null;
      return environmentSshConfig(record, identity);
    }).join("\n");
  } catch (error) {
    rmSync(target, { force: true });
    throw error;
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!existsSync(target) || readFileSync(target, "utf8") !== text) {
    const temporary = `${target}.${randomUUID()}.tmp`;
    try { writeFileSync(temporary, text, { mode: 0o600, flag: "wx" }); renameSync(temporary, target); }
    finally { rmSync(temporary, { force: true }); }
  }
  return records.map(record => environmentSshAlias(record.id));
}
