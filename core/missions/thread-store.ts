import type { Database } from "./db.ts";
import type { MissionLogEntry } from "../../packages/contracts/events.ts";
import { entryFromRow } from "./event-log.ts";
import { text, type Row } from "./rows.ts";

export function attachThread(db: Database, id: string, environment: string, title: string, at: string, target?: string, instance?: string) {
  const workspace = target ?? "default:" + environment;
  if (target === undefined) {
    const project = "unassigned:" + environment;
    db.prepare("INSERT INTO projects(id, environment_id, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING")
      .run(project, environment, at);
    db.prepare("INSERT INTO workspaces(id, project_id, kind, created_at) VALUES (?, ?, 'folder', ?) ON CONFLICT(id) DO NOTHING")
      .run(workspace, project, at);
  }
  db.prepare("INSERT INTO threads(id, mission_id, workspace_id, agent_instance_id, title, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run("mission:" + id, id, workspace, instance ?? null, title, at);
}

export function migrateThreads(db: Database) {
  const missing = db.prepare(`SELECT id, environment_json, title, created_at FROM missions m
    WHERE NOT EXISTS (SELECT 1 FROM threads t WHERE t.mission_id = m.id) ORDER BY created_at`).all() as Row[];
  for (const row of missing) {
    const id = text(row, "id");
    const environment = JSON.parse(text(row, "environment_json")) as { id: string };
    attachThread(db, id, environment.id, text(row, "title"), text(row, "created_at"));
    db.prepare(`INSERT INTO turn_items(thread_id, event_seq, run_id, kind)
      SELECT ?, seq, run_id, type FROM mission_events WHERE mission_id = ?`).run("mission:" + id, id);
  }
}

export function threadItems(db: Database, threadId: string, since = 0, limit = 500): MissionLogEntry[] {
  const rows = db.prepare(`SELECT e.* FROM turn_items i JOIN mission_events e ON e.seq = i.event_seq
    WHERE i.thread_id = ? AND i.event_seq > ? ORDER BY i.event_seq LIMIT ?`).all(threadId, since, limit);
  return (rows as Row[]).map(entryFromRow);
}
