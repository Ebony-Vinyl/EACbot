import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { daozaiLocalResultSchema, type DaozaiLocalRequest } from "../../shared/daozai.ts";
import { SharedComputers } from "../shared-computers.ts";
import { createIslandTools } from "./island-tools.ts";

const secret = "a".repeat(64);
const owner = { session: "fixture-session", person: "fixture-person" };
const capability = { botId: "fixture-bot", threadId: "fixture-thread", generation: "turn-generation" };
const brokers: SharedComputers[] = [];
afterEach(() => { for (const broker of brokers.splice(0)) broker.close(); vi.useRealTimers(); });

function fixture() {
  let active = true;
  let scope: unknown;
  const broker = new SharedComputers(() => true); brokers.push(broker);
  const registration = { id: randomUUID(), environmentId: randomUUID(), name: "Island fixture", folders: [], terminal: false, computer: false,
    island: { workspaceId: randomUUID(), generation: 2, sequence: 1, grants: [{ botId: capability.botId,
      operations: ["todo.list", "todo.add", "todo.complete", "focus.status", "focus.start", "focus.pause", "focus.reset", "device.summary", "shelf.list-shared"] as const as unknown as Array<DaozaiLocalRequest["operation"]> }] },
  };
  broker.register(registration, owner, secret);
  const tools = createIslandTools({ computers: broker, environmentId: registration.environmentId, principal: () => owner.person, toolScope: () => scope, enabled: () => true });
  const assertActive = () => { if (!active) throw new Error("Turn ended"); };
  const call = (name: string, args = {}, turn = capability) => tools.handle({ method: "tools/call", params: { name, arguments: { desktopRef: registration.id, requestId: randomUUID(), ...args } } }, turn, assertActive);
  const request = (requestId = randomUUID()): Extract<DaozaiLocalRequest, { operation: "todo.add" }> => ({ protocol: 1, type: "local.request", id: randomUUID(), workspaceId: registration.island.workspaceId,
    generation: 2, sequence: 1, requestId, operation: "todo.add", title: "Fixture todo" });
  return { broker, registration, tools, call, request, assertActive, stop: () => { active = false; }, scope: (value: unknown) => { scope = value; } };
}
const value = (reply: { content: Array<{ text: string }> }) => JSON.parse(reply.content[0]!.text);
function todoResult(request: DaozaiLocalRequest) {
  const at = new Date().toISOString();
  return daozaiLocalResultSchema.parse({ protocol: 1, type: "local.result", id: randomUUID(), workspaceId: request.workspaceId, generation: request.generation,
    sequence: request.sequence, requestId: request.requestId, operation: "todo.add", outcome: { status: "completed", data: {
      item: { itemId: "todo-1", revision: 1, title: "Fixture todo", completed: false, createdAt: at, updatedAt: at },
      receipt: { receiptId: "receipt-1", itemId: "todo-1", revision: 1, at },
    } } });
}

describe("island tool authority", () => {
  it("declares strict model arguments and exposes only separately granted operations", () => {
    const f = fixture();
    expect(f.tools.listing(capability)).toHaveLength(9);
    expect(f.tools.listing({ ...capability, botId: "other-bot" })).toEqual([]);
    f.scope({ allow: ["mcp:eac-plugins:island_todo_list"] });
    expect(f.tools.listing(capability).map(tool => tool.name)).toEqual(["island_todo_list"]);
    expect(f.tools.listing(capability)[0]?.inputSchema).toMatchObject({ additionalProperties: false });
  });
  it("refuses identity injection, wrong bots and toolScope denials before queueing", async () => {
    const f = fixture();
    expect(value(await f.call("island_todo_add", { title: "Hi", person: owner.person })).code).toBe("invalid_schema");
    expect(value(await f.call("island_todo_add", { title: "Hi", workspaceId: "forged" })).code).toBe("invalid_schema");
    expect(value(await f.call("island_todo_add", { title: "Hi" }, { ...capability, botId: "intruder" })).code).toBe("desktop_unavailable");
    f.scope({ deny: ["mcp:eac-plugins:island_todo_add"] });
    expect(value(await f.call("island_todo_add", { title: "Hi" })).code).toBe("tool_scope");
    expect(f.broker.status(owner.person)[0]?.busy).toBe(false);
  });
  it("fills the target and identity from the turn and returns a validated native receipt", async () => {
    const f = fixture();
    const pending = f.call("island_todo_add", { title: "Fixture todo" });
    const job = (await f.broker.poll(f.registration.id, owner.session, secret))!;
    expect(job.operation.island?.context).toEqual({ person: owner.person, botId: capability.botId, environmentId: f.registration.environmentId, desktopId: f.registration.id });
    expect(job.operation.island?.request).toMatchObject({ target: { kind: "bot-thread", botId: capability.botId, threadId: capability.threadId } });
    expect(f.broker.liveJob(f.registration.id, owner.session, secret, job.id)).toBe(true);
    f.broker.complete(f.registration.id, owner.session, secret, job.id, todoResult(job.operation.island!.request));
    expect(value(await pending)).toMatchObject({ status: "succeeded", value: { outcome: { data: { receipt: { receiptId: "receipt-1" } } } } });
  });
  it("replays the same receipt and rejects requestId reuse with a different intent", async () => {
    const f = fixture(), request = f.request();
    const context = { person: owner.person, botId: capability.botId, environmentId: f.registration.environmentId };
    const pending = f.broker.requestIsland(f.registration.id, request, context, () => true);
    const duplicate = f.broker.requestIsland(f.registration.id, { ...request, id: randomUUID() }, context, () => true);
    const job = (await f.broker.poll(f.registration.id, owner.session, secret))!;
    f.broker.liveJob(f.registration.id, owner.session, secret, job.id);
    f.broker.complete(f.registration.id, owner.session, secret, job.id, todoResult(request));
    expect(await duplicate).toEqual(await pending);
    expect((await f.broker.requestIsland(f.registration.id, { ...request, title: "Different" }, context, () => true)).outcome).toMatchObject({ status: "rejected", error: { code: "duplicate_action" } });
  });
  it("refuses cross-person, cross-workspace, stale generation and general shared-computer bypass", async () => {
    const f = fixture(), request = f.request();
    const context = { person: owner.person, botId: capability.botId, environmentId: f.registration.environmentId };
    for (const [input, principal] of [[request, { ...context, person: "other" }], [{ ...request, workspaceId: "other" }, context], [{ ...request, generation: 1 }, context], [request, { ...context, environmentId: randomUUID() }]] as const) {
      expect((await f.broker.requestIsland(f.registration.id, input, principal, () => true)).outcome).toMatchObject({ status: "failed", error: { code: "desktop_unavailable" } });
    }
    await expect(f.broker.request({ action: "island", computer_id: f.registration.id }, owner.person, () => true)).rejects.toMatchObject({ status: 403 });
  });
  it("returns retryable unavailable after disconnect and does not use terminal or screen grants", async () => {
    const f = fixture();
    f.broker.register({ ...f.registration, island: undefined, terminal: true, computer: true }, owner, secret);
    expect(value(await f.call("island_todo_list"))).toMatchObject({ status: "failed", code: "desktop_unavailable", retryable: true });
    f.broker.disconnect(f.registration.id, owner.session, secret);
    expect(value(await f.call("island_todo_list"))).toMatchObject({ code: "desktop_unavailable" });
  });
  it("revokes a leased operation and preserves its unknown outcome without redispatch", async () => {
    const f = fixture(), request = f.request();
    const context = { person: owner.person, botId: capability.botId, environmentId: f.registration.environmentId };
    const pending = f.broker.requestIsland(f.registration.id, request, context, () => true);
    const job = (await f.broker.poll(f.registration.id, owner.session, secret))!;
    expect(f.broker.liveJob(f.registration.id, owner.session, secret, job.id)).toBe(true);
    f.broker.register({ ...f.registration, island: { ...f.registration.island, grants: [] } }, owner, secret);
    expect(f.broker.liveJob(f.registration.id, owner.session, secret, job.id)).toBe(false);
    f.broker.complete(f.registration.id, owner.session, secret, job.id, todoResult(request));
    expect((await pending).outcome.status).toBe("unknown");
    f.broker.register(f.registration, owner, secret);
    expect((await f.broker.requestIsland(f.registration.id, request, context, () => true)).outcome.status).toBe("unknown");
    expect(f.broker.status(owner.person)[0]?.busy).toBe(false);
  });
  it("keeps a timeout unknown and never automatically retries it", async () => {
    vi.useFakeTimers();
    const f = fixture(), request = f.request();
    const context = { person: owner.person, botId: capability.botId, environmentId: f.registration.environmentId };
    const pending = f.broker.requestIsland(f.registration.id, request, context, () => true);
    const job = (await f.broker.poll(f.registration.id, owner.session, secret))!;
    f.broker.liveJob(f.registration.id, owner.session, secret, job.id);
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending).outcome).toMatchObject({ status: "unknown", error: { code: "result_unknown" } });
    expect((await f.broker.requestIsland(f.registration.id, request, context, () => true)).outcome.status).toBe("unknown");
    expect(f.broker.status(owner.person)[0]?.busy).toBe(false);
  });
  it("authenticates, acknowledges and deduplicates native events separately from jobs", () => {
    const f = fixture(), delivered = vi.fn(); f.broker.nativeEvent = delivered;
    const event = { protocol: 1, type: "native.event", id: randomUUID(), workspaceId: f.registration.island.workspaceId, generation: 2, sequence: 1,
      event: { kind: "todo.completed", eventId: "event-1", itemId: "todo-1", sessionId: "native-session", at: new Date().toISOString() } };
    expect(() => f.broker.acceptNativeEvent(f.registration.id, owner.session, "b".repeat(64), event)).toThrow(/authorized/);
    expect(f.broker.acceptNativeEvent(f.registration.id, owner.session, secret, event).duplicate).toBe(false);
    expect(f.broker.acceptNativeEvent(f.registration.id, owner.session, secret, { ...event, id: randomUUID() }).duplicate).toBe(true);
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(() => f.broker.acceptNativeEvent(f.registration.id, owner.session, secret, { ...event, generation: 1 })).toThrow(/binding/);
    expect(() => f.broker.acceptNativeEvent(f.registration.id, owner.session, secret, { ...event, event: { ...event.event, kind: "tool.execute" } })).toThrow();
    expect(() => f.broker.acceptNativeEvent(f.registration.id, owner.session, secret, { ...event, event: { ...event.event, itemId: "different" } })).toThrow(/conflicts/);
    expect(() => f.broker.acceptNativeEvent(f.registration.id, owner.session, secret, { ...event, event: { ...event.event, at: new Date(Date.now() - 25 * 60 * 60_000).toISOString() } })).toThrow(/expired/);
  });
  it("retains receipts and acknowledged native events after the broker restarts", async () => {
    const original = fixture(), request = original.request();
    const file = join(mkdtempSync(join(homedir(), "island-receipts-")), "receipts.json");
    const persistent = new SharedComputers(() => true, undefined, undefined, undefined, file); brokers.push(persistent);
    persistent.register(original.registration, owner, secret);
    const context = { person: owner.person, botId: capability.botId, environmentId: original.registration.environmentId };
    const pending = persistent.requestIsland(original.registration.id, request, context, () => true);
    const job = (await persistent.poll(original.registration.id, owner.session, secret))!;
    persistent.liveJob(original.registration.id, owner.session, secret, job.id);
    persistent.complete(original.registration.id, owner.session, secret, job.id, todoResult(request));
    const result = await pending;
    const event = { protocol: 1, type: "native.event", id: randomUUID(), workspaceId: original.registration.island.workspaceId, generation: 2, sequence: 1,
      event: { kind: "todo.completed", eventId: "persistent-event", itemId: "todo-1", sessionId: "native-session", at: new Date().toISOString() } };
    expect(persistent.acceptNativeEvent(original.registration.id, owner.session, secret, event).duplicate).toBe(false);
    persistent.close();
    const restored = new SharedComputers(() => true, undefined, undefined, undefined, file); brokers.push(restored);
    restored.register(original.registration, owner, secret);
    expect(await restored.requestIsland(original.registration.id, request, context, () => true)).toEqual(result);
    expect(restored.status(owner.person)[0]?.busy).toBe(false);
    expect(restored.acceptNativeEvent(original.registration.id, owner.session, secret, event).duplicate).toBe(true);
  });
});
