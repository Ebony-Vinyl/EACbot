import { supportsWorkspaceCapability } from "./access.ts";
import { randomUUID } from "node:crypto";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { DATA_DIR, type AppConfig } from "../config.ts";
import { augmentedPath } from "../env-path.ts";
import { spawnCli } from "../procs.ts";
import { prepareVpsSsh } from "../vps-ssh.ts";
import { vpsComputerStatus, vpsDockerArgs } from "../vps-computer.ts";
import { VM_WORKSPACE_GUEST } from "../container-computer.ts";
import { WORKSPACE_PTY_PROGRAM } from "./pty-program.ts";
import { WorkspaceTerminalSession } from "./terminal-session.ts";

export class WorkspaceTerminals {
  readonly #sessions = new Map<string, { owner: string; session: WorkspaceTerminalSession }>();
  readonly #revoked = new Set<string>();
  #opening = 0;
  async open(cfg: AppConfig, workspaceId: string, owner: string, release: () => void, valid: () => boolean = () => true): Promise<string> {
    this.#opening++;
    try {
      if (this.#sessions.size + this.#opening > 32) throw Object.assign(new Error("terminal capacity reached"), { status: 429 });
      const status = await vpsComputerStatus(cfg, workspaceId);
      if (!supportsWorkspaceCapability(status, "terminal") || !status.container_id || !status.sshAlias) throw Object.assign(new Error("workspace not ready"), { status: 409 });
      if (this.#revoked.has(owner) || !valid()) throw Object.assign(new Error("terminal connection was revoked"), { status: 403 });
      const ssh = prepareVpsSsh(DATA_DIR, augmentedPath());
      const child = spawnCli("docker", vpsDockerArgs(status.sshAlias, ["exec", "-i", "--user", "cua", "--workdir", VM_WORKSPACE_GUEST, "-e", "HOME=/home/cua", "-e", "DISPLAY=:1", status.container_id, "python3", "-u", "-c", WORKSPACE_PTY_PROGRAM]), {
        shell: false, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PATH: ssh.path },
      }) as ChildProcessWithoutNullStreams;
      const id = randomUUID();
      const session = new WorkspaceTerminalSession(child, owner, () => {
        release();
        const expiry = setTimeout(() => this.#sessions.delete(id), 60_000); expiry.unref();
      }, () => !this.#revoked.has(owner) && valid());
      this.#sessions.set(id, { owner, session });
      return id;
    } catch (error) { release(); throw error; } finally { this.#opening--; }
  }
  get(id: string): WorkspaceTerminalSession {
    const entry = this.#sessions.get(id);
    if (!entry) throw Object.assign(new Error("terminal not found"), { status: 404 });
    return entry.session;
  }
  closeOwner(owner: string): void {
    this.#revoked.add(owner);
    for (const entry of this.#sessions.values()) if (entry.owner === owner) entry.session.close(owner);
  }
}
