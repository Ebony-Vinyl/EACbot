import { expect, it, vi } from "vitest";
import { currentDaozaiNavigation, openDaozaiTarget } from "./navigation";
vi.mock("@/state/inbox", () => ({ openInbox: vi.fn() }));

it("navigates to the exact mission or session through root state", () => {
  const dispatch = vi.fn();
  openDaozaiTarget({ kind: "mission", missionId: "mission-a", runId: "run-a" }, dispatch);
  expect(currentDaozaiNavigation()).toMatchObject({ kind: "mission", missionId: "mission-a", creating: false });
  expect(dispatch).toHaveBeenLastCalledWith({ type: "showNewPage", page: "hermes" });
  openDaozaiTarget({ kind: "herdr", sessionId: "session-a", executionId: "3" }, dispatch);
  expect(currentDaozaiNavigation()).toMatchObject({ kind: "herdr", sessionId: "session-a", terminal: true });
  expect(dispatch).toHaveBeenLastCalledWith({ type: "showNewPage", page: "herdr" });
});

it("opens a group thread through its group rather than its speaking bot", () => {
  const dispatch = vi.fn();
  openDaozaiTarget({ kind: "group-thread", groupId: "group-a", threadId: "thread-a", speakerBotId: "bot-a" }, dispatch);
  expect(dispatch.mock.calls).toEqual([[{ type: "select", id: "group-a" }], [{ type: "switchGroupTask", groupId: "group-a", threadId: "thread-a" }]]);
});
