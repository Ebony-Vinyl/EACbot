import { expect, it } from "vitest";
import { remoteViewerLease } from "./viewer-lease.ts";
it("revokes a viewer when its host assignment changes", () => {
  let alias = "a";
  const live = remoteViewerLease({ target: "vps/b", botId: "b", backend: "vps", alias, currentAlias: () => alias, currentBackend: () => "vps", ownsLease: () => true });
  expect(live?.()).toBe(true);
  alias = "other";
  expect(live?.()).toBe(false);
});
it("refuses another bot and closes after control is released", () => {
  let held = true;
  const input = { target: "vps/b", botId: "b", backend: "vps", alias: "a", currentAlias: () => "a", currentBackend: () => "vps", ownsLease: () => held };
  expect(remoteViewerLease({ ...input, target: "vps/other" })).toBeUndefined();
  const live = remoteViewerLease(input);
  held = false;
  expect(live?.()).toBe(false);
});
it("revokes a bound bot viewer when binding, revision or lease changes", async () => {
  const { boundRemoteViewerLease } = await import("./viewer-lease.ts");
  let binding: { id: string; revision: number } | undefined = { id: "workspace", revision: 3 };
  let owned = true;
  const input = { target: "vps/bot", botId: "bot", workspaceId: "workspace", revision: 3, current: () => binding, currentBackend: () => "vps", ownsLease: () => owned };
  const live = boundRemoteViewerLease(input)!;
  expect(live()).toBe(true);
  binding = { id: "other", revision: 3 }; expect(live()).toBe(false);
  binding = { id: "workspace", revision: 4 }; expect(live()).toBe(false);
  binding = { id: "workspace", revision: 3 }; owned = false; expect(live()).toBe(false);
  owned = true; binding = undefined; expect(live()).toBe(false);
  binding = { id: "workspace", revision: 3 };
  expect(boundRemoteViewerLease({ ...input, target: "vps/other-bot" })).toBeUndefined();
});
