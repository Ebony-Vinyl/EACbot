import { expect, it, vi } from "vitest";
import { DesktopSessions } from "./desktop-sessions.ts";
it("releases abandoned control once and refuses late renewal", () => {
  let now = 0;
  const sessions = new DesktopSessions({ now: () => now, ttlMs: 100 });
  const release = vi.fn();
  try {
    const id = sessions.create({ ownerId: "user", hostId: "host", workspaceId: "workspace", release });
    now = 100;
    expect(sessions.renew(id, "user", "host", "workspace")).toBe(false);
    sessions.sweep();
    expect(release).toHaveBeenCalledOnce();
  } finally { sessions.dispose(); }
});
it("binds renewal and closure to the originating user and target", () => {
  const sessions = new DesktopSessions();
  const release = vi.fn();
  try {
    const id = sessions.create({ ownerId: "a", hostId: "h", workspaceId: "w", release });
    expect(sessions.renew(id, "b", "h", "w")).toBe(false);
    expect(sessions.renew(id, "a", "other", "w")).toBe(false);
    expect(sessions.close(id, "b")).toBe(false);
    expect(release).not.toHaveBeenCalled();
    sessions.closeOwner("a");
    expect(release).toHaveBeenCalledOnce();
  } finally { sessions.dispose(); }
});
it("refuses renewal and releases control after the host binding is invalidated", () => {
  let valid = true;
  const sessions = new DesktopSessions();
  const release = vi.fn();
  try {
    const id = sessions.create({ ownerId: "u", hostId: "h", workspaceId: "w", release, valid: () => valid });
    valid = false;
    expect(sessions.renew(id, "u", "h", "w")).toBe(false);
    expect(release).toHaveBeenCalledOnce();
  } finally { sessions.dispose(); }
});
