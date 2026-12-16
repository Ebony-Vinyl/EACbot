import { describe, expect, it } from "vitest";
import { ClaudeAdapter } from "./adapters/claude/session.ts";
import { CodexAdapter } from "./adapters/codex/session.ts";
import { fakeSpawn, collectUntil, type FakeChild } from "./testing/fake-child.ts";
import type { AgentSession } from "./contracts.ts";

async function collect(session: AgentSession) {
  const events = [];
  for await (const event of session.events()) events.push(event);
  expect(events.filter(event => event.type === "turn.completed")).toHaveLength(1);
  return events;
}

describe.each(["claude", "codex"])("%s session contract", kind => {
  const claude = kind === "claude";
  const Adapter = claude ? ClaudeAdapter : CodexAdapter;
  function fixture(hung = false) {
    const fake = fakeSpawn(child => {
      if (hung) return;
      child.onLine(line => {
        if (claude) {
          if (line.type === "user") child.send({ type: "system", subtype: "init", session_id: "native" });
          return;
        }
        const result = line.method === "turn/start" ? { turn: { id: "turn" } } : { thread: { id: "native" } };
        if (line.id !== undefined && line.method) child.send({ jsonrpc: "2.0", id: line.id, result });
      });
    });
    const adapter = new Adapter({ spawn: fake.spawn, home: "/fixture", handshakeMs: 30 });
    const open = (resumeCursor?: string) => adapter.create({ sessionId: "local", prompt: "fixture", ...(resumeCursor ? { resumeCursor } : {}) });
    return { fake, open };
  }

  function finish(child: FakeChild, error?: string) {
    child.send(claude ? { type: "result", is_error: !!error, result: error, subtype: error ? "error" : "success" }
      : { jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: "turn", status: error ? "failed" : "completed", error: { message: error } } } });
  }

  it("opens, emits the text once and resumes the same native session", async () => {
    const { open, fake } = fixture();
    for (const cursor of [undefined, "native"]) {
      const session = await open(cursor);
      const child = fake.children.at(-1)!;
      if (claude) {
        child.send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "EAC24" } } });
        child.send({ type: "assistant", message: { content: [{ type: "text", text: "EAC24" }] } });
      } else child.send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: "EAC24" } });
      finish(child);
      const events = await collect(session);
      expect(events).toContainEqual(expect.objectContaining({ type: cursor ? "session.resumed" : "session.started", nativeSessionId: "native" }));
      expect(events.flatMap(e => e.type === "text.delta" ? [e.text] : [])).toEqual(["EAC24"]);
      expect(events.at(-1)).toMatchObject({ ok: true });
      expect(await session.steer("late")).toBe("refused");
      expect(child.killed).toBe(true);
    }
  });

  it("rejects the wrong decision without consuming an approval and denies exactly once", async () => {
    const { open, fake } = fixture();
    const session = await open();
    const child = fake.children[0]!;
    child.send(claude ? { type: "control_request", request_id: "ask", request: { subtype: "can_use_tool", tool_name: "Fixture" } }
      : { jsonrpc: "2.0", id: 91, method: "item/commandExecution/requestApproval", params: { command: "fixture" } });
    await collectUntil(session.events(), e => e.type === "approval.requested");
    const id = claude ? "ask" : "codex-91";
    expect(await session.respondApproval(id, { behavior: "answer", message: "no" })).toBe("invalid_request");
    expect(await session.respondApproval(id, { behavior: "deny" })).toBe("rejected");
    expect(await session.respondApproval(id, { behavior: "allow" })).toBe("unavailable");
    await session.close();
  });

  it.each([["model unavailable", "provider"], ["usageLimitExceeded", "usage_limit"]])("classifies %s", async (message, category) => {
    const { open, fake } = fixture();
    const session = await open();
    finish(fake.children[0]!, message);
    expect((await collect(session)).at(-1)).toMatchObject({ ok: false, failure: { class: category } });
  });

  it("settles once after transport loss", async () => {
    const { open, fake } = fixture();
    const session = await open();
    fake.children[0]!.emitExit(3);
    expect((await collect(session)).at(-1)).toMatchObject({ ok: false, failure: { class: "transport" } });
  });

  it("interrupts the active turn", async () => {
    const { open, fake } = fixture();
    const session = await open();
    await session.interrupt();
    if (!claude) fake.children[0]!.send({ jsonrpc: "2.0", method: "turn/aborted", params: {} });
    expect((await collect(session)).at(-1)).toMatchObject({ stopReason: "interrupted" });
  });

  it("releases a hung startup", async () => {
    const { open, fake } = fixture(true);
    await expect(open()).rejects.toThrow(/timed out/);
    expect(fake.children[0]!.killed).toBe(true);
  });
});
