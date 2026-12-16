import { takeoverPreflight } from "../../packages/core-gateway/takeover.ts";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { lockDirectory } from "./directory-guard.ts";
import { deviceVisible } from "../identity/device-visible.ts";

const MIN_READER_VERSION = "0.2.1-core.4";
let handles: Map<string, DatabaseSync> | undefined;
let finish: (() => void) | undefined;
export function trialDatabase(path: string) {
  const db = new DatabaseSync(path);
  handles?.set(realpathSync(path), db);
  return db;
}
export function passTrial() {
  finish?.();
}

function order(v: string) {
  const parts = /^(\d+)\.(\d+)\.(\d+)-core\.(\d+)$/.exec(v);
  if (!parts) throw Error("无法识别数据库版本，请升级应用");
  return parts.slice(1).map(Number);
}
function newer(a: string, b: string) {
  const right = order(b);
  for (const [i, x] of order(a).entries())
    if (x !== right[i]) return x > right[i]!;
  return false;
}
function inspect(file: string, current: string) {
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (
      !db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='core_format'",
        )
        .get()
    )
      return "0.2.1-core.2";
    const row = db
      .prepare("SELECT min_reader_version,writer FROM core_format WHERE id=1")
      .get();
    if (!row || newer(String(row.min_reader_version), current))
      throw Error("数据库需要更高版本的 core，请升级或使用与旧版本匹配的快照");
    return String(row.writer);
  } finally {
    db.close();
  }
}
export async function startup(
  root: string,
  guard: Awaited<ReturnType<typeof lockDirectory>>,
  version: string,
  run: () => Promise<void>,
) {
  const pending = join(root, "trial.pending"),
    safe = join(root, "trial.readonly");
  if (existsSync(safe) || existsSync(pending)) {
    const data = JSON.parse(
      readFileSync(existsSync(safe) ? safe : pending, "utf8"),
    );
    throw Error(
      "安全只读模式，已停止写入。请核对迁移状态，手动安装 " +
        data.previous +
        " 并使用快照 " +
        data.id +
        "。恢复会丢弃快照后数据（含私人检查）",
    );
  }
  takeoverPreflight(root);
  const files = ["missions.db", "eac.db"].map((n) =>
    join(realpathSync(root), n),
  );
  const versions = files.map((f) => inspect(f, version));
  const previous = versions.find((v) => v !== null) ?? version;
  if (versions.some((v) => v !== null && v !== previous))
    throw Error("数据库需要更高版本或同一代的双库快照，请核对后恢复");
  const last = join(root, "trial.completed");
  const takeover = process.env.EAC_CORE_TAKEOVER === "1";
  const upgrade =
    versions.some((v) => v !== version) ||
    (takeover &&
      (!existsSync(last) ||
        JSON.parse(readFileSync(last, "utf8")).takeover !== true));
  const id = upgrade ? await guard.snapshot(previous) : null;
  if (id)
    writeFileSync(pending, JSON.stringify({ id, previous, takeover }), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  handles = new Map();
  let checking = false;
  finish = () => {
    checking = true;
    if (
      deviceVisible(
        { privateCheck: true },
        { range: "all", approve: true },
        () => true,
      ) ||
      deviceVisible({}, { range: "none", approve: false }, () => true) ||
      !deviceVisible({}, { range: "all", approve: false }, () => false)
    )
      throw Error("设备隔离检查失败");
    for (const [i, path] of files.entries()) {
      checking = true;
      const db = handles?.get(path);
      if (!db || db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok")
        throw Error("数据库自检失败");
      for (const table of i === 0
        ? ["missions", "runs", "private_checks", "commands", "workspaces"]
        : ["bot_profiles", "bot_souls"]) {
        db.prepare("SELECT 1 FROM " + table + " LIMIT 1").get();
        db.exec("DELETE FROM " + table + " WHERE 0");
      }
      checking = false;
      db.exec(
        "CREATE TABLE IF NOT EXISTS core_format(id INTEGER PRIMARY KEY CHECK(id=1),min_reader_version TEXT NOT NULL,writer TEXT NOT NULL)",
      );
      db.prepare("INSERT OR REPLACE INTO core_format VALUES(1,?,?)").run(
        MIN_READER_VERSION,
        version,
      );
    }
    if (id) renameSync(pending, last);
    else if (!takeover && existsSync(last))
      renameSync(last, join(root, "trial.disabled"));
    finish = undefined;
    handles = undefined;
  };
  try {
    await run();
  } catch (error) {
    if (!handles || (!checking && !id)) throw error;
    if (!id) {
      writeFileSync(
        safe,
        JSON.stringify({ previous, id: "请选取匹配的已有快照" }),
        { flag: "wx", mode: 0o600, flush: true },
      );
      throw Error("安全只读模式，启动自检失败，数据已保留。请核对备份后再启动");
    }
    for (const db of handles.values()) if (db.isOpen) db.close();
    await guard.restore(id);
    renameSync(pending, safe);
    throw Error(
      "迁移或自检失败，已恢复快照并进入安全只读模式。手动安装 " +
        previous +
        "，使用快照 " +
        id +
        "。恢复将丢弃快照之后的新数据（包括私人检查）",
    );
  }
}
