// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({ request: vi.fn(async (path: string) => path === "/missions" ? { missions: [] } : { approvals: [] }), close: vi.fn(), open: vi.fn(), notify: undefined as undefined | ((event: { kind: string }) => void) }));
vi.mock("../../../packages/client-runtime/http", () => ({ apiClient: () => ({ request: fixture.request }), authSnapshot: () => ({ status: "paired", session: { id: "fixture-session" } }), subscribeAuth: () => () => {} }));
vi.mock("../../../packages/client-runtime/live", () => ({ connectLiveEvents: (options: { onEvent: (event: { kind: string }) => void }) => { fixture.notify = options.onEvent; fixture.open(); return { close: fixture.close }; } }));
const { missionStore, retainMissionStore } = await import("../../../packages/client-runtime/mission-store");
let release: (() => void) | undefined;
afterEach(() => { release?.(); release = undefined; vi.clearAllMocks(); });

it("keeps the authority subscription while hidden and refreshes on real events", async () => {
  release = retainMissionStore();
  await missionStore.refresh();
  fixture.request.mockClear();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fixture.close).not.toHaveBeenCalled();
  fixture.notify?.({ kind: "approval.updated" });
  await missionStore.refresh();
  expect(fixture.request).toHaveBeenCalledWith("/missions/pending-approvals");
  expect(fixture.open).toHaveBeenCalledTimes(1);
  release(); release = undefined;
  expect(fixture.close).toHaveBeenCalledTimes(1);
});
