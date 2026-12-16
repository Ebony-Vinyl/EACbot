import {
  lstatSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export function retain(root: string, tasks: DatabaseSync, bots: DatabaseSync) {
  const cutoff = Date.now() - 30 * 86400000;
  const before = new Date(cutoff).toISOString();
  tasks
    .prepare(
      `DELETE FROM effect_outbox WHERE command_id IN (
 SELECT command_id FROM effect_outbox JOIN commands USING(command_id)
 WHERE state='completed' AND julianday(applied_at)<julianday(?) LIMIT 5000)`,
    )
    .run(before);
  tasks
    .prepare(
      `DELETE FROM turn_items WHERE event_seq IN (
 SELECT e.seq FROM mission_events e JOIN turn_items i ON i.event_seq=e.seq
 JOIN threads t ON t.id=i.thread_id AND t.mission_id=e.mission_id
 WHERE julianday(e.at)<julianday(?) LIMIT 10000)`,
    )
    .run(before);
  for (const name of ["empty-workspaces", "bot-homes"]) {
    const base = join(realpathSync(root), name);
    if (
      !lstatSync(base, { throwIfNoEntry: false })?.isDirectory() ||
      realpathSync(base) !== base
    )
      continue;
    const retired = new Set<string>();
    if (name === "empty-workspaces") {
      for (const row of tasks
        .prepare(
          "SELECT id FROM missions WHERE status IN ('succeeded','failed','cancelled') AND active_run_id IS NULL",
        )
        .all())
        for (const key of [String(row.id), "private:"+row.id]) retired.add(createHash("sha256").update(key).digest("hex"));
    }
    for (const id of readdirSync(base)) {
      const path = join(base, id);
      try {
        const stat = lstatSync(path);
        if (
          !stat.isDirectory() ||
          stat.mtimeMs >= cutoff ||
          realpathSync(path) !== path
        )
          continue;
        if (name === "empty-workspaces") {
          if (
            /^[a-f0-9]{64}$/.test(id) &&
            retired.has(id) &&
            !readdirSync(path).length
          )
            rmdirSync(path);
          continue;
        }
        if (
          !/^[a-f0-9-]{36}$/.test(id) ||
          bots
            .prepare(
              "SELECT 1 FROM bot_profiles WHERE id=? UNION ALL SELECT 1 FROM bot_souls WHERE id=? UNION ALL SELECT 1 FROM legacy_archive WHERE id=?",
            )
            .get(id, id, id)
        )
          continue;
        if (
          readdirSync(path).some((item) => {
            const s = lstatSync(join(path, item));
            return item === "MEMORY.md"
              ? !s.isFile() || s.size !== 0 || s.nlink !== 1
              : !["memory", "skills"].includes(item) ||
                  !s.isDirectory() ||
                  readdirSync(join(path, item)).length > 0;
          })
        )
          continue;
        renameSync(
          path,
          join(realpathSync(root), "orphan-" + id + "-" + randomUUID()),
        );
      } catch {
        continue;
      }
    }
  }
}
