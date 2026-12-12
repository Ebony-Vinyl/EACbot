import assert from "node:assert/strict";
import test from "node:test";
import { createDaozaiAuthority } from "./daozai-authority.mjs";

function fixture() {
  let identity = { key: "local-A", origin: "http://127.0.0.1:49301", local: true };
  const contents = { mainFrame: { url: `${identity.origin}/` }, getURL() { return this.mainFrame.url; }, isDestroyed: () => false, isLoadingMainFrame: () => false };
  const window = { webContents: contents, isDestroyed: () => false };
  const authority = createDaozaiAuthority({ mainWindow: () => window, identity: () => identity, capabilities: () => ["open", "workspace.snapshot"] });
  const event = { sender: contents, senderFrame: contents.mainFrame };
  return { authority, contents, event, identity: value => { identity = value; }, origin: identity.origin };
}

test("authority accepts only the current owner's main frame, origin, generation and capability", () => {
  const { authority, contents, event } = fixture();
  const binding = authority.bind(contents);
  assert.deepEqual(authority.assertSender(event, binding.generation, "open"), binding);
  assert.throws(() => authority.assertSender(event, binding.generation, "stop"));
  assert.deepEqual(authority.bind(contents), binding);
});

for (const scenario of ["rail", "viewer", "iframe", "window", "missing-frame", "blank", "opaque", "old", "future", "nan", "string", "loading", "destroyed", "detached", "remote"]) {
  test(`authority refuses ${scenario}`, () => {
    const { authority, contents, event, identity, origin } = fixture();
    const binding = authority.bind(contents);
    let generation = binding.generation;
    if (scenario === "rail") contents.mainFrame.url = `${origin}/rail`;
    if (scenario === "viewer") contents.mainFrame.url = `${origin}/viewer`;
    if (scenario === "iframe") event.senderFrame = { url: `${origin}/` };
    if (scenario === "window") event.sender = { ...contents };
    if (scenario === "missing-frame") delete event.senderFrame;
    if (scenario === "blank") contents.mainFrame.url = "about:blank";
    if (scenario === "opaque") contents.mainFrame.url = "data:text/html,fixture";
    if (scenario === "old") generation -= 1;
    if (scenario === "future") generation += 1;
    if (scenario === "nan") generation = NaN;
    if (scenario === "string") generation = String(generation);
    if (scenario === "loading") contents.isLoadingMainFrame = () => true;
    if (scenario === "destroyed") contents.isDestroyed = () => true;
    if (scenario === "detached") contents.mainFrame.detached = true;
    if (scenario === "remote") identity({ key: "remote", origin, local: false });
    assert.throws(() => authority.assertSender(event, generation));
  });
}

test("A to B and back cannot restore an old generation or its asynchronous response", async () => {
  const { authority, contents, event, identity, origin } = fixture();
  const first = authority.bind(contents);
  const completion = Promise.resolve().then(() => authority.assertSender(event, first.generation));
  identity({ key: "local-B", origin, local: true });
  assert.equal(authority.current(), null);
  const second = authority.bind(contents);
  assert.ok(second.generation > first.generation);
  assert.notEqual(second.workspaceId, first.workspaceId);
  await assert.rejects(completion);
  identity({ key: "local-A", origin, local: true });
  assert.equal(authority.current(), null);
  const third = authority.bind(contents);
  assert.ok(third.generation > second.generation);
  assert.throws(() => authority.assertSender(event, first.generation));
});

test("authority rejects snapshot replay and future response sequences", () => {
  const { authority, contents, event } = fixture();
  const binding = authority.bind(contents);
  const snapshot = { ...binding, type: "workspace.snapshot", sequence: 1 };
  assert.equal(authority.accept(event, snapshot, "workspace.snapshot").ok, true);
  assert.equal(authority.accept(event, snapshot, "workspace.snapshot").ok, false);
  assert.equal(authority.accept(event, { ...snapshot, type: "action.result", sequence: 2 }).ok, false);
});
