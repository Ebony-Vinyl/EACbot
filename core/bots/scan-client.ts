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
  try {
    return await new Promise<{ scan: Scan; selected: unknown }>(
      (resolve, reject) => {
        const worker = new Worker(
          new URL(
            import.meta.url.endsWith(".ts")
              ? "./scan-worker.ts"
              : "./scan-worker.js",
            import.meta.url,
          ),
          { workerData: { source, target, service }, env: { ...process.env } },
        );
        const fail = () => reject(Error("无法扫描离线副本"));
        worker.once("error", fail);
        worker.once("exit", fail);
        worker.once("message", resolve);
      },
    );
  } finally {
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
