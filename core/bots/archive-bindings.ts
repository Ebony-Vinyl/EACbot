import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { z } from "zod";
import { requireString, rejectUnknownFields } from "../http/validate.ts";
import { readService } from "./scan-client.ts";
import { sha, invalid } from "./legacy-source.ts";
import type { BotHomes } from "./home.ts";
import { reads } from "./check-access.ts";

const strings = z.record(z.string(), z.string());
const spec = z.union([
  z
    .object({
      type: z.literal("stdio").optional(),
      command: z.string().min(1),
      args: z.array(z.string()).default([]),
      env: strings.default({}),
    })
    .strict(),
  z
    .object({
      type: z.enum(["http", "sse"]),
      url: z
        .string()
        .url()
        .regex(/^https?:\/\//),
      headers: strings.default({}),
    })
    .strict(),
]);
const project = z
  .object({
    apiKey: z.string().min(1),
    sessionId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    userId: z.string().min(1).optional(),
  })
  .strict();
type Service = {
  name: string;
  digest: string | null;
  host?: string;
  executable?: string;
};
function archive(bots: BotHomes, id: string) {
  const row = bots.activation(id);
  if (!row || !/^[a-f0-9-]{36}$/.test(id)) invalid("请先激活此助手");
  return {
    mode: row.mode,
    value: JSON.parse(String(row.payload)) as {
      mcp: Service[];
      connectorDigest?: string;
      connectorReads?: { names: string[]; digest: string };
    },
  };
}
function location(bots: BotHomes, id: string, kind: string, name: string) {
  const dir = join(
    bots.dataRoot,
    kind === "mcp" ? "private-mcp" : "private-connectors",
  );
  const file = join(
    dir,
    id + "-" + (kind === "mcp" ? sha(name) : name) + ".json",
  );
  return { dir, file };
}
function safe(path: string, folder = false) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return false;
  if (
    realpathSync(path) !== path ||
    (folder ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) ||
    (process.platform !== "win32" &&
      (st.uid !== process.getuid?.() ||
        (st.mode & 0o777) !== (folder ? 0o700 : 0o600)))
  )
    invalid("绑定目录或文件权限异常");
  return true;
}
function save(dir: string, file: string, data: unknown) {
  if (!safe(dir, true)) mkdirSync(dir, { mode: 0o700 });
  if (!safe(dir, true)) invalid("凭据目录不可用");
  safe(file);
  const temp = join(dir, randomUUID());
  writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
  try {
    renameSync(temp, file);
  } catch (e) {
    unlinkSync(temp);
    throw e;
  }
}
export function bindingInfo(bots: BotHomes, id: string) {
  const { mode, value } = archive(bots, id);
  const list = (
    kind: string,
    name: string,
    description: string,
    copy: boolean,
  ) => {
    const { dir, file } = location(bots, id, kind, name);
    return {
      kind,
      name,
      description,
      copy,
      masked: safe(dir, true) && safe(file) ? "••••••" : "未绑定",
    };
  };
  return {
    services:
      mode === "none"
        ? []
        : [
            ...value.mcp
              .filter(
                (s) =>
                  /^[a-z][a-z0-9_-]{0,31}$/.test(s.name) &&
                  s.name !== "eac_proposals",
              )
              .map((s) =>
                list(
                  "mcp",
                  s.name,
                  s.host ?? s.executable ?? "需手动填写",
                  !!s.digest,
                ),
              ),
            ...Object.values(reads).flatMap(([app, name]) =>
              value.connectorReads && !value.connectorReads.names.includes(name)
                ? []
                : [list("connector", name, app, !!value.connectorDigest)],
            ),
          ],
  };
}
export function boundMcpFiles(bots: BotHomes, id: string) {
  if (!bots.activation(id)) return [];
  return bindingInfo(bots, id)
    .services.filter((s) => s.kind === "mcp" && s.masked === "••••••")
    .map((s) => location(bots, id, s.kind, s.name).file);
}
export async function bindService(
  bots: BotHomes,
  id: string,
  input: Record<string, unknown>,
) {
  rejectUnknownFields(input, [
    "kind",
    "name",
    "config",
    "source",
    "copy",
    "confirm",
  ]);
  const item = bindingInfo(bots, id).services.find(
    (s) => s.kind === input.kind && s.name === input.name,
  );
  if (!item) invalid("请核对服务授权");
  const { name, kind } = item;
  const { dir, file } = location(bots, id, kind, name);
  const { value } = archive(bots, id);
  function verifyCurrent(){
    const current=location(bots,id,kind,name);
    if(current.dir!==dir||current.file!==file||JSON.stringify(archive(bots,id).value)!==JSON.stringify(value))invalid("档案已变化，请重新确认");
  }
  let raw = input.config;
  if (input.copy === true) {
    if (!item.copy || raw !== undefined)
      invalid("没有可核对的摘要，请重新填写");
    raw = await readService(requireString(input, "source"),bots.dataRoot,kind,name);
    verifyCurrent();
    const expected =
      kind === "mcp"
        ? value.mcp.find((s) => s.name === name)?.digest
        : value.connectorDigest;
    if (
      !raw ||
      sha(
        JSON.stringify(
          kind === "mcp" ? raw : [raw, value.connectorReads?.digest],
        ),
      ) !== expected
    )
      invalid("副本摘要不一致，请重新填写");
  }
  if (kind === "mcp") {
    const config = spec.parse(raw);
    verifyCurrent();
    save(dir, file, { mcpServers: { [name]: config } });
  } else {
    const c = project.parse(raw);
    const response = await fetch(
      "https://backend.composio.dev/api/v3.1/tool_router/session/" +
        encodeURIComponent(c.sessionId),
      {
        headers: { "x-api-key": c.apiKey },
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      },
    );
    if (!response.ok) invalid("无法核对原会话，保持暂停");
    const session = (await response.json()) as {
      session_id: string;
      config?: { user_id?: string };
      mcp?: { url?: string };
    };
    if (
      session.session_id !== c.sessionId ||
      !session.mcp?.url ||
      (c.userId && session.config?.user_id !== c.userId)
    )
      invalid("原会话不匹配");
    const url = new URL(session.mcp.url);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !url.hostname.endsWith(".composio.dev")
    )
      invalid("原会话地址无效");
    const digest =
      value.connectorReads?.digest ?? sha(JSON.stringify([id, "manual"]));
    verifyCurrent();
    save(dir, file, {
      bot: id,
      tool: name,
      digest,
      apiKey: c.apiKey,
      url: url.href,
    });
    if (!value.connectorReads)
      bots.db
        .prepare("INSERT OR IGNORE INTO manual_reads VALUES(?,?)")
        .run(id, name);
  }
  return { kind, name, copy: input.copy === true };
}
