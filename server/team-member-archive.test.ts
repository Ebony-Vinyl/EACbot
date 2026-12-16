import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { ServerResponse } from "node:http";
import { expect, it } from "vitest";
import { memberArchive } from "../packages/team-archive/export.ts";
import { memberAudience, audienceMember } from "./audience.ts";
import { personKey } from "./person-key.ts";

it("exports exactly the visible private chats opened by the current member, even for administrators", async () => {
  const root = mkdtempSync(join(tmpdir(), "eac-member-export-"));
  try {
    const ada = personKey({ id: "", email: "ada@example.test" });
    const bob = personKey({ id: "", email: "bob@example.test" });
    const owners = new Map([["mine", ada], ["hidden", ada], ["other", bob]]);
    const opened = ["mine", "hidden"];
    const threads = ["mine", "hidden", "other", "shared"];
    const visible = (id: string) => id !== "hidden";
    const privateTo = (id: string) => {
      const person = owners.get(id);
      return person ? audienceMember(memberAudience(person)) : null;
    };
    const result = memberArchive({
      root, team: "team", person: ada, opened, visible, privateTo,
      bots: [{ id: "bot", name: "Bot", threadId: "mine", tasks: threads.map(threadId => ({ threadId })) }],
      canRead: () => true, shared: id => id === "shared",
      messages: id => { expect(id).toBe("mine"); return []; },
      refs: () => [], picture: () => false, allowedMemory: () => [], attachment: () => false, redact: s => s,
    });
    const chunks: Buffer[] = [];
    const stream = new Writable({ write(chunk, _, done) { chunks.push(chunk); done(); } });
    Object.assign(stream, { setHeader() {} });
    expect(result.send).toBeDefined();
    await result.send!(stream as unknown as ServerResponse);
    const pack = JSON.parse(Buffer.concat(chunks).toString());
    expect(pack.chats.map((c: { id: string }) => c.id)).toEqual(
      threads.filter(id => visible(id) && opened.includes(id) && privateTo(id) === ada),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
