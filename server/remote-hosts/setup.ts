import { createHash } from "node:crypto";
import { ownedHostAsset } from "./assets.ts";
import { resolveManagedIdentity } from "./identity-files.ts";
import { DATA_DIR } from "../config.ts";
import type { EnvironmentRecord } from "../../core/environments/types.ts";
import { targetOf } from "../../core/environments/connect.ts";
import { defaultSshRunner, sshCommandPlan, type SshRunner } from "../../core/environments/ssh.ts";

function setupScript(): string {
  return ownedHostAsset("setup.sh");
}

function planFor(record: EnvironmentRecord, script: string) {
  if (record.kind === "local" || record.user === "root" || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(record.user)) throw new Error("Setup requires an existing non-root SSH user");
  const identityFile = record.identityFileRef ? resolveManagedIdentity(DATA_DIR, record.identityFileRef) : null;
  const target = JSON.stringify([record.id, record.host, record.port, record.user, record.knownHostsFile, record.hostKeyFingerprint, record.identityFileRef ?? null, identityFile]);
  return { digest: createHash("sha256").update(target).update(script).digest("hex"), user: record.user,
    changes: ["安装缺少的 Docker、Python 3 和 OpenSSH", "启用 Docker 和 SSH 服务", `将 ${record.user} 加入 Docker 用户组`],
    requiresPasswordlessSudo: true };
}

export function ownedHostSetupPlan(record: EnvironmentRecord) { return planFor(record, setupScript()); }

export async function checkOwnedHost(record: EnvironmentRecord, runner: SshRunner = defaultSshRunner) {
  ownedHostSetupPlan(record);
  const result = await runner({ plan: sshCommandPlan(targetOf(record, reference => resolveManagedIdentity(DATA_DIR, reference)), ["sh", "-s", "--", "--check"]), stdin: setupScript(), timeoutMs: 30_000 });
  if (result.code !== 0 && result.code !== 1) throw new Error(`Host check failed: ${result.stderr.slice(-2000)}`);
  let report;
  try { report = JSON.parse(result.stdout); } catch { throw new Error(result.stderr.trim() || "Host did not return its setup report"); }
  if (report?.os !== "Linux" || typeof report.architecture !== "string" || typeof report.dockerInstalled !== "boolean" || typeof report.dockerAccessible !== "boolean" || !Number.isSafeInteger(report.freeBytes) || report.freeBytes < 0) throw new Error("Invalid Linux host setup report");
  return { os: report.os as "Linux", architecture: report.architecture as string, dockerInstalled: report.dockerInstalled as boolean, dockerAccessible: report.dockerAccessible as boolean, freeBytes: report.freeBytes as number };
}

export async function installOwnedHost(record: EnvironmentRecord, confirmedDigest: string, runner: SshRunner = defaultSshRunner) {
  const script = setupScript();
  const plan = planFor(record, script);
  if (confirmedDigest !== plan.digest) throw new Error("Review and confirm the current installation plan");
  const result = await runner({ plan: sshCommandPlan(targetOf(record, reference => resolveManagedIdentity(DATA_DIR, reference)), ["sudo", "-n", "sh", "-s", "--", "--install", record.user]), stdin: script, timeoutMs: 15 * 60_000 });
  if (result.code !== 0) throw new Error(`Host installation failed: ${result.stderr.slice(-2000)}`);
  return checkOwnedHost(record, runner);
}
