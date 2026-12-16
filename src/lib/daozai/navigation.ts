import { useSyncExternalStore } from "react";
import type { Dispatch } from "react";
import type { Action } from "@/state/store";
import { openInbox } from "@/state/inbox";
import type { DaozaiTarget } from "../../../shared/daozai";

export type DaozaiNavigation = { kind:"workbench"; nonce:number } | { kind: "mission"; missionId: string | null; creating: boolean; nonce: number } | { kind: "herdr"; sessionId: string; terminal: boolean; nonce: number } | null;
let current: DaozaiNavigation = null;
const listeners = new Set<() => void>();
const publish = (value: DaozaiNavigation) => { current = value; for (const listener of listeners) listener(); };
export const currentDaozaiNavigation = () => current;
export const subscribeDaozaiNavigation = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useDaozaiNavigation = () => useSyncExternalStore(subscribeDaozaiNavigation, currentDaozaiNavigation, currentDaozaiNavigation);
export function openWorkbenchTab(tasks: boolean) {
  if (tasks) selectMission(null);
  else publish({kind:"workbench",nonce:(current?.nonce ?? 0)+1});
}

export function selectMission(missionId: string | null, creating = false): void {
  publish({ kind: "mission", missionId, creating, nonce: (current?.nonce ?? 0) + 1 });
}

export function openDaozaiTarget(target: DaozaiTarget, dispatch: Dispatch<Action>): void {
  switch (target.kind) {
    case "bot-thread":
      dispatch({ type: "select", id: target.botId });
      dispatch({ type: "switchTask", botId: target.botId, threadId: target.threadId });
      return;
    case "group-thread":
      dispatch({ type: "select", id: target.groupId });
      dispatch({ type: "switchGroupTask", groupId: target.groupId, threadId: target.threadId });
      return;
    case "mission":
      selectMission(target.missionId);
      dispatch({ type: "showNewPage", page: "workbench" });
      return;
    case "herdr":
      publish({ kind: "herdr", sessionId: target.sessionId, terminal: true, nonce: (current?.nonce ?? 0) + 1 });
      dispatch({ type: "showNewPage", page: "workbench" });
      return;
    case "routine": dispatch({ type: "showRoutines", routineId: target.routineId, section: target.runId ? "logs" : "schedule" }); return;
    case "task": dispatch({ type: "showTaskCenter" }); return;
    case "inbox": openInbox({ reading: target.rowId }); return;
  }
}
