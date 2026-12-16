/** The contract every native agent transport implements. It reports only
 * structured events; a terminal it opens reports terminal status separately. */
import type { AgentDescriptor, AgentKind } from "./agents.ts";
import type { AdapterEvent } from "./events.ts";
import type { ModelRef } from "./agents.ts";

export interface AdapterStartRequest {
  readonly persona?:string;
  readonly openProposals?: (id:string,run:string)=>Promise<{url:string;token:string;revoke():void;close():void}|undefined>;
  readonly privateCheck?: boolean;
  readonly mcpFiles?: readonly string[];
  readonly qqGuest?: boolean;
  readonly guestKey?: string;
  readonly worker?: boolean;
  readonly readOnlyResume?: boolean;
  readonly afterSequence?: number;
  readonly agentInstanceId?: string;
  readonly policy?: { readonly workspaceId: string; readonly cwd: string; readonly permissions: "native-default" };
  readonly missionId: string;
  readonly runId: string;
  readonly prompt: string;
  readonly model?: ModelRef;
  readonly environmentId: string;
  readonly resumeFromSessionId?: string;
  readonly resumeOfRunId?: string;
  readonly attempt: number;
}

export interface AdapterHandle {
  readonly runId: string;
  readonly nativeSessionId?: string;
}

export interface AdapterSink {
  emit(event: AdapterEvent): void;
}

/** `delivered` confirms native acceptance; `indeterminate` must never be retried automatically. */
export interface NativeResponseDelivery {
  readonly status: "delivered" | "unavailable" | "indeterminate";
}

export interface NativeApprovalDecision {
  readonly behavior: "allow" | "deny" | "answer";
  readonly message?: string;
}

export interface AgentAdapter {
  readonly readOnlyResume?: boolean;
  readonly kind: AgentKind;
  describe(): AgentDescriptor;
  start(request: AdapterStartRequest, sink: AdapterSink): Promise<AdapterHandle>;
  steer(runId: string, input: string, commandId: string): Promise<{ accepted: boolean; reason?: string }>;
  interrupt(runId: string, reason?: string): Promise<{ resumable: boolean }>;
  resume(request: AdapterStartRequest, sink: AdapterSink): Promise<AdapterHandle>;
  cancel(runId: string, reason?: string): Promise<void>;
  respondApproval?(runId: string, requestId: string, decision: NativeApprovalDecision): Promise<NativeResponseDelivery>;
  submitInput?(runId: string, requestId: string, input: string): Promise<NativeResponseDelivery>;
  dispose?(): Promise<void>;
}

export interface AdapterRegistry {
  get(kind: AgentKind): AgentAdapter | undefined;
  list(): readonly AgentAdapter[];
}
