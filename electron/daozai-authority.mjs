import { randomUUID } from "node:crypto";
import { CAPABILITIES, safeInteger, wireError } from "./daozai-wire.mjs";

const trustedUrl = (value, expected) => {
  try {
    const url = new URL(value), origin = new URL(expected);
    return ["http:", "https:"].includes(url.protocol) && url.origin !== "null" && url.origin === origin.origin
      && !["/rail", "/home", "/desktop-viewer", "/viewer"].some(route => url.pathname === route || url.pathname.startsWith(`${route}/`));
  } catch { return false; }
};

export function createDaozaiAuthority({ mainWindow, identity, capabilities = () => CAPABILITIES, uuid = randomUUID } = {}) {
  let generation = 1, binding = null, pendingWorkspaceId = null;
  const listeners = new Set();
  const reset = (reason = "rebind") => {
    generation += 1;
    binding = null;
    pendingWorkspaceId = uuid();
    const state = { workspaceId: pendingWorkspaceId, generation, sequence: 0, reason };
    for (const listener of listeners) listener(state);
    return state;
  };
  const owner = () => {
    const window = mainWindow?.();
    if (!window || window.isDestroyed?.()) return null;
    return window.webContents;
  };
  const context = () => {
    const state = identity?.();
    return state && state.local === true && typeof state.origin === "string" && typeof state.key === "string" ? state : null;
  };
  const current = () => {
    if (binding) {
      const state = context();
      if (!state || state.key !== binding.key || state.origin !== binding.origin || owner() !== binding.webContents
        || binding.webContents.isDestroyed?.() || binding.webContents.mainFrame !== binding.mainFrame) reset("switched");
    }
    return binding ? { workspaceId: binding.workspaceId, generation: binding.generation, sequence: binding.sequence } : null;
  };
  const assertOwner = event => {
    const contents = owner(), state = context();
    if (!contents || !state || contents.isDestroyed?.() || contents.isLoadingMainFrame?.() || !event?.senderFrame
      || event.sender !== contents || event.senderFrame !== contents.mainFrame || event.senderFrame.detached
      || event.senderFrame.isDestroyed?.() || !trustedUrl(contents.getURL(), state.origin)
      || !trustedUrl(event.senderFrame.url, state.origin)) throw new Error("Desktop bridge request refused.");
    return state;
  };
  const assertSender = (event, requestedGeneration, capability) => {
    assertOwner(event);
    const state = current();
    if (!state || !safeInteger(requestedGeneration) || requestedGeneration !== state.generation
      || event.senderFrame !== binding.mainFrame || (capability && !capabilities().includes(capability))) throw new Error("Desktop bridge request refused.");
    return state;
  };
  return {
    bind: contents => {
      const state = assertOwner({ sender: contents, senderFrame: contents?.mainFrame });
      const previous = current();
      if (previous) return previous;
      binding = { workspaceId: pendingWorkspaceId ?? uuid(), generation, sequence: 0, webContents: contents, mainFrame: contents.mainFrame, key: state.key, origin: state.origin };
      pendingWorkspaceId = null;
      return current();
    },
    assertOwner, assertSender, reset, current,
    accept: (event, message, capability) => {
      const state = assertSender(event, message?.generation, capability);
      if (message.workspaceId !== state.workspaceId || !safeInteger(message.sequence)) return wireError("stale_generation");
      if (message.type === "workspace.snapshot") {
        if (message.sequence <= binding.sequence) return wireError("stale_generation");
        binding.sequence = message.sequence;
      } else if (message.sequence > binding.sequence) return wireError("stale_generation");
      return { ok: true, value: state };
    },
    onReset: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
