import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetStops, noteRuntimeTurn, sendStop } from "@/lib/stop-turn";
import { noteTurnEvent, resetTurnLive } from "@/state/turn-status";
import type { RuntimeEvent } from "../../../shared/runtime-events";
import type { DaozaiActionRequest } from "../../../shared/daozai";
import type { AppState } from "@/state/store";
import { handleBotAction } from "./attention-adapter";

const event = (turnId: string) => ({ type: "turn.started", threadId: "thread", turnId }) as RuntimeEvent;
beforeEach(() => { forgetStops(); resetTurnLive(); });
describe("exact turn stop", () => {
  it("sends the snapshot turn id after a new live turn starts", () => {
    noteRuntimeTurn(event("new-turn"));
    const api = vi.fn(async (_path: string, _init?: RequestInit) => ({ outcome: "already-stopped" }));
    sendStop(api, { type: "interrupt", botId: "bot", threadId: "thread", turnId: "old-turn" }, vi.fn());
    expect(JSON.parse(api.mock.calls[0]![1]!.body as string)).toEqual({ threadId: "thread", turnId: "old-turn" });
  });
  it("refuses a stale island turn before dispatching stop", async () => {
    noteTurnEvent(event("new-turn"));
    const state = { bots: [{ id: "bot", threadId: "thread" }], groups: [] } as unknown as AppState;
    const action = { operation: "stop", target: { kind: "bot-thread", botId: "bot", threadId: "thread" }, preconditions: { expectedExecution: { turnId: "old-turn" } } } as DaozaiActionRequest;
    expect((await handleBotAction(action, state, vi.fn())).error?.code).toBe("precondition_mismatch");
  });
  it("accepts only new quick asks and never invents a queue receipt", async () => {
    const state = { bots: [{ id: "bot", threadId: "thread" }], groups: [] } as unknown as AppState;
    const dispatch = vi.fn();
    const action = { operation: "quick-ask", actionId: "ask", text: "Hello", mode: "new", target: { kind: "bot-thread", botId: "bot", threadId: "thread" }, preconditions: {} } as DaozaiActionRequest;
    expect((await handleBotAction(action, state, dispatch)).status).toBe("accepted");
    expect(dispatch).toHaveBeenCalledTimes(1);
    for (const mode of ["continue", "queue"] as const) expect((await handleBotAction({ ...action, mode } as DaozaiActionRequest, state, dispatch)).error?.code).toBe("unsupported_capability");
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});
