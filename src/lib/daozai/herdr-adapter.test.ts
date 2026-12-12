import { describe, expect, it, vi } from "vitest";
import type { HerdrSession } from "../../../packages/agent-protocol/herdr";
import type { DaozaiActionRequest } from "../../../shared/daozai";
import { handleHerdrAction, projectHerdrWork } from "./herdr-adapter";
import { herdrApi } from "@/next/workbench/herdr-api";

vi.mock("@/next/workbench/herdr-api", () => ({ herdrApi: { interrupt: vi.fn(async () => ({ receipt: { outcome: "stopped" } })), send: vi.fn(), list: vi.fn(async () => ({ sessions: [] })) } }));
const session = { id: "session-a", title: "Agent", createdAt: "2026-12-11T00:00:00Z", lastActivityAt: "2026-12-11T00:00:01Z", executionId: 7, executionIdentity: "herdr", running: true, needsInput: false, approvalCount: 0, approvalsSupported: true, status: "running", project: "D:\\private", nativeAddress: "terminal-secret", tool: "codex" } as HerdrSession;

describe("Herdr adapter", () => {
  it("projects aggregate state without transcript, project path or terminal address", () => {
    const result = projectHerdrWork([session]);
    expect(result[0]).toMatchObject({ target: { sessionId: session.id, executionId: "7" }, execution: { executionToken: "herdr:7" }, displayStatus: "running", capabilities: ["open", "stop"] });
    expect(JSON.stringify(result)).not.toMatch(/private|terminal-secret|messages/);
  });

  it("offers only open when execution identity or approval support is missing", () => {
    expect(projectHerdrWork([{ ...session, executionId: 0 }])[0]?.capabilities).toEqual(["open"]);
    expect(projectHerdrWork([{ ...session, approvalsSupported: false }])[0]?.capabilities).toEqual(["open"]);
  });

  it("stops exactly the named execution and rejects a previous one", async () => {
    const action = { actionId: "stop-a", target: { kind: "herdr", sessionId: session.id, executionId: "7" }, operation: "stop", preconditions: { expectedExecution: { executionToken: "herdr:7" } } } as DaozaiActionRequest;
    expect((await handleHerdrAction(action, [session])).status).toBe("completed");
    expect(herdrApi.interrupt).toHaveBeenCalledWith(session.id, 7, "stop-a");
    expect((await handleHerdrAction(action, [{ ...session, executionId: 8 }])).error?.code).toBe("precondition_mismatch");
    expect((await handleHerdrAction(action, [{ ...session, approvalsSupported: false }])).error?.code).toBe("unsupported_capability");
  });
});
