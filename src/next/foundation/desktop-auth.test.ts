// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { readSessionState } from "../../lib/session";
import { adoptAppSession } from "./app-session";
import { apiClient, authSnapshot, clearSession, saveSession } from "../../../packages/client-runtime/http";

afterEach(() => { clearSession(); vi.unstubAllGlobals(); });

it.each([
  { kind: "loopback", coreAccess: true },
  { kind: "session", id: "admin", label: "Browser", scopes: ["admin"], expiresAt: 1900000000000, coreAccess: true },
])("uses the existing $kind without sending or replacing a stored device token", async state => {
  saveSession("old-device", { id: "other", label: "Other", scope: "device", expiresAt: "2099-01-01T00:00:00Z" });
  const key = "eacbot.workbench.session.v1";
  const stored = localStorage.getItem(key);
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(state)).mockResolvedValueOnce(Response.json({ agents: [] }));
  vi.stubGlobal("fetch", fetcher);
  adoptAppSession(await readSessionState());
  expect(authSnapshot()).toMatchObject({ status: "paired", sameOrigin: true, token: null, session: { scope: "owner" } });
  await apiClient().request("/agents");
  expect(fetcher.mock.calls.map(call => call[0])).toEqual(["/api/auth/session", "/api/v1/agents"]);
  expect(fetcher.mock.calls[1][1].headers).not.toHaveProperty("authorization");
  expect(localStorage.getItem(key)).toBe(stored);
});

it("does not treat a restricted session as a standalone device after access changes", async () => {
  adoptAppSession({ kind: "loopback", coreAccess: true });
  adoptAppSession({ kind: "session", id: "client", label: "Phone", scopes: ["client"], expiresAt: 0, coreAccess: false });
  expect(authSnapshot()).toMatchObject({ status: "anonymous", sameOrigin: true, token: null });
  adoptAppSession({ kind: "loopback", coreAccess: true });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "core_owner_required", error: "Denied" }, { status: 403 })));
  await expect(apiClient().request("/agents")).rejects.toMatchObject({ status: 403 });
  expect(authSnapshot()).toMatchObject({ status: "anonymous", sameOrigin: true });
});

it("shares simultaneous list reads only within one session and one turn", async () => {
  const fetcher = vi.fn(async () => Response.json({ missions: [] }));
  vi.stubGlobal("fetch", fetcher);
  adoptAppSession({ kind: "loopback", coreAccess: true });
  const read = () => apiClient().request("/missions");
  const first = read();
  expect(read()).toBe(first);
  clearSession();
  expect(read()).not.toBe(first);
  await first;
  await read();
  expect(fetcher).toHaveBeenCalledTimes(3);
});
