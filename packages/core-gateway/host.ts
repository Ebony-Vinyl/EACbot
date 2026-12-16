import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Connection {
  baseUrl: string;
  token: string;
  session: { scope: string; expiresAt: string };
}

interface Reply { message?:string; type: string; id?: string; connection?: Connection }
interface Port {
  postMessage(message: unknown): void;
  on(type: "message", listener: (event: {data: Reply}) => void): void;
  off(type: "message", listener: (event: {data: Reply}) => void): void;
}

function connection(reply: Reply): Connection {
  const conn = reply.connection;
  if (!conn?.token || conn.session?.scope !== "owner" || !/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(conn.baseUrl)) {
    throw new Error("Invalid core connection");
  }
  return conn;
}

function waitForConnection() {
  let resolve!: (value: Connection) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Connection>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function desktopConnection(port: Port) {
  const id = randomUUID();
  const ready = waitForConnection();
  const timer = setTimeout(() => ready.reject(new Error("Desktop core unavailable")), 25000);
  function receive({ data }: { data: Reply }) {
    if(data?.type==="eac-core-blocked"&&data.id===id)return ready.reject(Error(data.message));
    if (data?.type === "eac-core-busy" && data.id === id) return ready.reject(new Error("任务服务仍被另一个进程占用"));
    if (data?.type !== "eac-core-ready" || data.id !== id) return;
    try { ready.resolve(connection(data)); } catch (error) { ready.reject(error); }
  }
  port.on("message", receive);
  try { port.postMessage({ type: "eac-core-connect", id }); } catch (error) { ready.reject(error); }
  return ready.promise.finally(() => {
    clearTimeout(timer);
    port.off("message", receive);
  });
}

export function coreHost(dataDir: string, desktop: boolean, port = (process as NodeJS.Process & {parentPort?: Port}).parentPort) {
  let child: ChildProcess | undefined;
  let pending: Promise<Connection> | undefined;
  let stopped = false;
  let expiresAt = 0;
  function start() {
    if (desktop) {
      if (!port) throw new Error("Missing private desktop channel");
      return desktopConnection(port);
    }
    const source = import.meta.url.endsWith(".ts");
    const entry = new URL(source ? "../../core/bootstrap/main.ts" : "./task-core.js", import.meta.url);
    const ready = waitForConnection();
    const proc = child ?? fork(fileURLToPath(entry), [], {
      execArgv: source ? ["--experimental-strip-types"] : [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { ...process.env, EAC_CORE_DATA_DIR: join(dataDir, "task-core"), EAC_CORE_HOST: "127.0.0.1",
        EAC_CORE_PORT: "0", EAC_CORE_DESKTOP_ORIGIN: "http://127.0.0.1", EAC_SSH_IDENTITY_REGISTRY: join(dataDir, "ssh", "identity-files.json") },
    });
    const fail = (code?: unknown) => ready.reject(new Error(code === 73 ? "任务服务仍被另一个进程占用" : "Core unavailable"));
    const timer = setTimeout(fail, 25000);
    const accept = (reply: Reply) => {
      if(reply?.type==="eac-core-blocked")return ready.reject(Error(reply.message));
      if (reply?.type === "eac-core-busy") return fail(73);
      if (reply?.type !== "eac-core-ready") return;
      try { ready.resolve(connection(reply)); } catch (error) { ready.reject(error); }
    };
    proc.on("message", accept);
    proc.once("exit", fail);
    if (child) proc.send({ type: "eac-core-renew" }, error => { if (error) fail(); });
    else {
      child = proc;
      proc.on("error", fail);
      proc.once("exit", () => {
        if (child === proc) { child = undefined; pending = undefined; }
      });
    }
    return ready.promise.finally(() => {
      clearTimeout(timer);
      proc.off("exit", fail);
      proc.off("message", accept);
    });
  }
  function connect(): Promise<Connection> {
    if (stopped) return Promise.reject(new Error("Core stopped"));
    if (pending && Date.now() < expiresAt) return pending;
    expiresAt = Infinity;
    const attempt = pending = start();
    const clear = () => { if (pending === attempt) pending = undefined; };
    void attempt.then(conn => {
      if (desktop) clear();
      else if (pending === attempt) expiresAt = Date.parse(conn.session.expiresAt);
    }, clear);
    return attempt;
  }
  let draining: Promise<void> | undefined;
  function stop(): Promise<void> {
    stopped = true;
    const proc = child;
    if (!proc || proc.exitCode != null || proc.signalCode != null) return Promise.resolve();
    return draining ??= new Promise<void>(resolve => {
      const timer = setTimeout(() => proc.kill("SIGKILL"), 5000);
      proc.once("exit", () => { clearTimeout(timer); resolve(); });
      proc.kill("SIGTERM");
    });
  }
  return {connect,stop};
}
