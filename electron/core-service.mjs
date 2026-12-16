import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";

/** Credentials arrive only from the child this desktop owns, never from a discovered port. */
export function createCoreService({ entry, dataDir, origin, identityRegistry, execPath = process.execPath, source = false, spawn = fork }) {
  const launchId = randomUUID();
  let child;
  let ready;
  let stopped = false;
  let key;
  let expiresAt = 0;
  let draining;
  let closed = false;
  function stop(final = true) {
    if (final) closed = true;
    stopped = true;
    const retiring = child;
    child = undefined;
    ready = undefined;
    if (retiring && retiring.exitCode == null && retiring.signalCode == null) {
      draining = new Promise(resolve => {
        const timer = setTimeout(() => retiring.kill("SIGKILL"), 5000);
        retiring.once("exit", () => { clearTimeout(timer); draining = undefined; resolve(); });
        retiring.kill("SIGTERM");
      });
    }
    return draining ?? Promise.resolve();
  }
  function connect(commandPath = process.env.PATH) {
    if (closed) return Promise.reject(new Error("任务服务已停止"));
    const directory = dataDir();
    const allowedOrigin = origin();
    const identities = identityRegistry?.();
    const nextKey = JSON.stringify([directory, allowedOrigin, identities]);
    if (key !== nextKey) { stop(false); key = nextKey; }
    if (ready && expiresAt && expiresAt <= Date.now()) stop(false);
    if (draining) return draining.then(() => connect(commandPath));
    if (ready) return ready;
    expiresAt = 0;
    stopped = false;
    const proc = spawn(entry, [], {
      execPath,
      execArgv: source ? ["--experimental-strip-types"] : [],
      env: { ...process.env, PATH: commandPath, ELECTRON_RUN_AS_NODE: "1", EAC_CORE_DATA_DIR: directory, EAC_CORE_LAUNCH_ID: launchId, EAC_SSH_IDENTITY_REGISTRY: identities ?? "", EAC_CORE_PORT: "0", EAC_CORE_HOST: "127.0.0.1", EAC_CORE_DESKTOP_ORIGIN: allowedOrigin, EAC_CORE_FAKE_AGENTS: "0" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    child = proc;
    ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if(child===proc) stop(false); reject(new Error("任务服务启动超时")); }, 30_000);
      proc.once("error", error => { clearTimeout(timer); if (child === proc) ready = undefined; reject(error); });
      proc.on("message", message => {
        if (child !== proc) return;
        if(message?.type==="eac-core-blocked")return reject(Error(message.message));
        if (message?.type === "eac-core-busy") return reject(new Error("任务服务仍被另一个进程占用"));
        if (message?.type !== "eac-core-ready") return;
        clearTimeout(timer);
        expiresAt = Date.parse(message.connection.session.expiresAt);
        resolve(message.connection);
      });
      proc.once("exit", code => {
        clearTimeout(timer);
        if (child === proc) { child = undefined; ready = undefined; }
        reject(new Error(code === 73 ? "任务服务仍被另一个进程占用" : stopped ? "任务服务已停止" : "任务服务已退出"));
      });
    });
    return ready;
  }
  async function devicePort() {
    const current = child;
    const connection = await ready;
    if (!connection || !current || current !== child || !current.connected || stopped) return null;
    const address = new URL(connection.baseUrl);
    return address.protocol === "http:" && address.hostname === "127.0.0.1" ? Number(address.port) : null;
  }
  async function snapshot() {
    if (closed) return;
    await stop(false);
    const proc = spawn(entry, ["--snapshot-core"], {
      execPath, execArgv: source ? ["--experimental-strip-types"] : [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", EAC_CORE_DATA_DIR: dataDir(), EAC_CORE_DESKTOP_ORIGIN: "" },
      stdio: ["ignore","ignore","ignore","ipc"], windowsHide: true,
    });
    draining = new Promise(resolve => {
      const timer = setTimeout(() => proc.kill("SIGKILL"), 30000);
      const finish = () => { clearTimeout(timer); draining=undefined; resolve(); };
      proc.once("error",finish);
      proc.once("exit",finish);
    });
    return draining;
  }
  return { connect, stop, devicePort, snapshot };
}

export function answerCoreRequest(proc, message, connect) {
  if (message?.type !== "eac-core-connect" || typeof message.id !== "string") return false;
  const answer = connection => proc.postMessage({ type: "eac-core-ready", id: message.id, connection });
  void connect().then(answer, error => /^(安全只读模式|迁移或自检失败|数据库需要更高版本|接管预检)/.test(error?.message) ? proc.postMessage({type:"eac-core-blocked",id:message.id,message:error.message}) : error?.message === "任务服务仍被另一个进程占用" ? proc.postMessage({type:"eac-core-busy", id:message.id}) : answer(null)).catch(() => {});
  return true;
}
