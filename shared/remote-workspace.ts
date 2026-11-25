/** Remote execution addresses are explicit: an absent host never means this computer. */
export interface RemoteWorkspaceTarget {
  readonly hostId: string;
  readonly workspaceId: string;
}

/** Observed workspace state; SSH reachability alone cannot establish desktop readiness. */
export type RemoteWorkspaceState = "unknown" | "stopped" | "starting" | "ready" | "stopping" | "failed";

/** A revision fences requests issued before a workspace restart or reassignment. */
export interface RemoteWorkspaceSnapshot extends RemoteWorkspaceTarget {
  readonly revision: number;
  readonly state: RemoteWorkspaceState;
  readonly capabilities: readonly ("terminal" | "files" | "desktop" | "computer-mcp")[];
}
