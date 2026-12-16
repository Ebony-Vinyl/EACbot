import type { AgentKind, ModelRef } from "./agents.ts";
import type { EnvironmentRef } from "./environment.ts";
import type { MissionStatus } from "./mission-status.ts";
import type { MissionQuestion } from "./events.ts";

/** An authoritative pending request, scoped by the server to the current caller. */
export interface PendingMissionApproval {
  readonly missionId: string;
  readonly approvalId: string;
  readonly requestId: string;
  readonly runId: string;
  readonly revision: number;
  readonly approvalRevision: number;
  readonly title: string;
  readonly summary: string;
  readonly kind: "approval" | "question" | "unsupported";
  readonly expiresAt?: string;
  readonly createdAt: string;
  readonly questions?: readonly MissionQuestion[];
  readonly choices?: readonly string[];
}

export interface MissionError {
  readonly code: string;
  readonly message: string;
  readonly retryable?: boolean;
}

/** A mission is one unit of delegated work. It is durable and revisioned;
 * every mutation a client makes names the revision it saw. */
export const RESUME_MESSAGE = "上次运行在中途被中断。请先检查工作区当前状态，说明哪些已完成、哪些未完成，然后等待指示，不要重复已完成的操作。";

export interface Mission {
  readonly recovery?: { runId: string; normal?: boolean; blocked?: string };
  readonly privateCheck?: boolean;
  readonly workerBotId?: string;
  readonly botId?: string;
  readonly foldGroup?: string;
  readonly botThread?: "main" | "other";
  readonly threadId?: string;
  readonly workspaceId?: string;
  readonly agentInstanceId?: string;
  readonly protocolVersion: 1;
  readonly id: string;
  /** The mission that owns the whole tree. A root mission's id is its own. */
  readonly rootMissionId: string;
  readonly parentMissionId?: string;
  readonly depth: number;
  readonly title: string;
  readonly prompt: string;
  readonly agent: AgentKind;
  readonly model?: ModelRef;
  readonly environment: EnvironmentRef;
  readonly status: MissionStatus;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** When the authority durably accepted the work. Always earlier than or
   * equal to `nativeStartedAt`; acceptance alone never completes a mission. */
  readonly acceptedAt: string;
  readonly settledAt?: string;
  readonly activeRunId?: string;
  readonly runIds: readonly string[];
  readonly childIds: readonly string[];
  readonly artifactIds: readonly string[];
  readonly approvalIds: readonly string[];
  /** Incremented once per `waiting_children` cycle that produced a wake. */
  readonly wakeGeneration: number;
  readonly error?: MissionError;
  readonly cancelReason?: string;
}

export interface MissionTreeNode {
  readonly mission: Mission;
  readonly children: readonly MissionTreeNode[];
}

export interface MissionSummary {
  readonly id: string;
  readonly rootMissionId: string;
  readonly parentMissionId?: string;
  readonly title: string;
  readonly agent: AgentKind;
  readonly status: MissionStatus;
  readonly revision: number;
  readonly updatedAt: string;
}

/** A durable message to a mission. The `wake` kind is written once per
 * `waiting_children` cycle, after every child has settled. */
export interface MissionInboxItem {
  readonly id: string;
  readonly missionId: string;
  readonly generation: number;
  readonly kind: "wake" | "child_settled" | "approval" | "note";
  readonly payload: Record<string, unknown>;
  readonly createdAt: string;
  readonly consumedAt?: string;
}
