import { scratch, discard } from "./scratch.ts";
import { Worker } from "node:worker_threads";
import type { scanCopy } from "./legacy-source.ts";
type Scan = ReturnType<typeof scanCopy>;
let running = false;
async function read(
  source: string,
  target: string,
  service?: { kind: string; name: string },
) {
  if (running) throw Error("已有副本扫描正在进行");
  running = true;
  let root: string | undefined;
  try {
    root = scratch(target);
    const worker = new Worker(
      new URL(
        import.meta.url.endsWith(".ts")
          ? "./scan-worker.ts"
          : "./scan-worker.js",
        import.meta.url,
      ),
      { workerData: { source, target, service, scratch: root } },
    );
    return await new Promise<{ scan: Scan; selected: unknown }>(
      (resolve, reject) => {
        let result: { scan: Scan; selected: unknown } | undefined;
        let failed = false;
        let expired = false;
        const timer = setTimeout(async () => {
          expired = true;
          try {
            await worker.terminate();
          } catch {
            console.warn("无法停止扫描，等待线程退出");
          }
        }, 600000);
        worker.once("message", (message) => {
          result = message;
        });
        worker.once("error", () => {
          failed = true;
        });
        worker.once("exit", (code) => {
          clearTimeout(timer);
          if (expired) reject(Error("扫描超时，请分批导入或检查磁盘"));
          else if (failed || code !== 0 || !result)
            reject(Error("无法扫描离线副本"));
          else resolve(result);
        });
      },
    );
  } finally {
    if (root) discard(root);
    running = false;
  }
}
export async function scanOffline(source: string, target: string) {
  const { scan } = await read(source, target);
  for (const e of scan.entries) if (e.bytes) e.bytes = Buffer.from(e.bytes);
  return scan;
}
export async function readService(
  source: string,
  target: string,
  kind: string,
  name: string,
) {
  return (await read(source, target, { kind, name })).selected;
}
