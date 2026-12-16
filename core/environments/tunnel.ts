import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { Agent, request } from "node:http";
import { Duplex, Readable, Writable } from "node:stream";
import { ApiError } from "../http/errors.ts";
import { sshConnectPlan } from "../terminal/transport.ts";
import { preflightHostKey, type RemoteTarget } from "./ssh.ts";

export const unavailable = () =>
  new ApiError(
    "remote_unavailable",
    "请核对 SSH 主机指纹，并在远端配置 core.json，常驻启动同版本 core（回环地址，核对 core 端口）。",
    503,
  );

export function tunnel(target: RemoteTarget, corePort = 8789) {
  if (!Number.isInteger(corePort) || corePort < 1 || corePort > 65535) throw unavailable();
  preflightHostKey(target, {
    knownHostsText: readFileSync(target.knownHostsFile, "utf8"),
  });
  const plan = sshConnectPlan({
    ...target,
    identityFile: target.identityFile ?? null,
    hostKeyAlias: target.hostKeyAlias ?? null,
  });
  const args = [
    "-F",
    "none",
    "-o",
    "GlobalKnownHostsFile=none",
    "-o",
    "UpdateHostKeys=no",
    "-o",
    "ForwardAgent=no",
    "-o",
    "BatchMode=yes",
    ...plan.args.slice(0, -2),
    "-W",
    "127.0.0.1:" + corePort,
    target.host,
  ];
  const child = spawn(plan.command, args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let mismatch = false;
  child.stderr.on("data", (chunk) => {
    if (
      /host key verification failed|host identification has changed/i.test(
        String(chunk),
      )
    )
      mismatch = true;
  });
  const stream = Duplex.from({
    readable: Readable.toWeb(child.stdout),
    writable: Writable.toWeb(child.stdin),
  });
  child.on("error", () => stream.destroy());
  child.on("close", () => stream.destroy());
  stream.on("error", () => child.kill());
  stream.on("close", () => child.kill());
  // Identity check and authenticated request must share one pinned SSH channel.
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  let used = false;
  agent.createConnection = () => {
    if (used) return new Duplex().destroy(unavailable());
    used = true;
    return Object.assign(stream, {
      setKeepAlive() {
        return this;
      },
      setNoDelay() {
        return this;
      },
      setTimeout() {
        return this;
      },
      ref() {
        return this;
      },
      unref() {
        return this;
      },
    });
  };
  function exchange(path: string, body?: unknown) {
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const fail = () =>
        reject(
          mismatch
            ? new ApiError(
                "host_key_changed",
                "SSH 主机指纹不匹配，已阻止连接",
                409,
              )
            : unavailable(),
        );
      const req = request(
        {
          host: "127.0.0.1",
          port: corePort,
          agent,
          path,
          method: body ? "POST" : "GET",
          headers: { "content-type": "application/json" },
        },
        (res) => {
          let text = "";
          res.on("error", fail);
          res.on("data", (chunk) => {
            text += chunk;
            if (text.length > 8192) req.destroy();
          });
          res.on("end", () => {
            if (res.statusCode !== 200 && res.statusCode !== 201)
              return reject(
                body
                  ? new ApiError(
                      "pair_failed",
                      "远端配对被拒绝，请检查配对码",
                      403,
                    )
                  : unavailable(),
              );
            try {
              resolve(JSON.parse(text));
            } catch {
              fail();
            }
          });
        },
      );
      const timer = setTimeout(() => req.destroy(unavailable()), 20000);
      req.on("close", () => clearTimeout(timer));
      req.on("error", fail);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  }
  return {
    agent,
    exchange,
    close: () => {
      agent.destroy();
      stream.destroy();
    },
  };
}
