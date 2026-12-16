import { join, dirname } from "node:path";
import { inTransaction, type Database } from "../missions/db.ts";
import { Shadow } from "./shadow.ts";
import { preview, restore, recover, recoveryPreview } from "./rollback.ts";

type Row = { run: string; workspace: string; root: string; state: string; overlap: number; undone: number };
const ended = "('completed','failed','cancelled')";
export class Snapshots {
  private readonly db: Database;
  private readonly storage: string;
  private scheduled = false;
  private closed = false;
  constructor(db: Database, path: string) {
    this.db = db;
    this.storage = join(dirname(path), "turn-snapshots");
    db.exec(`CREATE TABLE IF NOT EXISTS snapshot_outbox(
      run TEXT PRIMARY KEY, workspace TEXT NOT NULL, root TEXT NOT NULL,
      state TEXT NOT NULL, overlap INTEGER DEFAULT 0, undone INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS snapshot_write_state(run TEXT PRIMARY KEY, pending INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS snapshot_state ON snapshot_outbox(state);
      CREATE TRIGGER IF NOT EXISTS finish_snapshot AFTER UPDATE OF status ON runs
      WHEN NEW.status IN ${ended} BEGIN
        UPDATE snapshot_outbox SET state = CASE WHEN state='running' THEN 'pending' ELSE 'missing' END
          WHERE run=NEW.id AND state IN ('running','starting');
      END;
      UPDATE snapshot_outbox SET state='missing' WHERE state IN ('pending','starting','running','capturing');`);
  }

  private interrupted(row: Row, shadow: Shadow) {
    const write = this.db.prepare("SELECT pending FROM snapshot_write_state WHERE run=?").get(row.run);
    if (write) return !!write.pending;
    return !row.undone && shadow.has(row.run,"backup") && !shadow.has(row.run,"undo-backup");
  }

  close() { this.closed = true; }

  private shadow(row: Row) {
    const ws = this.db.prepare("SELECT directory FROM workspaces WHERE id=?").get(row.workspace);
    if (ws?.directory !== row.root) throw Error("工作区目录已变更");
    return new Shadow(this.storage, row.workspace, row.root);
  }

  async begin(run: string, workspace: string, root: string) {
    const db = this.db;
    const result = db.prepare("INSERT OR IGNORE INTO snapshot_outbox(run,workspace,root,state) VALUES (?,?,?,'starting')").run(run, workspace, root);
    if (!result.changes) return;
    const overlap = db.prepare(`UPDATE snapshot_outbox SET overlap=1 WHERE root=? AND run<>?
      AND (state IN ('starting','running','pending','capturing') OR run IN (SELECT id FROM runs WHERE status NOT IN ${ended}))`).run(root, run);
    if (overlap.changes) db.prepare("UPDATE snapshot_outbox SET overlap=1 WHERE run=?").run(run);
    let state = "running";
    try {
      await new Shadow(this.storage, workspace, root).capture(run, "before");
    } catch { state = "missing"; }
    if (!this.closed) db.prepare("UPDATE snapshot_outbox SET state=? WHERE run=? AND state='starting'").run(state, run);
  }

  schedule() {
    if (this.closed || this.scheduled || !this.db.prepare("SELECT 1 FROM snapshot_outbox WHERE state='pending' LIMIT 1").get()) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (this.closed) return;
      const rows = this.db.prepare("SELECT * FROM snapshot_outbox WHERE state='pending'").all() as unknown as Row[];
      for (const row of rows) void this.finish(row).catch(() => {});
    });
  }

  private async finish(row: Row) {
    this.db.prepare("UPDATE snapshot_outbox SET state='capturing' WHERE run=?").run(row.run);
    let state = "ready";
    try { await this.shadow(row).capture(row.run, "after"); } catch { state = "missing"; }
    if (this.closed) return;
    this.db.prepare("UPDATE snapshot_outbox SET state=? WHERE run=?").run(state, row.run);
    const expired = this.db.prepare(`SELECT * FROM snapshot_outbox WHERE workspace=? AND state IN ('ready','missing') AND run NOT IN (SELECT id FROM runs WHERE status NOT IN ${ended})
      ORDER BY rowid DESC LIMIT -1 OFFSET 30`).all(row.workspace) as unknown as Row[];
    for (const item of expired) {
      const shadow = this.shadow(item);
      if (this.interrupted(item,shadow)) continue;
      shadow.prune(item.run);
      this.db.prepare("UPDATE snapshot_outbox SET state='expired' WHERE run=?").run(item.run);
    }
  }

  private row(run: string) {
    return this.db.prepare("SELECT * FROM snapshot_outbox WHERE run=?").get(run) as unknown as Row | undefined;
  }

  private active(row: Row) {
    return !!this.db.prepare(`SELECT 1 FROM runs r JOIN threads t ON t.mission_id=r.mission_id JOIN workspaces w ON w.id=t.workspace_id
      WHERE w.directory=? AND r.status NOT IN ${ended} LIMIT 1`).get(row.root);
  }

  images(workspace: string, run: string) {
    const row = this.row(run);
    if (!row || row.workspace !== workspace || row.state !== "ready") throw Error("本回合快照不可用");
    const shadow = this.shadow(row);
    return { before: shadow.read(run, "before"), after: shadow.read(run, "after") };
  }

  view(run: string) {
    const row = this.row(run);
    if (!row || (row.state !== "ready" && row.state !== "missing")) return { state: row?.state ?? "missing" };
    const shadow = this.shadow(row);
    if (row.state === "missing" || !shadow.has(run, "before") || !shadow.has(run, "after")) {
      const available = ["before", "after"].filter(side => shadow.has(run, side)).map(side => ({
        side, names: [...shadow.read(run, side)].filter(([, entry]) => entry.mode >= 0).map(([name]) => name),
      }));
      return { state: "missing", readonly: true, available };
    }
    if (this.interrupted(row,shadow)) {
      return {state:"ready", recovery:true, readonly:!!row.overlap || this.active(row), undo:!!row.undone,
        ...recoveryPreview(shadow,run,!!row.undone)};
    }
    return { state: row.state, readonly: !!row.overlap || this.active(row), undo: !!row.undone,
      ...preview(shadow, run, !!row.undone) };
  }

  apply(run: string, paths: string[], confirmation: string, undo: boolean, recovery = false) {
    const row = this.row(run);
    if (!row || row.state !== "ready" || row.overlap || this.active(row) || !!row.undone !== undo) throw Error("当前快照只读");
    const shadow = this.shadow(row);
    if (this.interrupted(row,shadow) !== recovery) throw Error("请重新检查回退状态");
    if (recovery) {
      recover(shadow,run,undo,paths,confirmation);
      this.db.prepare("INSERT OR REPLACE INTO snapshot_write_state VALUES (?,0)").run(run);
      return {ok:true};
    }
    if (undo && paths.length !== shadow.read(run, "backup").size) throw Error("撤销需要选择上次回退的全部路径");
    restore(shadow, run, paths, confirmation, undo, () => {
      this.db.prepare("INSERT OR REPLACE INTO snapshot_write_state VALUES (?,1)").run(run);
    });
    inTransaction(this.db, () => {
      this.db.prepare("UPDATE snapshot_write_state SET pending=0 WHERE run=?").run(run);
      this.db.prepare("UPDATE snapshot_outbox SET undone=? WHERE run=?").run(undo ? 0 : 1, run);
    });
    return { ok: true };
  }
}
