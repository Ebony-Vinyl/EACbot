import { expect, it, vi } from "vitest";
import { herdrApi } from "./herdr-api";
const fixture = vi.hoisted(() => ({ request: vi.fn(async () => ({})) }));
vi.mock("../../../packages/client-runtime/api", () => ({ apiClient: () => ({ request: fixture.request }), newCommandId: () => "fixture-command" }));
it("names command identity, execution and explicit confirmation for every Herdr mutation", async () => {
  await herdrApi.send("session/a", "hello"); await herdrApi.interrupt("session/a", 8); await herdrApi.end("session/a", true);
  expect(fixture.request.mock.calls).toEqual([
    ["/herdr/sessions/session%2Fa/messages", { method: "POST", body: { text: "hello", commandId: "fixture-command" } }],
    ["/herdr/sessions/session%2Fa/interrupt", { method: "POST", body: { expectedExecutionId: 8, commandId: "fixture-command" } }],
    ["/herdr/sessions/session%2Fa/end", { method: "POST", body: { commandId: "fixture-command", confirm: true } }],
  ]);
});
