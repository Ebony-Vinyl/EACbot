import { backup, DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync, rmdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const names = ["missions.db", "eac.db"] as const;
const busy = "任务服务仍被另一个进程占用";
function regular(path: string) {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (s && (!s.isFile() || s.nlink !== 1)) throw Error("数据库路径不安全");
  return Boolean(s);
}
function flush(path: string) {
  const fd = openSync(path, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
async function digest(path: string) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest("hex");
}
function verify(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok")
      throw Error("快照损坏");
  } finally {
    db.close();
  }
}
export async function lockDirectory(directory: string) {
  const root = realpathSync(directory);
  const path = join(root, "core-lock.sqlite");
  regular(path);
  const lock = new DatabaseSync(path);
  chmodSync(path, 0o600);
  for (const wait of [0, 100, 250, 500, 1000]) {
    if (wait) await delay(wait);
    try {
      lock.exec("BEGIN IMMEDIATE");
      break;
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5) throw error;
      if (wait === 1000) {
        lock.close();
        throw Error(busy);
      }
    }
  }
  // Retain the connection until process exit, including during shutdown and recovery.
  process.once("exit", () => lock.close());
  const journal = join(root, "restore.pending");
  if (regular(journal)) throw Error("上次双库恢复未完成，请先核对 " + journal);
  const base = join(root, "core-snapshots");
  if (!lstatSync(base, { throwIfNoEntry: false }))
    mkdirSync(base, { mode: 0o700 });
  if (realpathSync(base) !== base || !lstatSync(base).isDirectory())
    throw Error("快照目录无效");
  chmodSync(base, 0o700);
  function checkSources() {
    for (const n of names)
      for (const ext of ["", "-wal", "-shm", "-journal"])
        regular(join(root, n + ext));
  }
  checkSources();
  // Only callable before opening either business database, while no service can write.
  async function snapshot(version: string) {
    if (!/^[\w.-]+$/.test(version)) throw Error("无效版本");
    const id = Date.now() + "-" + randomUUID();
    const dir = join(base, id);
    mkdirSync(dir, { mode: 0o700 });
    const files: Record<string, string | null> = {};
    for (const n of names) {
      const source = join(root, n),
        out = join(dir, n);
      if (!regular(source)) {
        files[n] = null;
        continue;
      }
      const db = new DatabaseSync(source, { readOnly: true });
      try {
        await backup(db, out);
      } finally {
        db.close();
      }
      chmodSync(out, 0o600);
      flush(out);
      verify(out);
      files[n] = await digest(out);
    }
    const manifest = join(dir, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ id, version, files }), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    const old = readdirSync(base)
      .filter((x) => /^\d{13}-[a-f0-9-]{36}$/.test(x) && x !== id)
      .sort()
      .reverse();
    let retained = 0;
    for (const entry of old) {
      const folder = join(base, entry);
      if (!lstatSync(folder).isDirectory()) continue;
      if (!readdirSync(folder).length) { rmdirSync(folder); continue; }
      if (!regular(join(folder, "manifest.json"))) continue;
      if (++retained < 5) continue;
      const sidecars = names.flatMap(name => [name + "-wal", name + "-shm"]);
      if (sidecars.some(name => {
        const path = join(folder, name);
        return regular(path) && name.endsWith("-wal") && lstatSync(path).size !== 0;
      })) continue;
      for (const name of [...sidecars, ...names, "manifest.json"]) {
        const target = join(folder, name);
        if (regular(target)) unlinkSync(target);
      }
      if (!readdirSync(folder).length) rmdirSync(folder);
    }
    return id;
  }
  async function restore(id: string) {
    if (!/^\d{13}-[a-f0-9-]{36}$/.test(id)) throw Error("快照编号无效");
    const dir = join(base, id),
      manifest = join(dir, "manifest.json");
    if (realpathSync(dir) !== dir || !regular(manifest))
      throw Error("快照不存在");
    const data = JSON.parse(readFileSync(manifest, "utf8"));
    if (data.id !== id || !data.version) throw Error("快照代次不一致");
    const quarantine = join(root, "quarantine-" + randomUUID());
    mkdirSync(quarantine, { mode: 0o700 });
    for (const n of names) {
      const src = join(dir, n),
        temp = join(quarantine, "restore-" + n);
      if (data.files[n] === null) continue;
      if (!regular(src)) throw Error("快照文件缺失");
      copyFileSync(src, temp, constants.COPYFILE_EXCL);
      chmodSync(temp, 0o600);
      flush(temp);
      if ((await digest(temp)) !== data.files[n]) throw Error("快照摘要不一致");
      verify(temp);
    }
    checkSources();
    writeFileSync(journal, JSON.stringify({ id, quarantine }), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    for (const n of names)
      for (const ext of ["", "-wal", "-shm", "-journal"]) {
        const file = join(root, n + ext);
        if (regular(file)) renameSync(file, join(quarantine, n + ext));
      }
    for (const n of names)
      if (data.files[n] !== null)
        renameSync(join(quarantine, "restore-" + n), join(root, n));
    renameSync(journal, join(quarantine, "restore.completed"));
  }
  return { snapshot, restore };
}
