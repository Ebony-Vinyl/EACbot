import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { WORKSPACE_PTY_PROGRAM } from "./pty-program.ts";
it("provides a real TTY, resizes it, and exits after stdin closes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-pty-test-"));
  const child = spawn("python3", ["-u", "-c", WORKSPACE_PTY_PROGRAM], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
  let output = ""; let pending = "";
  child.stdout.on("data", data => {
    pending += data.toString();
    for (;;) {
      const end = pending.indexOf("\n"); if (end < 0) break;
      const frame = JSON.parse(pending.slice(0, end)); pending = pending.slice(end + 1);
      if (frame.type === "output") output += Buffer.from(frame.data, "base64").toString();
    }
  });
  const exited = new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); });
  try {
    child.stdin.write(JSON.stringify({ type: "resize", rows: 31, cols: 97 }) + "\n");
    child.stdin.write(JSON.stringify({ type: "input", data: Buffer.from("test -t 0 && printf 'TTY_OK\\n'; stty size\n").toString("base64") }) + "\n");
    await expect.poll(() => output, { timeout: 5000 }).toContain("31 97");
    expect(output).toContain("TTY_OK");
    child.stdin.end();
    await expect(exited).resolves.toBe(0);
  } finally { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
}, 10000);
