import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { createComputerSharing } from "../electron/computer-sharing.mjs";
import { daozaiLocalResultSchema, type DaozaiLocalRequest, type DaozaiLocalResult, type DaozaiNativeEvent } from "../shared/daozai.ts";
import { personKey } from "./person-key.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("runs mounted island tools from the fake engine through the authenticated desktop connector", async () => {
  const scriptDir = mkdtempSync(join(tmpdir(), "eac-island-script-"));
  const script = join(scriptDir, "calls.json"); writeFileSync(script, "[]");
  const fixture = await launchVerificationServer({ FAKE_CLAUDE_MODE: "happy", FAKE_CLAUDE_TOOL_CALLS_FILE: script });
  let connector: ReturnType<typeof createComputerSharing> | undefined;
  try {
    const api = async (method: string, path: string, body?: unknown, headers = {}) => {
      const response = await fetch(`${fixture.info.url}${path}`, { method, headers: { "content-type": "application/json", origin: fixture.info.url, ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
      return { status: response.status, body: await response.json() as any };
    };
    expect((await api("PATCH", "/api/config", { features: { sharedComputers: true } })).status).toBe(200);
    const opened = await api("POST", "/api/auth/pairing", { label: "Island fixture desktop", scopes: ["client"] });
    const pairing = (await api("POST", "/api/auth/pair", { code: opened.body.code })).body;
    const auth = { authorization: `Bearer ${pairing.token}` };
    const bot = (await api("POST", "/api/bots", { name: "Island tools fixture" })).body.bot;
    const environment = (await api("GET", "/.well-known/eacbot/environment")).body;
    const env = { id: "island-fixture", origin: fixture.info.url, name: "Fixture workspace" };
    const binding = { environmentId: environment.environmentId, person: personKey(pairing.session), workspaceId: randomUUID(), generation: 1, sequence: 1,
      grants: [{ botId: bot.id, operations: ["todo.list", "todo.add", "todo.complete", "focus.status", "focus.start", "focus.pause", "focus.reset"] }] };
    let eventListener: ((place: typeof env, event: DaozaiNativeEvent) => void) | undefined;
    const nativeRequests: DaozaiLocalRequest[] = [];
    const todos = new Map<string, any>();
    let focus: any = null;
    let locked = false;
    const replies = new Map<string, DaozaiLocalResult>();
    const file = join(fixture.info.dataDir, "desktop-fixture", "sharing.json");
    connector = createComputerSharing({ file, home: fixture.info.dataDir, environments: () => [env], enabled: async () => true, cuaConnection: async () => null, screenLocked: () => locked,
      fetch: (url: string, init: RequestInit) => fetch(url, { ...init, headers: { ...init.headers, ...auth } }),
      island: {
        binding: () => binding,
        onNativeEvent(listener: typeof eventListener) { eventListener = listener; return () => { eventListener = undefined; }; },
        async requestLocal(request: DaozaiLocalRequest, context: any) {
          expect(context).toMatchObject({ environmentId: environment.environmentId, person: binding.person, botId: bot.id });
          expect(context.signal.aborted).toBe(false);
          nativeRequests.push(request);
          if (replies.has(request.requestId)) return replies.get(request.requestId)!;
          const at = new Date().toISOString();
          let data: any;
          const receipt = (item: any) => ({ item, receipt: { receiptId: `receipt-${request.requestId}`, itemId: item.itemId, revision: item.revision, at } });
          switch (request.operation) {
            case "todo.add": {
              const item = { itemId: "todo-1", revision: 1, title: request.title, completed: false, createdAt: at, updatedAt: at, target: request.target };
              todos.set(item.itemId, item); data = receipt(item); break;
            }
            case "todo.complete": {
              const previous = todos.get(request.itemId); expect(previous.revision).toBe(request.expectedRevision);
              const item = { ...previous, completed: true, revision: previous.revision + 1, updatedAt: at }; todos.set(item.itemId, item); data = receipt(item); break;
            }
            case "todo.list": data = todos.size ? { state: "ready", items: [...todos.values()], truncated: false, totalCount: todos.size } : { state: "empty", items: [] }; break;
            case "focus.start":
              expect(focus?.revision ?? 0).toBe(request.expectedRevision);
              focus = { sessionId: "focus-1", itemId: "focus-item-1", revision: 1, title: request.title, status: "running", durationSeconds: request.durationSeconds,
                remainingSeconds: request.durationSeconds, updatedAt: at, target: request.target }; data = receipt(focus); break;
            case "focus.status": data = focus ? { state: "ready", items: [focus], totalCount: 1, truncated: false } : { state: "empty", items: [] }; break;
            case "focus.pause":
            case "focus.reset":
              expect(focus.revision).toBe(request.expectedRevision); expect(focus.sessionId).toBe(request.sessionId);
              focus = { ...focus, revision: focus.revision + 1, status: request.operation === "focus.pause" ? "paused" : "idle", updatedAt: at }; data = receipt(focus); break;
            default: throw new Error("Fixture capability is not implemented");
          }
          const result = daozaiLocalResultSchema.parse({ protocol: 1, type: "local.result", id: randomUUID(), workspaceId: request.workspaceId, generation: request.generation,
            sequence: request.sequence, operation: request.operation, requestId: request.requestId, outcome: { status: "completed", data } });
          replies.set(request.requestId, result); return result;
        },
      },
    });
    await connector.save(env, { folders: [], terminal: false, computer: false, island: true }, await connector.identity(env));
    await expect.poll(() => connector!.state(env.id).connected, { timeout: 15_000 }).toBe(true);
    const grant = JSON.parse(readFileSync(file, "utf8")).records[env.id];
    const calls = [
      ["island_todo_add", "add-1", { title: "Fixture todo" }],
      ["island_todo_add", "add-1", { title: "Fixture todo" }],
      ["island_todo_list", "list-1", {}],
      ["island_todo_complete", "complete-1", { itemId: "todo-1", expectedRevision: 1 }],
      ["island_todo_list", "list-2", {}],
      ["island_focus_start", "focus-start-1", { title: "Fixture focus", durationSeconds: 60, expectedRevision: 0 }],
      ["island_focus_status", "focus-status-1", {}],
      ["island_focus_pause", "focus-pause-1", { sessionId: "focus-1", expectedRevision: 1 }],
      ["island_focus_reset", "focus-reset-1", { sessionId: "focus-1", expectedRevision: 2 }],
      ["island_todo_add", "add-1", { title: "Conflicting todo" }],
      ["island_todo_list", "forged-workspace", { workspaceId: "forged" }],
    ];
    writeFileSync(script, JSON.stringify(calls.map(([name, requestId, args]) => ({ server: "eac-plugins", name, input: { desktopRef: grant.id, requestId, ...(args as object) } }))));
    expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "Run the explicitly granted island fixture operations." }, auth)).status).toBe(202);
    await expect.poll(() => nativeRequests.length, { timeout: hostTimeout(120_000) }).toBe(8);
    await expect.poll(async () => (await api("GET", "/api/bots")).body.bots.find((entry: any) => entry.id === bot.id)?.busy, { timeout: hostTimeout(30_000) }).toBe(false);
    expect(nativeRequests.map(request => request.operation)).toEqual(["todo.add", "todo.list", "todo.complete", "todo.list", "focus.start", "focus.status", "focus.pause", "focus.reset"]);
    expect(todos.get("todo-1")).toMatchObject({ completed: true, revision: 2, target: { kind: "bot-thread", botId: bot.id } });
    expect(focus).toMatchObject({ status: "idle", revision: 3 });
    const target = todos.get("todo-1").target;
    const transcript = JSON.stringify((await api("GET", `/api/threads/${target.threadId}/messages?limit=100`)).body);
    const receipts = JSON.parse(readFileSync(join(fixture.info.dataDir, "island-receipts.json"), "utf8")).receipts;
    const added = receipts.find((entry: any) => entry[1].result.requestId === "add-1")[1].result;
    expect(added.outcome.data.receipt.receiptId).toBe("receipt-add-1");
    expect(transcript.split(added.id)).toHaveLength(3);
    expect(transcript).toContain("duplicate_action"); expect(transcript).toContain("invalid_schema");
    const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
    expect(dump.mcpConfig.mcpServers["eac-plugins"]).toBeTruthy();
    const mount = dump.mcpConfig.mcpServers["eac-plugins"];
    const event: DaozaiNativeEvent = { protocol: 1, type: "native.event", id: randomUUID(), workspaceId: binding.workspaceId, generation: 1, sequence: 1,
      event: { kind: "todo.completed", eventId: "native-event-1", at: new Date().toISOString(), sessionId: "native-session", itemId: "todo-1", target: todos.get("todo-1").target } };
    const desktopAuth = { ...auth, "x-omb-computer-secret": grant.secret };
    const eventPath = `/api/shared-computers/${grant.id}/native-event`;
    expect((await api("POST", eventPath, { event }, auth)).status).toBe(403);
    const firstEvent = await api("POST", eventPath, { event }, desktopAuth);
    expect(firstEvent.status, JSON.stringify(firstEvent.body)).toBe(200);
    expect(firstEvent.body.ack.duplicate).toBe(false);
    expect((await api("POST", eventPath, { event: { ...event, id: randomUUID() } }, desktopAuth)).body.ack.duplicate).toBe(true);
    expect((await api("POST", eventPath, { event: { ...event, generation: 0 } }, desktopAuth)).status).toBe(403);
    expect((await api("POST", eventPath, { event: { ...event, workspaceId: "other-workspace" } }, desktopAuth)).status).toBe(403);
    const focusEvent: DaozaiNativeEvent = { ...event, id: randomUUID(), event: { kind: "focus.completed", eventId: "native-focus-1", at: new Date().toISOString(),
      sessionId: focus.sessionId, itemId: focus.itemId, target: focus.target } };
    eventListener!(env, focusEvent);
    eventListener!(env, focusEvent);
    await expect.poll(() => JSON.parse(readFileSync(join(fixture.info.dataDir, "island-receipts.json"), "utf8")).events.length, { timeout: 30_000 }).toBe(2);
    expect((await api("POST", "/api/internal/plugins/mcp", { method: "tools/call", params: { name: "island_todo_list", arguments: { desktopRef: grant.id, requestId: "after-turn" } } },
      { authorization: `Bearer ${mount.env.EAC_MCP_TOKEN_PLUGINS}` })).status).toBe(401);
    expect(existsSync(join(fixture.info.dataDir, "island-receipts.json"))).toBe(true);
    expect(JSON.parse(readFileSync(join(fixture.info.dataDir, "island-receipts.json"), "utf8")).events).toHaveLength(2);
    locked = true;
    writeFileSync(script, JSON.stringify([{ server: "eac-plugins", name: "island_todo_list", input: { desktopRef: grant.id, requestId: "locked-list" } }]));
    expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "Check the island while the fixture desktop is locked." }, auth)).status).toBe(202);
    await expect.poll(async () => (await api("GET", "/api/bots")).body.bots.find((entry: any) => entry.id === bot.id)?.busy, { timeout: hostTimeout(30_000) }).toBe(false);
    const lockedTranscript = JSON.stringify((await api("GET", `/api/threads/${target.threadId}/messages?limit=100`)).body);
    expect(lockedTranscript).toContain("desktop_unavailable");
    expect(nativeRequests).toHaveLength(8);
    locked = false;
    connector.revoke(env);
    await expect.poll(async () => (await api("GET", "/api/shared-computers", undefined, auth)).body.computers.some((entry: any) => entry.online), { timeout: 10_000 }).toBe(false);
    expect((await api("POST", eventPath, { event }, desktopAuth)).status).toBe(403);
    expect(nativeRequests).toHaveLength(8);
    console.info(`Island fixture evidence: ${fixture.info.logPath}; eight native requests, duplicate receipt replay, authenticated event ACK, stale turn/workspace and revoked desktop rejected.`);
  } finally {
    connector?.close();
    await fixture.close();
    await removeTempDir(scriptDir);
  }
}, hostTimeout(240_000));
