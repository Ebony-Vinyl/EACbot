import type { EnvironmentRecord } from "../../core/environments/types.ts";
import { environmentSshAlias } from "../remote-hosts/ssh-config.ts";
import { stableRemoteId } from "../remote-hosts/identity.ts";
import { checkOwnedHost, installOwnedHost, ownedHostSetupPlan } from "../remote-hosts/setup.ts";
import { PASS, type RouteHandler } from "./table.ts";

export function createOwnedHostSetupRoutes(input: {
  environments: () => EnvironmentRecord[];
  plan?: typeof ownedHostSetupPlan;
  check?: typeof checkOwnedHost;
  install?: typeof installOwnedHost;
}): RouteHandler {
  const busy = new Set<string>();
  const plan = input.plan ?? ownedHostSetupPlan, check = input.check ?? checkOwnedHost, install = input.install ?? installOwnedHost;
  return async ({ path, method, auth, req, res, readBody, json }) => {
    const match = path.match(/^\/api\/computers\/hosts\/(vps-[a-f0-9]{64})\/setup(?:\/(check|install))?$/);
    if (!match) return PASS;
    res.setHeader("cache-control", "private, no-store");
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "forbidden" });
    const hostId = match[1], action = match[2];
    const resolve = () => input.environments().find(record => stableRemoteId("vps", environmentSshAlias(record.id)) === hostId);
    const record = resolve();
    if (!record) return json(res, 404, { error: "Register this host as an SSH environment before setup" });
    if (method === "GET" && !action) return json(res, 200, { hostId, busy: busy.has(hostId), plan: plan(record) });
    if (method !== "POST" || !action) return json(res, 405, { error: "method not allowed" });
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return json(res, 415, { error: "content-type must be application/json" });
    const body = await readBody(req);
    const current = resolve();
    if (!current) return json(res, 409, { error: "host changed; refresh its installation plan" });
    if (busy.has(hostId)) return json(res, 409, { error: "host setup is already running" });
    if (action === "install" && body.digest !== plan(current).digest) return json(res, 409, { error: "review and confirm the current installation plan" });
    busy.add(hostId);
    try {
      const report = action === "check" ? await check(current) : await install(current, body.digest);
      return json(res, 200, { hostId, report });
    } finally { busy.delete(hostId); }
  };
}
