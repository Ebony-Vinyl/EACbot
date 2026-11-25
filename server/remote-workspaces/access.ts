import type { RemoteWorkspaceSnapshot, RemoteWorkspaceTarget } from "../../shared/remote-workspace.ts";

export type WorkspaceCapability = RemoteWorkspaceSnapshot["capabilities"][number];
export type WorkspaceAccessResult =
  | { readonly allowed: true; readonly target: RemoteWorkspaceTarget; readonly revision: number }
  | { readonly allowed: false; readonly reason: "forbidden" | "target-mismatch" | "stale-revision" | "not-ready" | "unsupported" };

export function resolveWorkspaceAccess(input: {
  readonly authorized: boolean;
  readonly target: RemoteWorkspaceTarget;
  readonly expectedRevision: number;
  readonly snapshot: RemoteWorkspaceSnapshot;
  readonly capability: WorkspaceCapability;
}): WorkspaceAccessResult {
  const identity = resolveWorkspaceIdentity(input);
  if (!identity.allowed) return identity;
  const { snapshot } = input;
  if (snapshot.state !== "ready") return { allowed: false, reason: "not-ready" };
  if (!snapshot.capabilities.includes(input.capability)) return { allowed: false, reason: "unsupported" };
  return { allowed: true, target: { hostId: snapshot.hostId, workspaceId: snapshot.workspaceId }, revision: snapshot.revision };
}

export function resolveWorkspaceIdentity(input: {
  readonly authorized: boolean;
  readonly target: RemoteWorkspaceTarget;
  readonly expectedRevision: number;
  readonly snapshot: (RemoteWorkspaceTarget & { readonly revision: number }) | undefined;
}): WorkspaceAccessResult {
  if (!input.authorized) return { allowed: false, reason: "forbidden" };
  const { target, snapshot } = input;
  if (!snapshot || !target.hostId || !target.workspaceId || target.hostId !== snapshot.hostId || target.workspaceId !== snapshot.workspaceId) {
    return { allowed: false, reason: "target-mismatch" };
  }
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || input.expectedRevision !== snapshot.revision) {
    return { allowed: false, reason: "stale-revision" };
  }
  return { allowed: true, target: { hostId: snapshot.hostId, workspaceId: snapshot.workspaceId }, revision: snapshot.revision };
}

export function supportsWorkspaceCapability(status: {
  readonly ready: boolean;
  readonly managed: boolean;
  readonly container_id?: string | null;
  readonly sshAlias?: string | null;
  readonly desktopReady?: boolean;
}, capability: WorkspaceCapability): boolean {
  if (!status.ready || !status.managed || !status.container_id || !status.sshAlias) return false;
  return capability !== "desktop" && capability !== "computer-mcp" || status.desktopReady === true;
}
