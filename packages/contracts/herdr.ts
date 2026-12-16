/** A native Agent session owned by Herdr, independent of mission execution. */
export interface HerdrSession {
  id: string;
  title: string;
  project: string;
  tool: string;
  terminalId: string;
  nativeAddress?: string;
  createdAt: string;
  endedAt?: string;
  conversation: boolean;
  /** A session-local sequence incremented after each successful Herdr send. */
  executionId: number;
  /** Native terminal input can start executions outside this sequence. */
  executionIdentity: "herdr";
  lastActivityAt: string;
  status: HerdrStatus;
  running: boolean;
  needsInput: boolean;
  approvalCount: number;
  /** False means approvals must be handled in the original terminal. */
  approvalsSupported: boolean;
}
export type HerdrStatus = "unknown" | "idle" | "running" | "needs_input" | "ended";
export interface HerdrMessage { id: string; role: "user" | "assistant" | "tool"; text: string; tool?: { name: string; input: string; output?: string } }
export interface HerdrApproval { id: string; method: string; detail: string }
export interface HerdrConversation {
  messages: HerdrMessage[];
  approvals: HerdrApproval[];
  executionId: number;
  executionIdentity: "herdr";
  lastActivityAt: string;
  status: HerdrStatus;
  running: boolean;
  needsInput: boolean;
  approvalCount: number;
  approvalsSupported: boolean;
  error?: string;
  notice?: string;
}

/** Receipts are replayed within one process while their command remains among
 * the last 256 retained commands. They do not promise crash-safe exactly-once
 * delivery or completion of an Agent's work. */
export interface HerdrCommandReceipt {
  readonly receiptId: string;
  readonly commandId: string;
  readonly sessionId: string;
  readonly action: "send" | "interrupt" | "end";
  readonly executionId: number;
  readonly accepted: true;
  readonly at: string;
  readonly outcome: "accepted" | "stopped" | "exited" | "still_working" | "unknown" | "ended";
}
