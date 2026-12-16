import { join } from "node:path";
import { lstatSync, realpathSync, readFileSync } from "node:fs";
import { z } from "zod";
import { reads, type BoundReads } from "./check-access.ts";

const binding = z
  .object({
    bot: z.string().uuid(),
    tool: z.enum([reads.mail[1], reads.calendar[1]]),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    apiKey: z.string().min(1),
    url: z.string().url(),
  })
  .strict();
const fail = (): never => {
  throw Error("私人连接不可用");
};
const reply = z.object({
  id: z.string(),
  result: z.object({
    isError: z.literal(false).optional(),
    content: z.array(z.object({ text: z.string() })),
  }),
});
const answer = z.object({
  data: z.object({
    results: z.array(
      z.object({
        tool_slug: z.string(),
        response: z.object({
          successful: z.literal(true),
          data: z.record(z.string(), z.unknown()),
        }),
      }),
    ),
  }),
});
const values = z.array(
  z.object({
    id: z.string().min(1),
    subject: z.string().optional(),
    summary: z.string().optional(),
    snippet: z.string().optional(),
    description: z.string().optional(),
    start: z
      .object({ dateTime: z.string().optional(), date: z.string().optional() })
      .optional(),
  }),
);
export function boundChecks(root: string): BoundReads {
  function load(bot: string, tool: string, digest: string) {
    if (
      !/^[a-f0-9-]{36}$/.test(bot) ||
      !(tool === reads.mail[1] || tool === reads.calendar[1])
    )
      return fail();
    const folder = join(root, "private-connectors");
    const file = join(folder, bot + "-" + tool + ".json");
    const dir = lstatSync(folder),
      stat = lstatSync(file);
    if (
      !dir.isDirectory() ||
      !stat.isFile() ||
      stat.nlink !== 1 ||
      realpathSync(file) !== file ||
      stat.size > 65536 ||
      (process.platform !== "win32" &&
        ((dir.mode & 0o777) !== 0o700 ||
          (stat.mode & 0o777) !== 0o600 ||
          dir.uid !== process.getuid?.() ||
          stat.uid !== process.getuid?.()))
    )
      return fail();
    const b = binding.parse(JSON.parse(readFileSync(file, "utf8")));
    const url = new URL(b.url);
    if (
      b.bot !== bot ||
      b.digest !== digest ||
      b.tool !== tool ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !url.hostname.endsWith(".composio.dev")
    )
      return fail();
    return b;
  }
  return {
    verified(bot, tool, digest) {
      try {
        load(bot, tool, digest);
        return true;
      } catch {
        return false;
      }
    },
    async read(bot, tool, digest, args) {
      const b = load(bot, tool, digest);
      const id = "private-read";
      const res = await fetch(b.url, {
        method: "POST",
        headers: {
          "x-api-key": b.apiKey,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: {
            name: "COMPOSIO_MULTI_EXECUTE_TOOL",
            arguments: { tools: [{ tool_slug: tool, arguments: args }] },
          },
        }),
      });
      if (!res.ok || !res.body) return fail();
      const decoder = new TextDecoder();
      let raw = "";
      for await (const chunk of res.body) {
        raw += decoder.decode(chunk, { stream: true });
        if (raw.length > 4000000) return fail();
      }
      raw += decoder.decode();
      const frame = reply.parse(
        JSON.parse(
          res.headers.get("content-type")?.includes("text/event-stream")
            ? (raw
                .split(/\r?\n/)
                .find((x) => x.startsWith("data:"))
                ?.slice(5) ?? "")
            : raw,
        ),
      );
      if (frame.id !== id) return fail();
      const data = answer
        .parse(JSON.parse(frame.result.content[0]!.text))
        .data.results.find((item) => item.tool_slug === tool)?.response.data;
      if (!data || data.nextPageToken || data.next_page_token) return fail();
      return values
        .parse(
          tool === reads.mail[1] ? data.messages : (data.items ?? data.events),
        )
        .map((v) => ({ id: v.id, text: JSON.stringify(v) }));
    },
  };
}
