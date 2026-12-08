// The mocked removal stands in for docker-over-SSH: these tests pin which aliases may reach it.
import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../config.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { BotRecord } from "../store.ts";
import * as vps from "../vps-computer.ts";
import { createComputerRoutes, type ComputerRouteDeps } from "./computers.ts";
import { PASS, type RouteContext } from "./table.ts";

vi.mock("../vps-computer.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../vps-computer.ts")>();
  return { ...actual, removeManagedVpsComputer: vi.fn() };
});

const remove = vi.mocked(vps.removeManagedVpsComputer);
const CONTAINER = "eacbot-vps-test-abc123";

beforeEach(() => {
  remove.mockReset();
  remove.mockResolvedValue({ removed: true, name: CONTAINER });
});

function fixture(bots: BotRecord[], cfg: AppConfig) {
  // Only what the VPS remove endpoint touches; any other dependency is absent, and a route that reached for one would throw.
  const deps = {
    store: { bot: () => null, bots, sections: [] },
    cfg,
    computerProviderConfigTransitions: new Set(),
    managedBoatOwners: () => [],
    claimManagedVpsMutation: () => () => {},
    teamComputers: { list: () => [] },
    routines: () => null,
  } as unknown as ComputerRouteDeps;
  const handler = createComputerRoutes(deps);
  const postRemove = async (body: Record<string, unknown>) => {
    const sent: Array<{ status: number; body: any }> = [];
    const out = await handler({
      req: { headers: { "content-type": "application/json" } } as unknown as IncomingMessage,
      res: {} as ServerResponse,
      url: new URL(`http://localhost/api/computers/vps/${CONTAINER}/remove`),
      path: `/api/computers/vps/${CONTAINER}/remove`,
      method: "POST",
      auth: { kind: "loopback", scopes: ["admin"] } as RequestAuth,
      json: ((_res: ServerResponse, status: number, response: unknown) => {
        sent.push({ status, body: response });
      }) as RouteContext["json"],
      readBody: (async () => body) as RouteContext["readBody"],
    });
    expect(out).not.toBe(PASS);
    expect(sent).toHaveLength(1);
    return sent[0]!;
  };
  return { postRemove };
}

const cfgWith = (sshAlias: string): AppConfig => ({ vps: { sshAlias } }) as AppConfig;
const botWith = (vpsAlias?: string): BotRecord => ({ id: "bot-1", vpsAlias }) as BotRecord;

describe("POST /api/computers/vps/:name/remove", () => {
  it("refuses an alias no bot or default uses without touching SSH", async () => {
    const { postRemove } = fixture([botWith("alpha-vps")], cfgWith("production-vps"));

    const refused = await postRemove({ confirmName: CONTAINER, alias: "foreign-vps" });

    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/default server or a bot's own SSH alias/);
    expect(remove).not.toHaveBeenCalled();
  });

  it("lets a bot's own alias and the default through to removal", async () => {
    const { postRemove } = fixture([botWith("alpha-vps")], cfgWith("production-vps"));

    const perBot = await postRemove({ confirmName: CONTAINER, alias: "alpha-vps" });

    expect(perBot.status).toBe(200);
    expect(remove).toHaveBeenCalledWith({ vps: { sshAlias: "alpha-vps" } }, [], CONTAINER, CONTAINER);

    remove.mockClear();
    const fallback = await postRemove({ confirmName: CONTAINER, alias: "production-vps" });

    expect(fallback.status).toBe(200);
    expect(remove).toHaveBeenCalledWith({ vps: { sshAlias: "production-vps" } }, [], CONTAINER, CONTAINER);
  });

  it("keeps using the default server when no alias is given", async () => {
    const cfg = cfgWith("production-vps");
    const { postRemove } = fixture([botWith("alpha-vps")], cfg);

    const removed = await postRemove({ confirmName: CONTAINER });

    expect(removed.status).toBe(200);
    expect(remove).toHaveBeenCalledWith(cfg, [], CONTAINER, CONTAINER);
  });
});

describe("VPS host catalog response", () => {
  it("exposes stable hosts without removing the legacy inventory", async () => {
    const inventory = { configured: true, available: true, vpsAliases: ["test-host"], problem: null, instances: [] };
    const scan = vi.spyOn(vps, "listManagedVpsComputers").mockResolvedValue(inventory);
    try {
      const handler = createComputerRoutes({
        cfg: cfgWith("test-host"), store: { bots: [], sections: [] },
        managedBoatOwners: () => [], routines: () => null,
      } as unknown as ComputerRouteDeps);
      const json = vi.fn();
      const setHeader = vi.fn();
      await handler({
        req: { headers: {} }, res: { setHeader },
        url: new URL("http://localhost/api/computers/vps"), path: "/api/computers/vps", method: "GET",
        auth: { kind: "loopback", scopes: ["admin"] }, json,
      } as unknown as RouteContext);
      expect(json).toHaveBeenCalledWith(expect.anything(), 200, {
        ...inventory, hosts: [{ id: expect.stringMatching(/^vps-/), label: "test-host", source: "vps", connection: "online", workspaces: [] }],
      });
      expect(scan).toHaveBeenCalledWith(expect.anything(), [], undefined, ["test-host"]);
      expect(setHeader).toHaveBeenCalledWith("cache-control", "private, no-store");
    } finally { scan.mockRestore(); }
  });
});

describe("workspace status address pinning", () => {
  it("rejects an unknown target without contacting a remote machine", async () => {
    const status = vi.spyOn(vps, "vpsComputerStatus");
    try {
      const handler = createComputerRoutes({ cfg: {}, store: { bots: [], sections: [] }, routines: () => null } as unknown as ComputerRouteDeps);
      const json = vi.fn();
      const path = `/api/computers/hosts/vps-${"a".repeat(64)}/workspaces/workspace-${"b".repeat(64)}`;
      await handler({ req: { headers: {} }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "GET", auth: { kind: "loopback", scopes: ["admin"] }, json } as unknown as RouteContext);
      expect(json).toHaveBeenCalledWith(expect.anything(), 404, expect.anything());
      expect(status).not.toHaveBeenCalled();
    } finally { status.mockRestore(); }
  });
});

it("starts only the pinned host and releases the lifecycle claim on failure", async () => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const bot = { id: "bot-1", cloudBackend: "vps", vpsAlias: "alpha" } as BotRecord;
  const release = vi.fn();
  const claim = vi.fn(() => release);
  const action = vi.spyOn(vps, "vpsComputerAction").mockRejectedValue(new Error("fixture unavailable"));
  try {
    const hostId = stableRemoteId("vps", "alpha");
    const workspaceId = stableRemoteId("workspace", JSON.stringify(["alpha", vps.vpsContainerName(bot.id)]));
    const path = `/api/computers/hosts/${hostId}/workspaces/${workspaceId}/start`;
    const handler = createComputerRoutes({ cfg: cfgWith("other"), store: { bots: [bot], bot: () => bot }, routines: () => null, computerProviderConfigTransitions: new Set(), claimManagedVpsMutation: claim } as unknown as ComputerRouteDeps);
    await expect(handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, json: vi.fn(), readBody: async () => ({}) } as unknown as RouteContext)).rejects.toThrow("fixture unavailable");
    expect(action).toHaveBeenCalledWith("start", { vps: { sshAlias: "alpha" } }, "bot-1");
    expect(release).toHaveBeenCalledOnce();
  } finally { action.mockRestore(); }
});

it("refuses a workspace mutation without admin scope before any SSH call", async () => {
  const action = vi.spyOn(vps, "vpsComputerAction");
  try {
    const handler = createComputerRoutes({ routines: () => null } as unknown as ComputerRouteDeps);
    const json = vi.fn();
    const path = `/api/computers/hosts/vps-${"a".repeat(64)}/workspaces/workspace-${"b".repeat(64)}/stop`;
    await handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "session", scopes: [] }, json } as unknown as RouteContext);
    expect(json).toHaveBeenCalledWith(expect.anything(), 403, { error: "forbidden" });
    expect(action).not.toHaveBeenCalled();
  } finally { action.mockRestore(); }
});

it("refuses a reassigned workspace after reading the request body", async () => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const bot = { id: "bot-1", cloudBackend: "vps", vpsAlias: "alpha" } as BotRecord;
  const action = vi.spyOn(vps, "vpsComputerAction");
  const json = vi.fn();
  try {
    const path = `/api/computers/hosts/${stableRemoteId("vps", "alpha")}/workspaces/${stableRemoteId("workspace", JSON.stringify(["alpha", vps.vpsContainerName(bot.id)]))}/stop`;
    const handler = createComputerRoutes({ cfg: {}, store: { bots: [bot], bot: () => bot }, routines: () => null, computerProviderConfigTransitions: new Set() } as unknown as ComputerRouteDeps);
    await handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, json, readBody: async () => { bot.vpsAlias = "beta"; return {}; } } as unknown as RouteContext);
    expect(json).toHaveBeenCalledWith(expect.anything(), 409, { error: "workspace assignment changed" });
    expect(action).not.toHaveBeenCalled();
  } finally { action.mockRestore(); }
});

it("routes desktop session close through the authenticated owner", async () => {
  const close = vi.fn(() => false);
  const handler = createComputerRoutes({ routines: () => null, desktopSessions: { close } } as unknown as ComputerRouteDeps);
  const path = "/api/computers/desktop-sessions/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/close";
  const json = vi.fn();
  await handler({ req: { headers: { "content-type": "application/json" } }, res: {}, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "session", session: { id: "actual-owner" }, scopes: ["admin"] }, readBody: async () => ({ ownerId: "forged-owner" }), json } as unknown as RouteContext);
  expect(close).toHaveBeenCalledWith("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "actual-owner");
  expect(json).toHaveBeenCalledWith(expect.anything(), 200, { closed: false });
});
it("provisions an independent workspace on its registered host without creating a bot", async () => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const hostId = stableRemoteId("vps", "owned");
  const workspace = { id: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", hostId, name: "Work", revision: 1 };
  const release = vi.fn();
  const action = vi.spyOn(vps, "vpsComputerAction").mockResolvedValue({ ready: true } as vps.VpsComputerStatus);
  try {
    const path = `/api/computers/hosts/${hostId}/workspaces/${workspace.id}/provision`;
    const handler = createComputerRoutes({ cfg: cfgWith("owned"), store: { bots: [] }, routines: () => null, workspaceRegistry: { get: () => workspace, advanceRevision: vi.fn(() => ({ ...workspace, revision: 2 })) }, computerProviderConfigTransitions: new Set(), computerControl: { snapshot: () => ({ held: false }) }, claimBotComputerLifecycle: () => release } as unknown as ComputerRouteDeps);
    const json = vi.fn();
    for (const revision of [undefined, 0, 2]) {
      await handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, readBody: async () => ({ revision }), json } as unknown as RouteContext);
      expect(json).toHaveBeenLastCalledWith(expect.anything(), 409, expect.objectContaining({ error: expect.stringContaining("refresh") }));
      expect(action).not.toHaveBeenCalled();
    }
    await handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, readBody: async () => ({ revision: 1 }), json } as unknown as RouteContext);
    expect(action).toHaveBeenCalledWith("provision", { vps: { sshAlias: "owned" } }, workspace.id);
    expect(release).toHaveBeenCalledOnce();
    expect(json).toHaveBeenCalledWith(expect.anything(), 200, expect.objectContaining({ workspaceId: workspace.id }));
  } finally { action.mockRestore(); }
});
it("runs a command in an independent workspace without falling back to a bot", async () => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const commands = await import("../remote-workspaces/command.ts");
  const hostId = stableRemoteId("vps", "owned");
  const workspace = { id: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", hostId, name: "Work", revision: 1 };
  const execute = vi.spyOn(commands, "runWorkspaceCommand").mockResolvedValue({ stdout: "remote", stderr: "" });
  const release = vi.fn();
  try {
    const path = `/api/computers/hosts/${hostId}/workspaces/${workspace.id}/exec`;
    const handler = createComputerRoutes({ cfg: cfgWith("owned"), store: { bots: [] }, routines: () => null, workspaceRegistry: { get: () => workspace }, computerProviderConfigTransitions: new Set(), computerControl: { snapshot: () => ({ held: false }) }, claimBotComputerLifecycle: () => release } as unknown as ComputerRouteDeps);
    const json = vi.fn();
    await handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, readBody: async () => ({ command: "pwd" }), json } as unknown as RouteContext);
    expect(execute).toHaveBeenCalledWith({ vps: { sshAlias: "owned" } }, workspace.id, "pwd");
    expect(json).toHaveBeenCalledWith(expect.anything(), 200, { hostId, workspaceId: workspace.id, stdout: "remote", stderr: "" });
    expect(release).toHaveBeenCalledOnce();
  } finally { execute.mockRestore(); }
});
it("opens an independent desktop with its own control lease", async () => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const hostId = stableRemoteId("vps", "owned");
  const workspace = { id: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", hostId, revision: 1 };
  const join = vi.spyOn(vps, "vpsComputerJoin").mockResolvedValue({ joinUrl: "unused", state: "running" });
  const acquireLease = vi.fn(() => ({ owned: true }));
  const create = vi.fn(() => "session");
  const sweep = vi.fn();
  try {
    const path = `/api/computers/hosts/${hostId}/workspaces/${workspace.id}/join`;
    const handler = createComputerRoutes({ cfg: cfgWith("owned"), store: { bots: [] }, routines: () => null, workspaceRegistry: { get: () => workspace }, computerProviderConfigTransitions: new Set(), claimBotComputerLifecycle: () => () => {}, computerControl: { acquireLease }, desktopSessions: { create, sweep } } as unknown as ComputerRouteDeps);
    const json = vi.fn();
    await handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, readBody: async () => ({}), json } as unknown as RouteContext);
    expect(acquireLease).toHaveBeenCalledWith(workspace.id, expect.any(String));
    expect(sweep).toHaveBeenCalledBefore(acquireLease);
    expect(join).toHaveBeenCalledWith({ vps: { sshAlias: "owned" } }, workspace.id, undefined, true);
    expect(json.mock.calls[0][2].viewerUrl).toContain(`botId=${workspace.id}`);
    expect(create).toHaveBeenCalledOnce();
  } finally { join.mockRestore(); }
});
it("refuses deletion without current name and revision confirmation", async () => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const hostId = stableRemoteId("vps", "owned");
  const workspace = { id: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", hostId, name: "Work", revision: 2 };
  const action = vi.spyOn(vps, "vpsComputerAction");
  try {
    const path = `/api/computers/hosts/${hostId}/workspaces/${workspace.id}/remove`;
    const handler = createComputerRoutes({ cfg: cfgWith("owned"), store: { bots: [] }, routines: () => null, workspaceRegistry: { get: () => workspace } } as unknown as ComputerRouteDeps);
    for (const body of [{ confirmName: "Other", revision: 2 }, { confirmName: "Work", revision: 1 }]) {
      const json = vi.fn();
      await handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, readBody: async () => body, json } as unknown as RouteContext);
      expect(json).toHaveBeenCalledWith(expect.anything(), 409, expect.anything());
    }
    expect(action).not.toHaveBeenCalled();
  } finally { action.mockRestore(); }
});

it("keeps the workspace registered when its data volume cannot be deleted", async () => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const hostId = stableRemoteId("vps", "owned");
  const workspace = { id: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", hostId, name: "Work", revision: 2 };
  const release = vi.fn();
  const removeRecord = vi.fn();
  const action = vi.spyOn(vps, "vpsComputerAction").mockResolvedValue({ container: "missing" } as vps.VpsComputerStatus);
  const removeData = vi.spyOn(vps, "removeWorkspaceData").mockRejectedValue(new Error("volume is busy"));
  try {
    const path = `/api/computers/hosts/${hostId}/workspaces/${workspace.id}/remove`;
    const handler = createComputerRoutes({ cfg: cfgWith("owned"), store: { bots: [] }, routines: () => null, workspaceRegistry: { get: () => workspace, remove: removeRecord }, computerProviderConfigTransitions: new Set(), computerControl: { snapshot: () => ({ held: false }) }, claimBotComputerLifecycle: () => release } as unknown as ComputerRouteDeps);
    const json = vi.fn();
    await expect(handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, readBody: async () => ({ confirmName: "Work", revision: 2 }), json } as unknown as RouteContext)).rejects.toThrow("volume is busy");
    expect(removeData).toHaveBeenCalledWith({ vps: { sshAlias: "owned" } }, workspace.id);
    expect(removeRecord).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  } finally { action.mockRestore(); removeData.mockRestore(); }
});

it("requires current confirmation and holds the workspace claim across migration stages", async () => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const hostId = stableRemoteId("vps", "owned");
  const workspace = { id: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", hostId, name: "Work", revision: 2 };
  const release = vi.fn();
  const stage = vi.spyOn(vps, "stageWorkspaceMigration").mockResolvedValue({ ...workspace, revision: 5, createdAt: new Date(0).toISOString() });
  const swap = vi.spyOn(vps, "switchWorkspaceMigration").mockImplementation(async () => {
    expect(release).not.toHaveBeenCalled();
    return { ...workspace, revision: 8, createdAt: new Date(0).toISOString() };
  });
  try {
    const registry = { get: () => workspace };
    const path = `/api/computers/hosts/${hostId}/workspaces/${workspace.id}/migrate`;
    const handler = createComputerRoutes({ cfg: cfgWith("owned"), store: { bots: [] }, routines: () => null, workspaceRegistry: registry, computerProviderConfigTransitions: new Set(), computerControl: { snapshot: () => ({ held: false }) }, claimBotComputerLifecycle: () => release } as unknown as ComputerRouteDeps);
    const request = (revision: number, json: ReturnType<typeof vi.fn>) => ({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, readBody: async () => ({ confirmName: "Work", revision }), json } as unknown as RouteContext);
    const rejected = vi.fn(); await handler(request(1, rejected));
    expect(rejected).toHaveBeenCalledWith(expect.anything(), 409, expect.anything());
    expect(stage).not.toHaveBeenCalled();
    const json = vi.fn(); await handler(request(2, json));
    expect(stage).toHaveBeenCalledWith({ vps: { sshAlias: "owned" } }, workspace.id, 2, registry);
    expect(swap).toHaveBeenCalledWith({ vps: { sshAlias: "owned" } }, workspace.id, 5, registry);
    expect(release).toHaveBeenCalledOnce();
    expect(json).toHaveBeenCalledWith(expect.anything(), 200, expect.objectContaining({ revision: 8 }));
  } finally { stage.mockRestore(); swap.mockRestore(); }
});

it("checks revision and manual control before changing an independent bot binding", async () => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const hostId = stableRemoteId("vps", "owned");
  const workspace = { id: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", hostId, name: "Work", revision: 4 };
  const bind = vi.fn(() => ({ ...workspace, revision: 5, botId: "bot-a" }));
  let held = false;
  const path = `/api/computers/hosts/${hostId}/workspaces/${workspace.id}/bind`;
  const handler = createComputerRoutes({ cfg: cfgWith("owned"), store: { bots: [] }, routines: () => null, workspaceRegistry: { get: () => workspace }, computerProviderConfigTransitions: new Set(), computerControl: { snapshot: () => ({ held }) }, bindWorkspaceBot: bind } as unknown as ComputerRouteDeps);
  const invoke = async (revision: number) => {
    const json = vi.fn();
    await handler({ req: { headers: { "content-type": "application/json" } }, res: { setHeader: vi.fn() }, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, readBody: async () => ({ revision, botId: "bot-a" }), json } as unknown as RouteContext);
    return json;
  };
  expect(await invoke(3)).toHaveBeenCalledWith(expect.anything(), 409, expect.anything());
  held = true;
  expect(await invoke(4)).toHaveBeenCalledWith(expect.anything(), 409, expect.anything());
  expect(bind).not.toHaveBeenCalled();
  held = false;
  expect(await invoke(4)).toHaveBeenCalledWith(expect.anything(), 200, expect.anything());
  expect(bind).toHaveBeenCalledExactlyOnceWith(workspace.id, 4, "bot-a");
});

it.each(["join", "terminal"])("releases a late %s session after the client disconnects", async action => {
  const { stableRemoteId } = await import("../remote-hosts/catalog.ts");
  const hostId = stableRemoteId("vps", "owned");
  const workspace = { id: "ws-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", hostId, revision: 1 };
  const res = { setHeader: vi.fn(), destroyed: false };
  const join = vi.spyOn(vps, "vpsComputerJoin").mockImplementation(async () => { res.destroyed = true; return { joinUrl: "unused", state: "running" }; });
  const create = vi.fn();
  const releaseLease = vi.fn();
  const close = vi.fn();
  const open = vi.fn(async () => { res.destroyed = true; return "late-terminal"; });
  try {
    const path = `/api/computers/hosts/${hostId}/workspaces/${workspace.id}/${action}`;
    const handler = createComputerRoutes({ cfg: cfgWith("owned"), store: { bots: [] }, routines: () => null, workspaceRegistry: { get: () => workspace }, computerProviderConfigTransitions: new Set(), claimBotComputerLifecycle: () => () => {}, computerControl: { acquireLease: () => ({ owned: true }), releaseLease, snapshot: () => ({ held: false }) }, desktopSessions: { create, sweep: vi.fn() }, workspaceTerminals: { open, get: () => ({ close }) } } as unknown as ComputerRouteDeps);
    const json = vi.fn();
    await handler({ req: { headers: { "content-type": "application/json" } }, res, url: new URL(`http://localhost${path}`), path, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, readBody: async () => ({}), json } as unknown as RouteContext);
    expect(json).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    if (action === "join") expect(releaseLease).toHaveBeenCalledWith(workspace.id, expect.any(String));
    else expect(close).toHaveBeenCalledWith("loopback");
  } finally { join.mockRestore(); }
});
