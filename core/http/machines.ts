import type { IdentityService } from "../identity/service.ts";
import { machineProof } from "../identity/sessions.ts";
import { sha256Hex } from "../identity/crypto.ts";
import { randomBytes, timingSafeEqual, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { ServerResponse, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { proxyCore } from "../../packages/core-gateway/proxy.ts";
import { defaultSshRunner, discoverHostKeys } from "../environments/ssh.ts";
import { tunnel, unavailable } from "../environments/tunnel.ts";
import type { EnvironmentStorePort } from "../bootstrap/environments.ts";
import type { Router } from "./router.ts";
import { ApiError } from "./errors.ts";
import { requireObject, requireString, requireInteger } from "./validate.ts";
import { readJsonBody } from "./body.ts";

const valid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
interface Binding {
  id: string;
  environment: string;
  fingerprint: string;
  corePort?: number;
  sessionId?: string;
  token: string;
  expiresAt: string;
}
const changed = () =>
  new ApiError(
    "machine_changed",
    "SSH 指纹或远端 core 机器 ID 已变更，或配对证明无效。已阻止连接，请核对机器后重新配对。",
    409,
  );
export function machines(
  router: Router,
  identity: IdentityService,
  listeningPort: () => number | undefined,
  root: string,
  port: EnvironmentStorePort,
  version: string,
) {
  const dir = join(root, "machines");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "id");
  if (!existsSync(file))
    writeFileSync(file, randomUUID(), { flag: "wx", mode: 0o600 });
  const id = readFileSync(file, "utf8");
  if (!valid.test(id)) throw changed();
  router.get(
    "/api/v1/machine",
    "readonly",
    () => ({ status: 200, body: { id, version } }),
    "public",
  );
  router.post("/api/v1/machine/proof", "readonly", async ctx => {
    if (!ctx.loopback) throw changed();
    const body = requireObject(await readJsonBody(ctx.req));
    const nonce = requireString(body, "nonce", {maxLength:64});
    if (!/^[a-f0-9]{64}$/.test(nonce)) throw changed();
    const session = requireString(body, "session", {maxLength:128});
    const actual = listeningPort();
    if (!actual || actual !== ctx.req.socket.localPort) throw changed();
    return {status:200,body:{proof:identity.proveOwner(session,id,version,nonce,actual)}};
  }, "public");
  const bindings = () =>
    readdirSync(dir)
      .filter((name) => valid.test(name))
      .map(
        (name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as Binding,
      );
  router.get("/api/v1/machines", "owner", () => ({
    status: 200,
    body: {
      machines: bindings().map(
        ({ id, environment, fingerprint, expiresAt, corePort = 8789 }) => ({
          corePort,
          id,
          environment,
          fingerprint,
          expiresAt,
        }),
      ),
    },
  }));
  router.post("/api/v1/machines/fingerprint", "owner", async (ctx) => {
    const body = requireObject(await readJsonBody(ctx.req));
    const host = requireString(body, "host", { maxLength: 253 });
    const sshPort = requireInteger(body, "port", { min: 1 });
    if (sshPort > 65535 || !/^[a-zA-Z0-9:][a-zA-Z0-9:.-]*$/.test(host))
      throw new ApiError("invalid_request", "请填写单个主机名或 IP", 400);
    const { fingerprints } = await discoverHostKeys(defaultSshRunner, {
      host,
      port: sshPort,
    });
    return { status: 200, body: { fingerprints } };
  });
  async function check(
    channel: ReturnType<typeof tunnel>,
    environment: string,
    fingerprint: string,
    corePort: number,
    expected?: string,
  ) {
    const peer = await channel.exchange("/api/v1/machine");
    if (
      typeof peer.id !== "string" ||
      !valid.test(peer.id) ||
      typeof peer.version !== "string" ||
      !/^\d+\.\d+\.\d+[-.\w]*$/.test(peer.version)
    )
      throw unavailable();
    if ((expected && peer.id !== expected) || peer.id === id) throw changed();
    for (const b of bindings())
      if (
        (b.environment === environment ||
          b.id === peer.id ||
          (b.fingerprint === fingerprint && (b.corePort ?? 8789) === corePort)) &&
        (b.id !== peer.id || b.fingerprint !== fingerprint)
      )
        throw changed();
    return { id: peer.id, version: peer.version };
  }
  router.post("/api/v1/machines/connect", "owner", async (ctx) => {
    const body = requireObject(await readJsonBody(ctx.req));
    const environment = requireString(body, "environment");
    const target = port.remote(environment);
    const fingerprint = target.hostKeyFingerprint;
    if (body.fingerprint !== fingerprint) throw changed();
    const corePort = body.corePort === undefined ? 8789 : requireInteger(body, "corePort", {min:1});
    if (corePort > 65535) throw new ApiError("invalid_request","core 端口须在 1 到 65535 之间",400);
    const channel = tunnel(target,corePort);
    try {
      const peer = await check(channel, environment, fingerprint,corePort);
      const old = bindings().find((b) => b.id === peer.id);
      if (body.code !== undefined) {
        if (body.id !== peer.id) throw changed();
        const result = await channel.exchange("/api/v1/pairing/claim", {
          code: requireString(body, "code", { maxLength: 64 }),
          scope: "owner",
          label: "EACbot SSH",
        });
        const session = requireObject(result.session);
        if (
          session.scope !== "owner" ||
          typeof result.token !== "string" ||
          typeof session.expiresAt !== "string"
        )
          throw unavailable();
        const tmp = join(dir, "." + randomUUID());
        writeFileSync(
          tmp,
          JSON.stringify({
            environment,
            id: peer.id,
            fingerprint,
            corePort,
            sessionId: requireString(session,"id",{maxLength:128}),
            token: result.token,
            expiresAt: session.expiresAt,
          }),
          { flag: "wx", mode: 0o600 },
        );
        renameSync(tmp, join(dir, peer.id));
      }
      return {
        status: 200,
        body: {
          ...peer,
          localVersion: version,
          paired:
            body.code !== undefined ||
            !!(
              old?.sessionId &&
              old.environment === environment && (old.corePort ?? 8789) === corePort &&
              Date.parse(old.expiresAt) > Date.now()
            ),
        },
      };
    } finally {
      channel.close();
    }
  });
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    socket?: Socket,
    head?: Buffer,
  ) => {
    const url = new URL(req.url!, "http://localhost");
    const match =
      /^\/api\/v1\/remote\/([^/]+)\/(agents|environments|events|health|missions|workspaces|snapshots|terminals|herdr)(\/.*)?$/.exec(
        url.pathname,
      );
    const binding = match && bindings().find((b) => b.id === match[1]);
    if (
      !match ||
      !binding ||
      !valid.test(binding.id) ||
      /%(?:2f|5c|2e)/i.test(url.pathname)
    )
      throw changed();
    const target = port.remote(binding.environment);
    if (target.hostKeyFingerprint !== binding.fingerprint) throw changed();
    const corePort = binding.corePort ?? 8789;
    const channel = tunnel(target,corePort);
    let upgraded = false;
    try {
      const peer = await check(
        channel,
        binding.environment,
        binding.fingerprint,
        corePort,
        binding.id,
      );
      if (!binding.sessionId) throw changed();
      const nonce = randomBytes(32).toString("hex");
      const {proof} = await channel.exchange("/api/v1/machine/proof", {nonce, session:binding.sessionId})
        .catch(() => {throw changed()});
      const expected = machineProof(sha256Hex(binding.token),binding.sessionId,peer.id,peer.version,nonce,corePort);
      if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof) || !timingSafeEqual(expected, Buffer.from(proof,"hex"))) throw changed();
      url.pathname = "/api/v1/" + match[2] + (match[3] ?? "");
      if (
        peer.version !== version &&
        (socket ||
          (req.method !== "GET" && url.pathname !== "/api/v1/events/ticket") ||
          url.searchParams.has("remote"))
      )
        throw new ApiError(
          "version_mismatch",
          "版本不一致，只可查看。请升级" +
            (version.localeCompare(peer.version, "en", { numeric: true }) < 0
              ? "本机"
              : "远端") +
            " core",
          409,
        );
      if (req.method !== "GET" && match[2] === "environments") throw changed();
      if (socket) {
        res.assignSocket(socket);
        socket.once("close", channel.close);
      }
      await proxyCore(
        req,
        res,
        url,
        socket
          ? {
              socket,
              head: head!,
              release() {
                upgraded = true;
              },
            }
          : undefined,
        async () => ({
          baseUrl: "http://127.0.0.1:" + corePort,
          token: binding.token,
          session: { scope: "owner", expiresAt: binding.expiresAt },
        }),
        channel.agent,
      );
    } finally {
      if (!upgraded) channel.close();
    }
  };
}
