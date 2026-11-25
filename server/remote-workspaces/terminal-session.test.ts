import { spawn } from "node:child_process";
import { expect, it, vi } from "vitest";
import { WorkspaceTerminalSession } from "./terminal-session.ts";
import { WORKSPACE_PTY_PROGRAM } from "./pty-program.ts";
it("routes a real PTY through owner-checked frames and releases on exit", async () => {
  const child = spawn("python3", ["-u", "-c", WORKSPACE_PTY_PROGRAM], { stdio: ["pipe", "pipe", "pipe"] });
  const released = vi.fn();
  const session = new WorkspaceTerminalSession(child, "owner", released);
  try {
    expect(() => session.poll("other", 0)).toThrow("owner");
    session.send("owner", { type: "input", data: Buffer.from("printf '\\x52\\x45\\x41\\x44\\x59\\n'\n").toString("base64") });
    await expect.poll(() => session.poll("owner", 0).frames.map(frame => Buffer.from(frame.data, "base64").toString()).join(""), { timeout: 5000 }).toContain("READY");
    session.close("owner");
    await expect.poll(() => released.mock.calls.length).toBe(1);
  } finally { child.kill("SIGKILL"); }
});
