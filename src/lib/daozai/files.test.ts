// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { Bot, Message } from "@/state/store";
import { FILE_REFERENCE_GAP, projectFileReferences } from "./files";

const bot = (messages: Message[], patch: Partial<Bot> = {}) => ({ id: "bot-1", threadId: "thread-1", cwd: "C:\\private\\project", messages, ...patch }) as Bot;
const reply = (id: string, text: string, patch: Partial<Message> = {}) => ({ id, role: "bot", kind: "text", at: 1000, text, ...patch }) as Message;

describe("desktop file references", () => {
  it("does not turn a visible message grant into an invented opaque ref", () => {
    const result = projectFileReferences([bot([reply("reply-1", "[report](file:///C:/private/project/report.pdf)")])], 2000);
    expect(result).toMatchObject({ state: "unsupported", items: [] });
    expect(JSON.stringify(result)).not.toMatch(/C:|private|report\.pdf|file:\/\//);
    expect(FILE_REFERENCE_GAP).toContain("opaque handoff refs");
  });

  it("never publishes digest paths or attachment URLs", () => {
    const digest = { id: "digest-1", role: "bot", kind: "digest", at: 1000, digest: { files: { added: ["C:\\private\\secret.md"], changed: [], deleted: [] } } } as unknown as Message;
    const attached = reply("file-1", "", { attachments: [{ kind: "file", name: "private.txt", path: "/attachments/private?token=synthetic", mime: "text/plain" }] });
    for (const message of [digest, attached]) {
      const result = projectFileReferences([bot([message])], 2000);
      expect(result.items).toEqual([]);
      expect(JSON.stringify(result)).not.toMatch(/secret|private|attachments|synthetic|token/);
    }
  });

  it("drops permission changes immediately and never reuses a cached grant", () => {
    const source = bot([reply("file-1", "[report](/tmp/report.txt)")]);
    expect(projectFileReferences([source], 2000).state).toBe("unsupported");
    expect(projectFileReferences([{ ...source, hidden: true }], 3000)).toMatchObject({ state: "forbidden", items: [] });
    expect(projectFileReferences([], 4000)).toEqual({ state: "empty", items: [] });
  });

  it("uses only the visible branch and rejects an invalid observation time", () => {
    const source = bot([reply("root", "Start"), reply("hidden", "[report](/tmp/private.txt)", { parentId: "root" }), reply("visible", "No files", { parentId: "root" })], { activeLeafId: "visible" });
    expect(projectFileReferences([source], 2000)).toEqual({ state: "empty", items: [] });
    expect(projectFileReferences([], NaN).state).toBe("error");
  });
});
