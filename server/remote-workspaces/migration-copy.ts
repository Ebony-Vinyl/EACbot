import type { VpsCommandRunner } from "../vps-computer.ts";

export const WORKSPACE_COPY_PROGRAM = String.raw`
import hashlib, json, os, shutil, stat, sys
source, target = sys.argv[1:3]
def manifest(root):
    result = {}
    def visit(path, relative):
        info = os.lstat(path)
        mode = info.st_mode
        record = [stat.S_IMODE(mode), info.st_uid, info.st_gid]
        if stat.S_ISLNK(mode):
            record += ['link', os.readlink(path)]
        elif stat.S_ISREG(mode):
            digest = hashlib.sha256()
            with open(path, 'rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            record += ['file', info.st_size, digest.hexdigest()]
        elif stat.S_ISDIR(mode):
            record += ['directory']
            for name in sorted(os.listdir(path)):
                visit(os.path.join(path, name), os.path.join(relative, name))
        else:
            raise ValueError('Workspace contains an unsupported special file')
        result[relative] = record
    visit(root, '')
    return result
if not stat.S_ISDIR(os.lstat(source).st_mode) or not stat.S_ISDIR(os.lstat(target).st_mode):
    raise ValueError('Workspace roots must be real directories')
if os.listdir(target):
    raise ValueError('Migration target is not empty')
before = manifest(source)
shutil.copytree(source, target, symlinks=True, dirs_exist_ok=True)
for relative, record in before.items():
    os.chown(os.path.join(target, relative), record[1], record[2], follow_symlinks=False)
if manifest(target) != before:
    raise ValueError('Copied workspace verification failed')
print(json.dumps(dict(verified=True, entries=len(before))))
`;

/** The caller must verify snapshot ownership and volume ownership before copying. */
export async function copySnapshotToWorkspaceVolume(run: VpsCommandRunner, snapshot: string, volume: string): Promise<void> {
  if (!/^sha256:[a-f0-9]{64}$/.test(snapshot) || !/^eacbot-data-[a-f0-9]{64}$/.test(volume)) throw new Error("Invalid migration storage identity");
  const result = await run([
    "run", "--rm", "--name", `eac-migration-${volume.slice("eacbot-data-".length)}`,
    "--label", `com.eacbot.migration-volume=${volume}`,
    "--network", "none", "--read-only", "--no-healthcheck", "--user", "0", "--cap-drop", "ALL",
    "--cap-add", "CHOWN", "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER",
    "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "256m", "--cpus", "1",
    "--mount", `type=volume,source=${volume},target=/eac-migration,volume-nocopy`,
    "--entrypoint", "python3", snapshot, "-I", "-c", WORKSPACE_COPY_PROGRAM, "/home/cua/workspace", "/eac-migration",
  ], { timeoutMs: 10 * 60_000 });
  const report = JSON.parse(result.stdout);
  if (report?.verified !== true || !Number.isSafeInteger(report.entries) || report.entries < 1) throw new Error("Workspace migration did not verify copied data");
}

export async function stopMigrationCopy(run: VpsCommandRunner, snapshot: string, volume: string): Promise<void> {
  if (!/^sha256:[a-f0-9]{64}$/.test(snapshot) || !/^eacbot-data-[a-f0-9]{64}$/.test(volume)) throw new Error("Invalid migration copy identity");
  const name = `eac-migration-${volume.slice("eacbot-data-".length)}`;
  const missing = (error: unknown, reference: string) => error instanceof Error && /no such (object|container)/i.test(error.message) && error.message.includes(reference);
  let response;
  try { response = await run(["container", "inspect", name]); }
  catch (error) { if (missing(error, name)) return; throw error; }
  const rows = JSON.parse(response.stdout);
  const container = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
  const mount = container?.Mounts?.[0];
  if (!container || !/^[a-f0-9]{64}$/.test(container.Id) || container.Image !== snapshot || container.Config?.Labels?.["com.eacbot.migration-volume"] !== volume ||
    !Array.isArray(container.Mounts) || container.Mounts.length !== 1 || mount?.Type !== "volume" || mount.Name !== volume || mount.Destination !== "/eac-migration") throw new Error("Migration copy container ownership changed");
  try { await run(["rm", "-f", container.Id], { timeoutMs: 30_000 }); }
  catch (error) { if (!missing(error, container.Id)) throw error; }
}
