import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { scanOffline } from "./scan-client.ts";

const terminate = vi.hoisted(() => vi.fn(async () => 1));
vi.mock("node:worker_threads", () => ({
  Worker: class extends EventEmitter {
    async terminate() {
      const code = await terminate();
      this.emit("exit", code);
      return code;
    }
  },
}));

afterEach(() => {
  vi.useRealTimers();
});

it("terminates stalled scans and releases the slot for the next import", async () => {
  const target = process.env.EAC_CORE_DATA_DIR!;
  mkdirSync(target, { recursive: true });
  vi.useFakeTimers();
  for (const attempt of [1, 2]) {
    const result = expect(scanOffline("copy", target)).rejects.toThrow(
      "扫描超时",
    );
    await vi.advanceTimersByTimeAsync(600000);
    await result;
    expect(readdirSync(join(target, "import-scratch"))).toEqual([]);
    expect(terminate).toHaveBeenCalledTimes(attempt);
  }
});
