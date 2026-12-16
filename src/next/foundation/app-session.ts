import type { SessionState } from "../../lib/session.ts";
import { setAppSession } from "../../../packages/client-runtime/http";

export function adoptAppSession(state: SessionState): void {
  if ((state.kind !== "loopback" && state.kind !== "session") || state.coreAccess === undefined) return;
  const local = state.kind === "loopback";
  setAppSession(state.coreAccess && (local ? state.trust !== "service" : state.scopes.includes("admin") && !state.team && !state.cloudGuest)
    ? {
      id: local ? "loopback" : state.id, label: local ? "Desktop" : state.label, scope: "owner",
      expiresAt: local ? null : new Date(state.expiresAt).toISOString(),
    }
    : null);
}
