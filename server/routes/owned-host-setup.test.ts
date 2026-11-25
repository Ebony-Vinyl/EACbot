import { expect, it, vi } from "vitest";
import type { EnvironmentRecord } from "../../core/environments/types.ts";
import { stableRemoteId } from "../remote-hosts/identity.ts";
import { environmentSshAlias } from "../remote-hosts/ssh-config.ts";
import { createOwnedHostSetupRoutes } from "./owned-host-setup.ts";
import type { RouteContext } from "./table.ts";
const record = { id: "fixture", host: "original", user: "deploy", kind: "ssh" } as EnvironmentRecord;
const hostId = stableRemoteId("vps", environmentSshAlias(record.id));
const report = { os: "Linux" as const, architecture: "x86_64", dockerInstalled: true, dockerAccessible: true, freeBytes: 1000 };
const plan = (host: EnvironmentRecord) => ({ digest: host.host, user: host.user, changes: [], requiresPasswordlessSudo: true });
function context(action: string, body: () => Promise<unknown>, scopes = ["admin"]) {
  const json = vi.fn();
  return { json, value: { path: `/api/computers/hosts/${hostId}/setup/${action}`, method: "POST", auth: { kind: "loopback", scopes }, req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, readBody: body, json } as unknown as RouteContext };
}
it("rechecks the host after reading confirmation and rejects non-admin calls", async () => {
  let current = record;
  const install = vi.fn().mockResolvedValue(report);
  const route = createOwnedHostSetupRoutes({ environments: () => [current], plan, install });
  const stale = context("install", async () => { current = { ...record, host: "changed" }; return { digest: "original" }; });
  await route(stale.value);
  expect(stale.json).toHaveBeenCalledWith(expect.anything(), 409, expect.anything());
  const denied = context("install", async () => ({ digest: "changed" }), []);
  await route(denied.value);
  expect(denied.json).toHaveBeenCalledWith(expect.anything(), 403, expect.anything());
  expect(install).not.toHaveBeenCalled();
});
it("refuses concurrent installation while releasing the lock after completion", async () => {
  let finish!: (value: typeof report) => void;
  const install = vi.fn(() => new Promise<typeof report>(resolve => { finish = resolve; }));
  const route = createOwnedHostSetupRoutes({ environments: () => [record], plan, install });
  const first = context("install", async () => ({ digest: "original" }));
  const pending = route(first.value);
  await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
  const second = context("install", async () => ({ digest: "original" })); await route(second.value);
  expect(second.json).toHaveBeenCalledWith(expect.anything(), 409, expect.anything());
  finish(report); await pending;
  expect(first.json).toHaveBeenCalledWith(expect.anything(), 200, { hostId, report });
});
