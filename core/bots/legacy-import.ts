import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { readJsonBody } from "../http/body.ts";
import { ApiError } from "../http/errors.ts";
import type { Router } from "../http/router.ts";
import {
  requireObject,
  requireString,
  rejectUnknownFields,
} from "../http/validate.ts";
import { inTransaction } from "../missions/db.ts";
import type { BotHomes } from "./home.ts";
import { scanOffline } from "./scan-client.ts";
import { invalid, sha, type Entry } from "./legacy-source.ts";

function folder(parent: string, name: string) {
  const p = join(parent, name);
  if (!lstatSync(p, { throwIfNoEntry: false })) mkdirSync(p, { mode: 0o700 });
  if (!lstatSync(p).isDirectory() || realpathSync(p) !== p)
    invalid("归档目录不可用");
  return p;
}
export function registerLegacy(router: Router, bots: BotHomes) {
  const db = bots.db;
  db.exec(`CREATE TABLE IF NOT EXISTS legacy_archive(
 kind TEXT NOT NULL,old_id TEXT NOT NULL,id TEXT NOT NULL UNIQUE,owner TEXT NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,
 PRIMARY KEY(kind,old_id));
 CREATE INDEX IF NOT EXISTS archive_owner ON legacy_archive(kind,owner)`);
  db.exec(`CREATE TABLE IF NOT EXISTS archive_versions(
    bot TEXT PRIMARY KEY,first TEXT NOT NULL,latest TEXT NOT NULL);
    INSERT OR IGNORE INTO archive_versions SELECT id,payload,payload FROM legacy_archive WHERE kind='bot';`);
  const base = "/api/v1/legacy";
  async function prepare(source: string) {
    const { entries, issues, active } = await scanOffline(source, bots.dataRoot);
    const counts: Record<string, number> = {
      bot: 0,
      group: 0,
      thread: 0,
      message: 0,
      memory: 0,
      automation: 0,
      mirror: 0,
      assignment: 0,
    };
    const added = { ...counts };
    const prior = db.prepare(
      "SELECT id,digest,payload,owner FROM legacy_archive WHERE kind=? AND old_id=?",
    );
    const rows = entries.map((e) => {
      const old = prior.get(e.kind, e.key);
      if (old && typeof old.id === "string" && !/^[a-f0-9-]{36}$/.test(old.id))
        invalid("档案编号异常");
      const payload = JSON.stringify(e.value);
      const digest = sha(payload);
      counts[e.kind] = (counts[e.kind] ?? 0) + 1;
      if (!old) added[e.kind] = (added[e.kind] ?? 0) + 1;
      if (old && e.key.startsWith("private:") && old.digest !== digest)
        invalid("同一成员归档条目发生变化，请在独立个人库中导入");
      if (old && old.owner !== e.owner) invalid("旧编号归属冲突：" + e.key);
      let update = false;
      if (old && old.digest !== digest) {
        if (e.kind === "bot") {
          const before = JSON.parse(String(old.payload));
          if (JSON.stringify(before.mcp) !== JSON.stringify(e.value.mcp)) {
            issues.push(e.key + " MCP 名单或配置摘要变化，原绑定不变");
            update = true;
          }
          if (JSON.stringify({ ...before, mcp: e.value.mcp }) !== payload)
            issues.push(e.key + " 档案变化，保留首次导入的权限、开关和人格");
        } else issues.push(e.kind + " " + e.key + " 内容变化，保留已归档版本");
      }
      return { e, old, payload, digest, update };
    });
    const proof = sha(
      JSON.stringify([
        source,
        rows.map((x) => [
          x.e.kind,
          x.e.key,
          x.e.owner,
          x.digest,
          x.old?.digest,
        ]),
        issues,
        active,
      ]),
    );
    return { rows, report: { counts, added, issues, active, proof } };
  }
  function copy(e: Entry, id: string, owner: string) {
    if (!e.bytes) return;
    const dest = folder(
      folder(bots.dataRoot, e.kind === "mirror" ? "soul-mirrors" : "bot-homes"),
      owner,
    );
    const parts = String(e.value.path).split("/");
    const file = parts.pop()!;
    let dir = dest;
    for (const part of parts) dir = folder(dir, part);
    const path = join(dir, file);
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) writeFileSync(path, e.bytes, { flag: "wx", mode: 0o600 });
    else if (!st.isFile() || st.nlink !== 1 || realpathSync(path) !== path)
      invalid("目标记忆路径异常 " + id);
    if (sha(readFileSync(path)) !== e.value.digest)
      invalid("副本校验失败，未覆盖原文件 " + id);
  }
  router.post(base, "owner", async (ctx) => {
    const input = requireObject(await readJsonBody(ctx.req));
    rejectUnknownFields(input, ["source", "proof", "interrupt", "copy"]);
    if (input.copy !== true) invalid("仅能导入已离线的副本");
    const source = requireString(input, "source", { maxLength: 4096 });
    try {
      const { rows, report } = await prepare(source);
      if (input.proof === undefined) return { status: 200, body: report };
      if (input.proof !== report.proof) invalid("来源或目标已变化，请重新预检");
      if (report.active.length && input.interrupt !== true)
        invalid("存在未结束任务，请先在旧版处理或明确选择中断导入");
      inTransaction(db, () => {
        const map = new Map<string, string>();
        const mirrors = new Set(
          rows
            .filter((row) => row.e.kind === "mirror")
            .map((row) => row.e.owner),
        );
        for (const { e, old, payload, digest, update } of rows) {
          const id = old ? String(old.id) : randomUUID();
          if (e.kind === "bot") {
            map.set(e.owner, id);
            db.prepare("INSERT INTO archive_versions VALUES(?,?,?) ON CONFLICT(bot) DO UPDATE SET latest=excluded.latest").run(id,payload,payload);
            if (!old) {
              folder(folder(bots.dataRoot, "bot-homes"), id);
              db.prepare(
                "INSERT INTO bot_souls(id,soul,soulHash) VALUES(?,?,?)",
              ).run(id, String(e.value.soul), String(e.value.soulHash));
              if (!mirrors.has(e.owner)) {
                const bytes = Buffer.from(String(e.value.soul));
                copy(
                  {
                    kind: "mirror",
                    key: e.key,
                    owner: e.owner,
                    value: { path: "SOUL.md", digest: sha(bytes) },
                    bytes,
                  },
                  e.key,
                  id,
                );
              }
              if (e.value.overlap)
                folder(folder(bots.dataRoot, "empty-workspaces"), sha(id));
            }
          }
          if (old) {
            if (update) {
              const next = JSON.stringify({
                ...JSON.parse(String(old.payload)),
                mcp: e.value.mcp,
              });
              db.prepare(
                "UPDATE legacy_archive SET payload=?,digest=? WHERE id=?",
              ).run(next, sha(next), id);
            }
            continue;
          }
          db.prepare("INSERT INTO legacy_archive VALUES(?,?,?,?,?,?)").run(
            e.kind,
            e.key,
            id,
            e.owner,
            payload,
            digest,
          );
        }
        for (const { e, old } of rows) {
          if (old || !e.bytes) continue;
          const owner = map.get(e.owner);
          if (!owner) invalid("文件归属无效");
          copy(e, e.key, owner);
        }
      });
      const totals = Object.fromEntries(
        db
          .prepare(
            "SELECT kind,count(*) AS n FROM legacy_archive GROUP BY kind",
          )
          .all()
          .map((row) => [row.kind, row.n]),
      );
      return { status: 200, body: { ...report, totals, committed: true } };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      invalid("无法读取或校验副本，请核对文件格式、权限与数据库完整性");
    }
  });
  router.get(base, "owner", (ctx) => {
    const file = ctx.query.get("privateFile");
    if(file){
      const row=db.prepare("SELECT payload FROM legacy_archive WHERE kind='privateFile' AND id=?").get(file);
      if(!row)invalid("没有这个归档文件");
      const {name,digest,data}=JSON.parse(String(row.payload));
      return {status:200,body:{name,digest,data}};
    }
    const thread = ctx.query.get("thread");
    if (thread) {
      const found = db
        .prepare(
          "SELECT old_id FROM legacy_archive WHERE kind='thread' AND id=?",
        )
        .get(thread);
      if (!found) invalid("找不到归档会话");
      const page = Number(ctx.query.get("page") ?? 0);
      if (!Number.isSafeInteger(page) || page < 0) invalid("页码无效");
      const messages = db
        .prepare(
          "SELECT id,payload FROM legacy_archive WHERE kind='message' AND owner=? ORDER BY rowid LIMIT 101 OFFSET ?",
        )
        .all(found.old_id!, page * 100);
      return {
        status: 200,
        body: {
          more: messages.length > 100,
          messages: messages.slice(0, 100).map((row) => {
            const m = JSON.parse(String(row.payload));
            return {
              id: row.id,
              role: String(m.role ?? ""),
              text:
                typeof m.text === "string"
                  ? m.text
                  : "[" + String(m.kind ?? "历史消息") + "]",
            };
          }),
        },
      };
    }
    const rows = db
      .prepare(
        "SELECT id,kind,old_id,owner,CASE WHEN kind='privateFile' THEN json_remove(payload,'$.data') ELSE payload END AS payload,CASE WHEN kind='privateFile' THEN json_type(payload,'$.data') END AS stored FROM legacy_archive WHERE kind IN ('privateAbout','private','privateFile','bot','group','thread','assignment','automation') ORDER BY rowid",
      )
      .all();
    return {
      status: 200,
      body: {
        archive: rows.map((row) => {
          const v = JSON.parse(String(row.payload));
          return {
            id: row.id,
            old: row.kind==="private" ? v.originalId : row.old_id,
            ...(row.kind==="privateFile"?{digest:v.digest,shared:!row.stored}:{}),
            ...(row.kind==="bot"?{
              active:!!bots.activation(String(row.id)),
              changed:!!db.prepare("SELECT 1 FROM archive_versions WHERE bot=? AND first<>latest").get(row.id!),
            }:{}),
            kind: row.kind,
            owner: row.owner,
            title: String(
              v.name ?? v.title ?? v.definition?.name ?? row.old_id,
            ),
            drift: v.drift === true,
            original: v.overlap ? String(v.cwd) : undefined,
            unsupported: v.unsupported === true,
          };
        }),
      },
    };
  });
}
