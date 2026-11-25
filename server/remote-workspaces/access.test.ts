import { describe, expect, it } from "vitest";
import { resolveWorkspaceAccess, resolveWorkspaceIdentity, supportsWorkspaceCapability } from "./access.ts";
import type { RemoteWorkspaceSnapshot } from "../../shared/remote-workspace.ts";

const snapshot: RemoteWorkspaceSnapshot = {
  hostId: "remote-a", workspaceId: "work-a", revision: 2, state: "ready", capabilities: ["files", "terminal"],
};
const request = { authorized: true, target: { hostId: "remote-a", workspaceId: "work-a" }, expectedRevision: 2, snapshot, capability: "files" as const };

describe("remote workspace access", () => {
  it("returns an explicit remote address", () => {
    expect(resolveWorkspaceAccess(request)).toEqual({ allowed: true, target: request.target, revision: 2 });
  });
  it("does not expose target state to an unauthorized caller", () => {
    expect(resolveWorkspaceAccess({ ...request, authorized: false, expectedRevision: 0 })).toEqual({ allowed: false, reason: "forbidden" });
  });
  it("refuses a request pinned before restart", () => {
    expect(resolveWorkspaceAccess({ ...request, expectedRevision: 1 })).toEqual({ allowed: false, reason: "stale-revision" });
  });
  it("never substitutes another host or the local machine", () => {
    for (const hostId of ["", "remote-b"]) {
      expect(resolveWorkspaceAccess({ ...request, target: { ...request.target, hostId } })).toEqual({ allowed: false, reason: "target-mismatch" });
    }
  });
  it("does not infer desktop capability from a reachable terminal", () => {
    expect(resolveWorkspaceAccess({ ...request, capability: "desktop" })).toEqual({ allowed: false, reason: "unsupported" });
  });
  it("refuses operations while stopping", () => {
    expect(resolveWorkspaceAccess({ ...request, snapshot: { ...snapshot, state: "stopping" } })).toEqual({ allowed: false, reason: "not-ready" });
  });
});

it("rejects a missing or reassigned workspace before using its capabilities", () => {
  expect(resolveWorkspaceIdentity({ ...request, snapshot: undefined })).toEqual({ allowed: false, reason: "target-mismatch" });
  expect(resolveWorkspaceIdentity({ ...request, snapshot: { ...snapshot, workspaceId: "reassigned" } })).toEqual({ allowed: false, reason: "target-mismatch" });
  expect(resolveWorkspaceIdentity({ ...request, snapshot: { ...snapshot, revision: 3 } })).toEqual({ allowed: false, reason: "stale-revision" });
});

it("requires verified desktop readiness for visual and model tools", () => {
  const status = { ready: true, managed: true, container_id: "container", sshAlias: "owned", desktopReady: false };
  expect(supportsWorkspaceCapability(status, "files")).toBe(true);
  expect(supportsWorkspaceCapability(status, "terminal")).toBe(true);
  expect(supportsWorkspaceCapability(status, "desktop")).toBe(false);
  expect(supportsWorkspaceCapability(status, "computer-mcp")).toBe(false);
  expect(supportsWorkspaceCapability({ ...status, desktopReady: true }, "desktop")).toBe(true);
  for (const patch of [{ ready: false }, { managed: false }, { container_id: "" }, { sshAlias: "" }]) {
    expect(supportsWorkspaceCapability({ ...status, ...patch }, "terminal")).toBe(false);
  }
});
