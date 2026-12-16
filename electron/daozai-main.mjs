import { randomUUID } from "node:crypto";
import { encodeFrame, isSafeIdentifier, safeInteger, wireError } from "./daozai-wire.mjs";

const installations = new WeakMap();
const namespace = type => `daozai:${type}`;
const currentWindow = value => typeof value === "function" ? value() : value;
const islandOperations = Object.freeze([
  "todo.list", "todo.add", "todo.complete", "focus.status", "focus.start", "focus.pause", "focus.reset", "device.summary", "shelf.list-shared",
]);
const islandIdentifier = isSafeIdentifier;
const islandFailure = (message, unknown = false) => ({ protocol: 1, type: "local.result", id: randomUUID(),
  workspaceId: message?.workspaceId, generation: message?.generation, sequence: message?.sequence,
  requestId: message?.requestId, operation: message?.operation,
  outcome: { status: unknown ? "unknown" : "failed", error: { code: unknown ? "result_unknown" : "desktop_unavailable",
    message: unknown ? "Desktop island outcome is unknown; inspect state before retrying." : "Desktop island is unavailable or not granted." } } });

export function createDaozaiIslandAdapter({ prefs, authority, processManager, identity = () => null, environments = () => [], timeoutMs = 15000 }) {
  let closed = false;
  const listeners = new Set(), pending = new Set();
  const binding = env => {
    if (closed) return null;
    try {
      const settings = prefs.get(), scope = authority.current(), current = identity();
      if (!settings.enabled || !settings.allowLocalTools || !Array.isArray(settings.islandBotIds) || !settings.islandBotIds.length
        || !settings.islandBotIds.every(islandIdentifier) || !scope || !current || !env
        || !islandIdentifier(current.environmentId) || !islandIdentifier(current.person)
        || !current.environment || current.environment.id !== env.id || current.environment.origin !== env.origin
        || (env.environmentId !== undefined && current.environmentId !== env.environmentId)
        || current.workspaceId !== scope.workspaceId || current.generation !== scope.generation
        || !safeInteger(scope.sequence) || !safeInteger(scope.generation)) return null;
      return { ...scope, environmentId: current.environmentId, person: current.person,
        grants: [...new Set(settings.islandBotIds)].map(botId => ({ botId, operations: [...islandOperations] })) };
    } catch { return null; }
  };
  const authorized = (message, context) => {
    if (!context || !islandIdentifier(context.botId) || !islandIdentifier(context.desktopId)) return null;
    try {
      for (const env of environments()) {
        const current = binding(env);
        if (current && context.environmentId === current.environmentId && context.person === current.person
          && message.workspaceId === current.workspaceId && message.generation === current.generation
          && safeInteger(message.sequence) && message.sequence <= current.sequence
          && current.grants.some(grant => grant.botId === context.botId && grant.operations.includes(message.operation))) return current;
      }
    } catch {}
    return null;
  };
  const releaseMessages = processManager.onMessage?.(message => {
    if (closed || message?.type !== "native.event" || !encodeFrame(message).ok) return;
    for (const env of environments()) {
      const current = binding(env);
      if (!current || message.workspaceId !== current.workspaceId || message.generation !== current.generation || message.sequence > current.sequence) continue;
      for (const listener of listeners) try { listener(env, message); } catch {}
    }
  }) ?? (() => {});
  return {
    binding,
    requestLocal: async (message, context) => {
      if (message?.type !== "local.request" || !encodeFrame(message).ok || !authorized(message, context)) return islandFailure(message);
      if (context.signal?.aborted || !processManager.status().ready) return islandFailure(message);
      let deadline, releaseStatus = () => {}, cancel;
      const interrupted = new Promise(resolve => {
        cancel = () => resolve(islandFailure(message, true));
        pending.add(cancel);
        deadline = setTimeout(cancel, timeoutMs);
        context.signal?.addEventListener("abort", cancel, { once: true });
        releaseStatus = processManager.onStatus?.(state => { if (!state.ready) cancel(); }) ?? (() => {});
      });
      try {
        const result = await Promise.race([interrupted, processManager.requestLocal(message)]);
        const current = authorized(message, context);
        if (!current || context.signal?.aborted || !processManager.status().ready || result?.type !== "local.result" || !encodeFrame(result).ok
          || result.workspaceId !== message.workspaceId || result.generation !== message.generation || result.requestId !== message.requestId
          || result.operation !== message.operation || result.sequence > current.sequence || !["completed", "failed", "rejected", "unknown"].includes(result.outcome?.status)) return islandFailure(message, true);
        return result;
      } catch { return islandFailure(message, true); }
      finally {
        clearTimeout(deadline);
        pending.delete(cancel);
        context.signal?.removeEventListener("abort", cancel);
        releaseStatus();
      }
    },
    onNativeEvent: listener => {
      if (closed || typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () => {
      closed = true;
      for (const cancel of pending) cancel();
      pending.clear(); listeners.clear(); releaseMessages();
    },
  };
}

export function installDaozai({ app, ipcMain, prefs, authority, processManager, mainWindow, islandIdentity = () => null, islandEnvironments = () => [] }) {
  const existing = installations.get(ipcMain);
  if (existing) return existing;
  let closed = false, actionOwner = null, boundScope = null, resetGeneration = null;
  const island = createDaozaiIslandAdapter({ prefs, authority, processManager, identity: islandIdentity, environments: islandEnvironments });
  const channels = [], subscriptions = [], windows = new Map();
  const owner = () => currentWindow(mainWindow);
  const safe = callback => async (event, ...args) => {
    if (closed) return wireError("desktop_unavailable");
    try { return await callback(event, ...args); } catch { return wireError("desktop_unavailable"); }
  };
  const handle = (name, callback) => { channels.push(namespace(name)); ipcMain.handle(namespace(name), safe(callback)); };
  const tell = state => {
    const window = owner();
    if (!window || window.isDestroyed?.()) return;
    const contents = window.webContents;
    try {
      authority.assertOwner({ sender: contents, senderFrame: contents.mainFrame });
      contents.send(namespace("desktop:status-changed"), state);
      const binding = authority.current();
      if (binding) contents.send(namespace("workspace:status-changed"), { ...state, workspaceId: binding.workspaceId, generation: binding.generation });
    } catch {}
  };
  const validate = (event, message, expected, capability) => {
    const encoded = encodeFrame(message);
    if (!encoded.ok) return encoded;
    if (message.type !== expected) return wireError("unknown_type");
    const binding = authority.assertSender(event, message.generation, capability);
    if (message.workspaceId !== binding.workspaceId || (expected === "workspace.snapshot"
      ? message.sequence <= binding.sequence : message.sequence > binding.sequence)) return wireError("stale_generation");
    return { ok: true };
  };
  const localOperationAllowed = operation => prefs.get().allowLocalTools && [
    "todo.list", "todo.add", "todo.complete", "calendar.list", "focus.status", "focus.start", "focus.pause", "focus.reset", "device.summary", "shelf.list-shared",
  ].includes(operation);
  const synchronizeBinding = binding => {
    if (boundScope?.workspaceId === binding.workspaceId && boundScope.generation === binding.generation) return { ok: true };
    if (resetGeneration !== binding.generation) {
      const reset = processManager.reset({ ...binding, reason: "rebind" });
      if (reset.ok === false && processManager.status().ready) return reset;
      resetGeneration = binding.generation;
    }
    boundScope = binding; actionOwner = null;
    return { ok: true };
  };
  handle("desktop:status", event => { authority.assertOwner(event); return processManager.status(); });
  handle("desktop:get-prefs", async event => {
    if (closed) return;
    authority.assertOwner(event);
    const value = await prefs.get();
    if (closed || event.sender?.isDestroyed?.()) return;
    return value;
  });
  handle("desktop:set-prefs", async (event, patch) => {
    authority.assertOwner(event);
    const result = prefs.set(patch);
    if (!result.ok) return result;
    if (!result.prefs.enabled) { authority.reset("disabled"); await processManager.stop("disabled"); }
    else processManager.start();
    tell(processManager.status());
    return result;
  });
  handle("desktop:start", event => {
    authority.assertOwner(event);
    const result = prefs.set({ enabled: true });
    return result.ok ? processManager.start() : result;
  });
  handle("desktop:stop", async event => {
    authority.assertOwner(event);
    const result = prefs.set({ enabled: false });
    if (!result.ok) return result;
    authority.reset("disabled");
    return processManager.stop("disabled");
  });
  handle("workspace:bind", event => {
    authority.assertOwner(event);
    const binding = authority.bind(event.sender), synced = synchronizeBinding(binding);
    return synced.ok ? { workspaceId: binding.workspaceId, generation: binding.generation } : synced;
  });
  handle("workspace:publish", (event, message) => {
    const checked = validate(event, message, "workspace.snapshot", "workspace.snapshot");
    if (!checked.ok) return checked;
    if (!prefs.get().enabled) return wireError("desktop_unavailable");
    const connection = message.snapshot?.connection;
    if (!connection || connection.workspaceId !== message.workspaceId || connection.generation !== message.generation || connection.sequence !== message.sequence) return wireError();
    const sent = processManager.publish(message);
    return sent.ok ? authority.accept(event, message, "workspace.snapshot") : sent;
  });
  handle("workspace:on-action", (event, generation, enabled) => {
    const binding = authority.assertSender(event, generation);
    actionOwner = enabled === true ? { ...binding, sender: event.sender, frame: event.senderFrame } : null;
    return { ok: true };
  });
  handle("workspace:action-result", (event, message) => {
    const checked = validate(event, message, "action.result");
    return checked.ok ? processManager.actionResult(message) : checked;
  });
  handle("workspace:local-request", async (event, message) => {
    const checked = validate(event, message, "local.request", message?.operation);
    if (!checked.ok) return checked;
    if (!prefs.get().enabled || !localOperationAllowed(message.operation)) return wireError("unsupported_capability");
    const result = await processManager.requestLocal(message);
    authority.assertSender(event, message.generation, message.operation);
    return authority.current()?.workspaceId === message.workspaceId ? result : wireError("stale_generation");
  });
  handle("workspace:local-result", (event, message) => {
    const checked = validate(event, message, "local.result", message?.operation);
    return checked.ok && localOperationAllowed(message.operation) ? processManager.localResult(message) : checked.ok ? wireError("unsupported_capability") : checked;
  });
  subscriptions.push(authority.onReset(state => {
    actionOwner = boundScope = null;
    resetGeneration = state.generation;
    processManager.reset(state);
    tell(processManager.status());
  }));
  subscriptions.push(processManager.onStatus(tell));
  subscriptions.push(processManager.onAction(request => {
    if (!actionOwner || !prefs.get().enabled) return false;
    try {
      const binding = authority.assertSender({ sender: actionOwner.sender, senderFrame: actionOwner.frame }, request.generation, request.operation);
      const settings = prefs.get();
      if (request.workspaceId !== binding.workspaceId || request.sequence > binding.sequence
        || (["focus", "todo"].includes(request.operation) && !settings.allowLocalTools)
        || (request.operation === "file-handoff" && !settings.allowFileHandoff)) return false;
      actionOwner.sender.send(namespace("workspace:action"), request);
      return true;
    } catch { return false; }
  }));
  const attachWindow = window => {
    if (closed || !window || windows.has(window)) return;
    const contents = window.webContents, cleanup = [];
    const listen = (target, event, listener) => { target.on(event, listener); cleanup.push(() => target.removeListener(event, listener)); };
    listen(contents, "did-start-navigation", (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) authority.reset("rebind");
    });
    listen(contents, "render-process-gone", () => authority.reset("disconnected"));
    listen(contents, "did-stop-loading", () => {
      if (owner() !== window) return;
      try {
        synchronizeBinding(authority.bind(contents));
        if (prefs.get().enabled) processManager.start();
        tell(processManager.status());
      } catch {}
    });
    listen(window, "closed", () => {
      authority.reset("disconnected");
      void processManager.stop("host-unavailable");
      for (const release of cleanup) release();
      windows.delete(window);
    });
    windows.set(window, cleanup);
  };
  let closing = null;
  const close = () => {
    if (closing) return closing;
    if (closed) return Promise.resolve();
    closed = true; island.close(); authority.reset("disconnected");
    for (const release of subscriptions) release();
    for (const cleanup of windows.values()) for (const release of cleanup) release();
    windows.clear();
    for (const channel of channels) ipcMain.removeHandler(channel);
    app.removeListener?.("before-quit", close);
    closing = Promise.resolve(processManager.stop("quit"));
    return closing;
  };
  app.on("before-quit", close);
  const installed = { attachWindow, close, reset: reason => authority.reset(reason), island };
  installations.set(ipcMain, installed);
  attachWindow(owner());
  return installed;
}
