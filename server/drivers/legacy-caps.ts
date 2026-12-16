import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../atomic.ts";
import type { InstanceConfig } from "../contracts.ts";

export const capability = z.enum(["computerUse", "images", "tools"]);
const caps = z.object({
  computerUse: z.boolean(),
  images: z.boolean(),
  tools: z.boolean(),
  stream: z.boolean(),
});
const record = z.object({
  legacyCaps: caps,
  source: z.string(),
  origin: z.string().optional(),
  grants: z.array(capability),
  audit: z.array(
    z.object({ at: z.string(), actor: z.string(), action: z.string() }),
  ),
});
type Policy = z.infer<typeof record>;
const sources = new Set([
  "groq",
  "meta",
  "cerebras",
  "greenference",
  "mistral",
  "grok",
  "minimax",
]);
export function policyFor(
  id: string,
  entry: InstanceConfig,
  root = process.env.EAC_DATA_DIR ?? join(homedir(), ".eacbot"),
) {
  if (!sources.has(entry.driver)) return;
  const file = join(
    root,
    "legacy-capabilities",
    createHash("sha256")
      .update(JSON.stringify([id, entry.driver]))
      .digest("hex") + ".json",
  );
  const save = (policy: Policy) => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileAtomic(file, JSON.stringify(policy), { mode: 0o600 });
  };
  let data: Policy;
  try {
    data = record.parse(JSON.parse(readFileSync(file, "utf8")));
    if (data.source !== entry.driver) throw Error("渠道不匹配");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw Error("旧渠道权限记录不可用");
    data = {
      source: entry.driver,
      grants: [],
      audit: [],
      legacyCaps: {
        computerUse: ["groq", "meta", "greenference", "cerebras"].includes(
          entry.driver,
        ),
        images: ["meta", "cerebras"].includes(entry.driver),
        tools:
          (entry.config as { tools?: boolean } | undefined)?.tools !== false,
        stream: true,
      },
    };
    save(data);
  }
  const allowed = (key: z.infer<typeof capability>) =>
    data.legacyCaps[key] || data.grants.includes(key);
  return {
    data,
    allowed,
    update(action: string, actor: string) {
      data.audit.push({ actor, action, at: new Date().toISOString() });
      save(data);
    },
  };
}
