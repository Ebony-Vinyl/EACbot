import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test from "node:test";
import { createDaozaiAuthority } from "./daozai-authority.mjs";
import { createDaozaiIslandAdapter, installDaozai } from "./daozai-main.mjs";
import { createDaozaiPrefs } from "./daozai-prefs.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const preload = fs.readFileSync(path.join(root, "electron", "preload.cjs"), "utf8");
const sample = JSON.parse(fs.readFileSync(path.join(root, "shared", "daozai-fixtures", "valid-snapshot.json"), "utf8"));
const origin = "http://127.0.0.1:49302";
function fixture(context) {
  const app = new EventEmitter(), handlers = new Map(), contents = new EventEmitter(), window = new EventEmitter();
  contents.mainFrame = { url: `${origin}/` };
  contents.getURL = () => contents.mainFrame.url;
  contents.isLoadingMainFrame = contents.isDestroyed = window.isDestroyed = () => false;
  const sent = [];
  contents.send = (channel, value) => sent.push({ channel, value });
  window.webContents = contents;
  const ipcMain = { handle: (channel, callback) => { assert.equal(handlers.has(channel), false); handlers.set(channel, callback); }, removeHandler: channel => handlers.delete(channel) };
  let saved, action, onStatus, resolveLocal;
  const calls = [];
  const prefs = createDaozaiPrefs({ store: { read: () => ({}), write: next => { saved = next; } } });
  const authority = createDaozaiAuthority({ mainWindow: () => window, identity: () => ({ key: "fixture", origin, local: true }) });
  const processManager = {
    status: () => ({ state: "ready", ready: true, capabilities: ["open", "workspace.snapshot", "todo.add"] }),
    start: () => { calls.push("start"); return processManager.status(); },
    stop: async () => { calls.push("stop"); return { state: "stopped", ready: false }; },
    reset: state => { calls.push({ reset: state }); return { ok: true }; },
    publish: () => { calls.push("publish"); return { ok: true }; },
    actionResult: () => { calls.push("action-result"); return { ok: true }; },
    localResult: () => ({ ok: false }),
    requestLocal: () => new Promise(resolve => { resolveLocal = resolve; }),
    onAction: listener => { action = listener; return () => { action = null; }; },
    onStatus: listener => { onStatus = listener; return () => { onStatus = null; }; },
  };
  const installed = installDaozai({ app, ipcMain, prefs, authority, processManager, mainWindow: () => window });
  context.after(() => installed.close());
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const invoke = (name, ...args) => handlers.get(`daozai:${name}`)(event, ...args);
  return { app, ipcMain, prefs, authority, processManager, window, contents, sent, calls, installed, handlers, event, invoke,
    saved: () => saved, action: request => action(request), status: value => onStatus(value), resolveLocal: result => resolveLocal(result) };
}

test("prefs retain safe defaults, remove unknown fields and do not pretend a failed save succeeded", () => {
  let written;
  const prefs = createDaozaiPrefs({ store: { read: () => ({ enabled: "yes", allowLocalTools: false, unknown: "sentinel", dock: "left" }), write: value => { written = value; } } });
  assert.equal(prefs.get().enabled, false); assert.equal(prefs.get().hideContent, true); assert.equal(prefs.get().dock, "left");
  assert.deepEqual(prefs.get().islandBotIds, []);
  assert.equal("unknown" in prefs.get(), false);
  assert.equal(prefs.set({ skin: "glass", shape: "pill", unknown: "discard" }).ok, true);
  assert.equal("unknown" in written, false);
  assert.equal(prefs.set({ enabled: "yes" }).ok, false);
  assert.equal(prefs.set({ pageOrder: ["work", "work"] }).ok, false);
  for (const islandBotIds of [["bot", "bot"], [" "], ["bot,other"], ["bot，other"], ["bot\nother"], ["bot".repeat(100)], Array.from({ length: 101 }, (_, index) => `bot-${index}`)]) {
    assert.equal(prefs.set({ islandBotIds }).ok, false);
  }
  const bots = ["bot-one", "bot:two"];
  assert.equal(prefs.set({ islandBotIds: bots }).ok, true);
  bots.push("changed-after-save");
  const copy = prefs.get(); copy.islandBotIds.push("changed-after-read");
  assert.deepEqual(prefs.get().islandBotIds, ["bot-one", "bot:two"]);
  const failing = createDaozaiPrefs({ store: { read: () => ({}), write: () => { throw new Error("synthetic disk failure private-sentinel"); } } });
  const refusal = failing.set({ enabled: true });
  assert.equal(refusal.ok, false); assert.equal(failing.get().enabled, false);
  assert.equal(JSON.stringify(refusal).includes("private-sentinel"), false);
});

test("prefs use BOM-compatible atomic storage confined to the disposable fixture", context => {
  const scratch = path.join(root, ".omb-scratch"); fs.mkdirSync(scratch, { recursive: true });
  const directory = fs.mkdtempSync(path.join(scratch, "daozai-prefs-"));
  context.after(() => { assert.ok(path.resolve(directory).startsWith(`${scratch}${path.sep}`)); fs.rmSync(directory, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(directory, "daozai.json"), '\uFEFF{"enabled":false,"shape":"pill","extra":"discard"}');
  const prefs = createDaozaiPrefs({ userData: directory });
  assert.equal(prefs.get().shape, "pill"); assert.equal(prefs.set({ enabled: true, islandBotIds: ["fixture-bot"] }).ok, true);
  assert.deepEqual(createDaozaiPrefs({ userData: directory }).get().islandBotIds, ["fixture-bot"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "daozai.json"), "utf8")).extra, undefined);
  assert.deepEqual(fs.readdirSync(directory), ["daozai.json"]);
});

test("installer is idempotent, exposes fixed IPC names and closes once", async context => {
  const subject = fixture(context);
  assert.equal(installDaozai({ ipcMain: subject.ipcMain }), subject.installed);
  assert.equal(subject.handlers.size, 11);
  assert.ok([...subject.handlers.keys()].every(channel => channel.startsWith("daozai:desktop:") || channel.startsWith("daozai:workspace:")));
  const first = subject.installed.close(), second = subject.installed.close();
  assert.equal(first, second); await first;
  assert.equal(subject.handlers.size, 0); assert.equal(subject.calls.filter(call => call === "stop").length, 1);
});

test("workspace snapshots, actions, preferences and local-tool capabilities remain bound to the owner", async context => {
  const subject = fixture(context);
  await subject.invoke("desktop:set-prefs", { enabled: true });
  assert.equal(subject.saved().enabled, true);
  const binding = await subject.invoke("workspace:bind");
  const resets = subject.calls.length;
  assert.deepEqual(await subject.invoke("workspace:bind"), binding);
  assert.equal(subject.calls.length, resets);
  const message = { ...sample, ...binding, sequence: 1, snapshot: { ...sample.snapshot, connection: { ...sample.snapshot.connection, ...binding, sequence: 1 } } };
  assert.equal((await subject.invoke("workspace:publish", message)).ok, true);
  assert.equal((await subject.invoke("workspace:publish", message)).ok, false);
  await subject.invoke("workspace:on-action", binding.generation, true);
  assert.equal(subject.action({ protocol: 1, type: "action.request", id: "fixture-action-frame", ...binding, sequence: 1, actionId: "fixture-action", operation: "open" }), true);
  assert.equal(subject.sent.at(-1).channel, "daozai:workspace:action");
  const local = { protocol: 1, type: "local.request", id: "local-frame", ...binding, sequence: 1, requestId: "local-request", operation: "todo.add", title: "Fixture" };
  assert.equal((await subject.invoke("workspace:local-request", local)).error.code, "unsupported_capability");
  await subject.invoke("desktop:set-prefs", { allowLocalTools: true });
  const pending = subject.invoke("workspace:local-request", local);
  subject.installed.reset("switched");
  subject.resolveLocal({ protocol: 1, type: "local.result", id: "late-result", ...binding, sequence: 1, requestId: "local-request", operation: "todo.add", outcome: { status: "completed" } });
  assert.equal((await pending).ok, false);
  assert.equal((await subject.invoke("workspace:action-result", { ...local, type: "action.result", actionId: "fixture-action", status: "completed" })).ok, false);
});

test("rail, viewer, remote, iframe and unbound callers cannot access desktop or workspace IPC", async context => {
  const subject = fixture(context);
  for (const url of [`${origin}/rail`, `${origin}/viewer`, "about:blank", "https://fixture.invalid/"]) {
    subject.contents.mainFrame.url = url;
    assert.equal((await subject.invoke("desktop:get-prefs")).ok, false);
    assert.equal((await subject.invoke("workspace:bind")).ok, false);
  }
  subject.contents.mainFrame.url = `${origin}/`;
  const iframe = { sender: subject.contents, senderFrame: { url: `${origin}/` } };
  assert.equal((await subject.handlers.get("daozai:desktop:status")(iframe)).ok, false);
  assert.equal((await subject.invoke("workspace:on-action", 0, true)).ok, false);
});

test("hide-to-tray retains bridge; navigation, crash and true close revoke authority", async context => {
  const subject = fixture(context);
  await subject.invoke("desktop:set-prefs", { enabled: true });
  const first = await subject.invoke("workspace:bind");
  subject.window.emit("hide");
  assert.equal(subject.authority.current().generation, first.generation);
  assert.equal(subject.calls.filter(call => call === "stop").length, 0);
  subject.contents.emit("did-start-navigation", {}, `${origin}/`, false, true);
  assert.equal(subject.authority.current(), null);
  subject.contents.emit("did-stop-loading");
  const second = subject.authority.current();
  assert.ok(second.generation > first.generation);
  assert.equal(subject.calls.find(call => call && typeof call === "object" && call.reset?.generation === second.generation)?.reset.workspaceId, second.workspaceId);
  const resets = subject.calls.filter(call => call && typeof call === "object" && call.reset).map(call => call.reset.generation);
  assert.equal(resets.length, new Set(resets).size);
  subject.contents.emit("render-process-gone"); assert.equal(subject.authority.current(), null);
  subject.window.emit("closed");
  assert.equal(subject.calls.filter(call => call === "stop").length, 1);
});

function preloadFixture(url, mainFrame = true, remoteClient = false, local = origin) {
  const ipcRenderer = new EventEmitter(), calls = [];
  const binding = { workspaceId: "vm-fixture", generation: 3 };
  ipcRenderer.invoke = async (channel, ...args) => { calls.push({ channel, args }); return channel === "daozai:workspace:bind" ? binding : { ok: true }; };
  ipcRenderer.sendSync = () => false; ipcRenderer.send = () => {};
  let bridge;
  const context = vm.createContext({
    require: name => { assert.equal(name, "electron"); return { ipcRenderer, contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } }, webFrame: {}, webUtils: {} }; },
    process: { platform: "win32", isMainFrame: mainFrame, argv: [...(local ? [`--omb-local-origin=${local}`] : []), ...(remoteClient ? ["--eacbot-remote-client"] : [])] },
    location: new URL(url), window: { addEventListener: () => {} }, navigator: {}, console,
  });
  vm.runInContext(preload, context, { timeout: 1000 });
  return { bridge, ipcRenderer, calls, binding };
}

test("preload offers both narrow bridges only on the trusted local main page", () => {
  const local = preloadFixture(`${origin}/`);
  assert.ok(local.bridge.daozaiDesktop); assert.ok(local.bridge.daozaiWorkspace);
  assert.deepEqual(Object.keys(local.bridge.daozaiDesktop).sort(), ["getPrefs", "onStatus", "setPrefs", "start", "status", "stop"].sort());
  for (const [url, mainFrame, remoteClient, configuredOrigin] of [
    ["https://fixture.invalid/", true, false, origin], [`${origin}/rail`, true, false, origin], [`${origin}/viewer`, true, false, origin],
    [`${origin}/home`, true, false, origin], [`${origin}/`, false, false, origin], ["about:blank", true, false, origin],
    [`${origin}/`, true, true, origin], [`${origin}/`, true, false, null],
  ]) {
    const subject = preloadFixture(url, mainFrame, remoteClient, configuredOrigin);
    assert.equal(subject.bridge.daozaiDesktop, undefined); assert.equal(subject.bridge.daozaiWorkspace, undefined);
  }
});

test("preload event APIs unsubscribe and ignore a different workspace generation", async () => {
  const { bridge, ipcRenderer, binding, calls } = preloadFixture(`${origin}/`);
  await bridge.daozaiWorkspace.bind();
  const states = [], actions = [];
  const releaseStatus = bridge.daozaiDesktop.onStatus(value => states.push(value));
  ipcRenderer.emit("daozai:desktop:status-changed", {}, { state: "ready" });
  releaseStatus(); ipcRenderer.emit("daozai:desktop:status-changed", {}, { state: "offline" });
  assert.equal(states.length, 1);
  const releaseAction = bridge.daozaiWorkspace.onAction(value => actions.push(value));
  ipcRenderer.emit("daozai:workspace:action", {}, { ...binding, generation: 2 });
  ipcRenderer.emit("daozai:workspace:action", {}, binding);
  releaseAction(); ipcRenderer.emit("daozai:workspace:action", {}, binding);
  assert.equal(actions.length, 1);
  const releaseWorkspace = bridge.daozaiWorkspace.onStatus(() => {});
  assert.equal(ipcRenderer.listenerCount("daozai:workspace:status-changed"), 1);
  releaseWorkspace(); assert.equal(ipcRenderer.listenerCount("daozai:workspace:status-changed"), 0);
  assert.ok(calls.some(call => call.channel === "daozai:workspace:on-action" && call.args[1] === false));
});

function islandFixture(context, timeoutMs = 100) {
  const env = { id: "fixture-environment", origin }, scope = { workspaceId: "fixture-workspace", generation: 3, sequence: 5 };
  const desktop = "15151515-1515-4515-8515-151515151515", environmentId = "25252525-2525-4525-8525-252525252525";
  let settings = { enabled: true, allowLocalTools: true, islandBotIds: ["fixture-bot"] }, current = scope, liveIdentity = {
    environment: env, environmentId, person: "fixture-person", workspaceId: scope.workspaceId, generation: scope.generation,
  }, ready = true, reply = null, reject = false, stalled = false;
  const calls = [], statuses = new Set();
  let onMessage;
  const result = message => ({ protocol: 1, type: "local.result", id: `result-${message.id}`, workspaceId: message.workspaceId, generation: message.generation,
    sequence: message.sequence, requestId: message.requestId, operation: message.operation,
    outcome: { status: "completed", data: { state: "empty", items: [] } } });
  const processManager = {
    status: () => ({ ready }),
    requestLocal: message => { calls.push(message); if (reject) throw new Error("private-sentinel"); return stalled ? new Promise(() => {}) : Promise.resolve(reply ?? result(message)); },
    onMessage: listener => { onMessage = listener; return () => { onMessage = null; }; },
    onStatus: listener => { statuses.add(listener); return () => statuses.delete(listener); },
  };
  const adapter = createDaozaiIslandAdapter({ prefs: { get: () => settings }, authority: { current: () => current }, processManager,
    identity: () => liveIdentity, environments: () => [env], timeoutMs });
  context.after(() => adapter.close());
  const request = { protocol: 1, type: "local.request", id: "local-frame", ...scope, requestId: "fixture-request", operation: "todo.list" };
  const caller = { environmentId, desktopId: desktop, person: "fixture-person", botId: "fixture-bot" };
  return { env, scope, adapter, request, caller, calls, result, statuses,
    settings: patch => { settings = { ...settings, ...patch }; }, identity: value => { liveIdentity = value; },
    binding: value => { current = value; }, reply: value => { reply = value; }, reject: () => { reject = true; }, stall: () => { stalled = true; },
    event: value => onMessage?.(value), disconnect: () => { ready = false; for (const listener of statuses) listener({ ready }); } };
}

test("island bindings require explicit local preferences, verified environment identity and the current workspace generation", context => {
  const subject = islandFixture(context), { adapter, env, scope } = subject;
  const binding = adapter.binding(env);
  assert.deepEqual({ workspaceId: binding.workspaceId, generation: binding.generation, sequence: binding.sequence }, scope);
  assert.deepEqual(binding.grants, [{ botId: "fixture-bot", operations: ["todo.list", "todo.add", "todo.complete", "focus.status", "focus.start", "focus.pause", "focus.reset", "device.summary", "shelf.list-shared"] }]);
  for (const settings of [{ enabled: false }, { allowLocalTools: false }, { islandBotIds: [] }, { islandBotIds: [" "] }]) {
    subject.settings(settings); assert.equal(adapter.binding(env), null);
    subject.settings({ enabled: true, allowLocalTools: true, islandBotIds: ["fixture-bot"] });
  }
  assert.equal(adapter.binding({ ...env, id: "other" }), null);
  assert.equal(adapter.binding({ ...env, origin: "https://other.invalid" }), null);
  assert.equal(adapter.binding({ ...env, environmentId: "other" }), null);
  subject.binding({ ...scope, workspaceId: "other" }); assert.equal(adapter.binding(env), null);
  subject.binding({ ...scope, generation: 4 }); assert.equal(adapter.binding(env), null);
  subject.binding(scope); subject.identity(null); assert.equal(adapter.binding(env), null);
});

test("island requests reject empty grants, unauthorized callers, stale scopes and ungranted operations before invoking native", async context => {
  const subject = islandFixture(context), { adapter, request, caller } = subject;
  for (const settings of [{ enabled: false }, { allowLocalTools: false }, { islandBotIds: [] }]) {
    subject.settings(settings);
    assert.equal((await adapter.requestLocal(request, caller)).outcome.status, "failed");
    subject.settings({ enabled: true, allowLocalTools: true, islandBotIds: ["fixture-bot"] });
  }
  for (const [message, context] of [
    [request, { ...caller, botId: "other-bot" }], [request, { ...caller, person: "other-person" }], [request, { ...caller, environmentId: "other-env" }],
    [{ ...request, workspaceId: "other" }, caller], [{ ...request, generation: 2 }, caller], [{ ...request, sequence: 6 }, caller],
    [{ ...request, operation: "calendar.list" }, caller], [{ ...request, operation: "file-handoff" }, caller],
  ]) assert.equal((await adapter.requestLocal(message, context)).outcome.status, "failed");
  assert.equal(subject.calls.length, 0);
  subject.disconnect(); assert.equal((await adapter.requestLocal(request, caller)).outcome.status, "failed");
  assert.equal(subject.calls.length, 0);
});

test("island granted requests preserve the complete native local result and native events unsubscribe", async context => {
  const subject = islandFixture(context), { adapter, request, caller } = subject;
  const expected = subject.result(request); subject.reply(expected);
  assert.equal(await adapter.requestLocal(request, caller), expected);
  assert.equal(subject.calls.length, 1); assert.equal(subject.calls[0], request);
  const messages = [], release = adapter.onNativeEvent((env, event) => messages.push({ env, event }));
  const event = { protocol: 1, type: "native.event", id: "native-frame", ...subject.scope,
    event: { kind: "todo.completed", eventId: "event-one", sessionId: "fixture-session", itemId: "fixture-todo", at: "2026-12-11T00:00:00Z" } };
  subject.event({ ...event, generation: 2 }); subject.event(event);
  assert.deepEqual(messages, [{ env: subject.env, event }]);
  release(); subject.event(event); assert.equal(messages.length, 1);
});

test("island timeout, disconnection, abort and invalid asynchronous replies become unknown without replay", async context => {
  for (const mode of ["timeout", "disconnect", "abort", "throw", "invalid-result", "revoked"]) {
    const subject = islandFixture(context, 15), { adapter, request, caller } = subject;
    const abort = new AbortController();
    if (["timeout", "disconnect", "abort", "revoked"].includes(mode)) subject.stall();
    if (mode === "throw") subject.reject();
    if (mode === "invalid-result") subject.reply({ ...subject.result(request), requestId: "different" });
    const pending = adapter.requestLocal(request, { ...caller, signal: abort.signal });
    if (mode === "disconnect") subject.disconnect();
    if (mode === "abort") abort.abort();
    if (mode === "revoked") subject.settings({ islandBotIds: [] });
    const result = await pending;
    assert.equal(result.type, "local.result"); assert.equal(result.outcome.status, "unknown");
    assert.equal(subject.calls.length, 1); assert.equal(subject.statuses.size, 0);
    assert.equal(JSON.stringify(result).includes("private-sentinel"), false);
  }
});
