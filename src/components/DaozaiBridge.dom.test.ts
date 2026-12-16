// @vitest-environment happy-dom
import { act, createElement as h, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaozaiSnapshot, DaozaiActionRequest } from "../../shared/daozai";
import type { DaozaiWorkspaceBridge } from "@/types/ogb";
import { DEFAULT_DAOZAI_PREFS } from "@/lib/daozai/prefs";
import { loadTaskProjection } from "@/lib/daozai/tasks";
import { loadUsageProjection } from "@/lib/daozai/usage";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn(), retainMission: vi.fn(() => vi.fn()), retainHerdr: vi.fn(() => vi.fn()), state: {}, missions: {}, herdr: {}, music: { playback: null } }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: fixture.state, dispatch: fixture.dispatch }) }));
vi.mock("@/state/inbox", () => ({ useInboxView: () => null, openInbox: vi.fn() }));
vi.mock("@/lib/music/store", () => ({ useMusic: () => fixture.music, musicStore: { getSnapshot: vi.fn(), control: vi.fn() } }));
vi.mock("../../packages/client-runtime/mission-store", () => ({ useMissionStore: () => fixture.missions, retainMissionStore: fixture.retainMission }));
vi.mock("@/next/workbench/herdr-store", () => ({ useHerdrStore: () => fixture.herdr, retainHerdrStore: fixture.retainHerdr }));
vi.mock("@/lib/daozai/snapshot", () => ({ buildDaozaiSnapshot: ({ scope }: { scope: unknown }) => ({ connection: scope, counts: { rootWorkCount: 1 } }), snapshotContentKey: (snapshot: { counts: unknown }) => JSON.stringify(snapshot.counts) }));
vi.mock("@/lib/daozai/tasks", () => ({ loadTaskProjection: vi.fn(async () => ({ state: "empty", items: [] })) }));
vi.mock("@/lib/daozai/usage", () => ({ loadUsageProjection: vi.fn(async () => ({ state: "empty", items: [] })) }));
vi.mock("@/lib/daozai/bot-adapter", () => ({ handleBotAction: vi.fn() }));
vi.mock("@/lib/daozai/mission-adapter", () => ({ handleMissionAction: vi.fn() }));
vi.mock("@/lib/daozai/herdr-adapter", () => ({ handleHerdrAction: vi.fn() }));
const { DaozaiBridge, createDaozaiCoordinator } = await import("./DaozaiBridge");

function bridgeFixture() {
  let action: ((value: DaozaiActionRequest) => void) | undefined;
  let status: ((value: { ready: boolean; workspaceId?: string; generation?: number }) => void) | undefined;
  const releaseAction = vi.fn(); const releaseStatus = vi.fn();
  const bridge = { bind: vi.fn(async () => ({ workspaceId: "fixture", generation: 1 })), publish: vi.fn(async () => ({ ok: true as const })),
    onAction: vi.fn((listener: typeof action) => { action = listener; return releaseAction; }),
    onStatus: vi.fn((listener: typeof status) => { status = listener; return releaseStatus; }), actionResult: vi.fn(async () => ({ ok: true as const })),
  } as unknown as DaozaiWorkspaceBridge;
  return { bridge, releaseAction, releaseStatus, action: (value: DaozaiActionRequest) => action?.(value), status: (value: { ready: boolean; workspaceId?: string; generation?: number }) => status?.(value) };
}
const request = (generation = 1): DaozaiActionRequest => ({ protocol: 1, id: "request", type: "action.request", actionId: "open", workspaceId: "fixture", generation, sequence: 1, operation: "open", target: { kind: "mission", missionId: "m" }, preconditions: {} });
let root: Root | undefined;
let host: HTMLDivElement | undefined;
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; host?.remove(); host = undefined; vi.useRealTimers(); delete window.ogb; });

describe("resident workspace bridge", () => {
  it("subscribes once across StrictMode mount cleanup remount and releases everything", async () => {
    const fixture = bridgeFixture();
    window.ogb = { daozaiWorkspace: fixture.bridge, daozaiDesktop: { getPrefs: vi.fn(async () => ({ ...DEFAULT_DAOZAI_PREFS, enabled: true })), onStatus: vi.fn(() => vi.fn()) } } as unknown as NonNullable<typeof window.ogb>;
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => { root!.render(h(StrictMode, null, h(DaozaiBridge))); await vi.advanceTimersByTimeAsync(0); });
    expect(fixture.bridge.onAction).toHaveBeenCalledTimes(1);
    expect(fixture.bridge.bind).toHaveBeenCalledTimes(1);
    await act(async () => { root!.unmount(); root = undefined; });
    expect(fixture.releaseAction).toHaveBeenCalledTimes(1);
    expect(fixture.releaseStatus).toHaveBeenCalledTimes(1);
  });

  it("does not bind or load any business domains when disabled", async () => {
    const bridge = bridgeFixture();
    window.ogb = { daozaiWorkspace: bridge.bridge, daozaiDesktop: { getPrefs: vi.fn(async () => DEFAULT_DAOZAI_PREFS), onStatus: vi.fn(() => vi.fn()) } } as unknown as NonNullable<typeof window.ogb>;
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => { root!.render(h(StrictMode, null, h(DaozaiBridge))); await vi.advanceTimersByTimeAsync(0); });
    expect(bridge.bridge.bind).not.toHaveBeenCalled();
    expect(fixture.retainMission).not.toHaveBeenCalled();
    expect(fixture.retainHerdr).not.toHaveBeenCalled();
    expect(loadTaskProjection).not.toHaveBeenCalled();
    expect(loadUsageProjection).not.toHaveBeenCalled();
  });

  it("coalesces changes at four publications per second and suppresses unchanged data", async () => {
    const fixture = bridgeFixture(); let count = 0;
    const controller = createDaozaiCoordinator(fixture.bridge, scope => ({ connection: scope, counts: { rootWorkCount: count } }) as DaozaiSnapshot, async () => ({ status: "completed" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.bridge.publish).toHaveBeenCalledTimes(1);
    for (let index = 0; index < 8; index += 1) { count += 1; controller.schedule(); }
    await vi.advanceTimersByTimeAsync(249); expect(fixture.bridge.publish).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(fixture.bridge.publish).toHaveBeenCalledTimes(2);
    controller.schedule(); await vi.advanceTimersByTimeAsync(250); expect(fixture.bridge.publish).toHaveBeenCalledTimes(2);
    controller.close();
  });

  it("drops an old generation action and a late result after rebinding", async () => {
    const fixture = bridgeFixture();
    let complete!: (value: { status: "completed" }) => void;
    const actOn = vi.fn(() => new Promise<{ status: "completed" }>(resolve => { complete = resolve; }));
    const controller = createDaozaiCoordinator(fixture.bridge, scope => ({ connection: scope, counts: { rootWorkCount: 1 } }) as DaozaiSnapshot, actOn);
    await vi.advanceTimersByTimeAsync(0);
    fixture.action(request(0)); expect(actOn).not.toHaveBeenCalled();
    fixture.action(request()); expect(actOn).toHaveBeenCalledTimes(1);
    vi.mocked(fixture.bridge.bind).mockResolvedValue({ workspaceId: "fixture", generation: 2 });
    fixture.status({ ready: true, workspaceId: "fixture", generation: 2 }); await vi.advanceTimersByTimeAsync(0);
    complete({ status: "completed" }); await vi.advanceTimersByTimeAsync(0);
    expect(fixture.bridge.actionResult).not.toHaveBeenCalled();
    controller.close();
  });

  it("returns complete action.result envelopes for the current generation", async () => {
    const fixture = bridgeFixture();
    const controller = createDaozaiCoordinator(fixture.bridge, scope => ({ connection: scope, counts: { rootWorkCount: 1 } }) as DaozaiSnapshot, async () => ({ status: "completed" }));
    await vi.advanceTimersByTimeAsync(0); fixture.action(request()); await vi.advanceTimersByTimeAsync(0);
    expect(fixture.bridge.actionResult).toHaveBeenCalledWith({ protocol: 1, type: "action.result", id: "result:open", actionId: "open", workspaceId: "fixture", generation: 1, sequence: 1, status: "completed" });
    controller.close();
  });
});
