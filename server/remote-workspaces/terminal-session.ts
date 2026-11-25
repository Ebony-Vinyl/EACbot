import type { ChildProcessWithoutNullStreams } from "node:child_process";

export interface TerminalFrame { sequence: number; data: string }
export class WorkspaceTerminalSession {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #owner: string;
  readonly #release: () => void;
  readonly #valid: () => boolean;
  readonly #frames: TerminalFrame[] = [];
  #sequence = 0;
  #buffer = "";
  #bytes = 0;
  #closed = false;
  #closing = false;
  #exitCode: number | null = null;
  #timer: ReturnType<typeof setTimeout>;
  constructor(child: ChildProcessWithoutNullStreams, owner: string, release: () => void, valid: () => boolean = () => true) {
    this.#child = child; this.#owner = owner; this.#release = release; this.#valid = valid;
    this.#timer = setTimeout(() => this.close(owner), 60_000); this.#timer.unref();
    child.stdout.on("data", chunk => this.#receive(chunk.toString("utf8")));
    child.stderr.on("data", () => {});
    child.stdin.on("error", () => this.close(owner));
    child.once("error", () => this.#finish(-1));
    child.once("exit", code => this.#finish(code));
  }
  #finish(code: number | null) {
    if (this.#closed) return;
    this.#closed = true; this.#exitCode = code; clearTimeout(this.#timer); this.#release();
  }
  #receive(text: string) {
    this.#buffer += text;
    if (this.#buffer.length > 256 * 1024) { this.close(this.#owner); return; }
    for (;;) {
      const end = this.#buffer.indexOf("\n"); if (end < 0) return;
      const line = this.#buffer.slice(0, end); this.#buffer = this.#buffer.slice(end + 1);
      try {
        const frame = JSON.parse(line);
        if (frame.type === "output" && typeof frame.data === "string" && frame.data.length <= 32768 && /^[A-Za-z0-9+/]*={0,2}$/.test(frame.data)) {
          this.#frames.push({ sequence: ++this.#sequence, data: frame.data }); this.#bytes += frame.data.length;
          while (this.#bytes > 1024 * 1024) this.#bytes -= this.#frames.shift()!.data.length;
        } else if (frame.type !== "exit") throw new Error("invalid PTY frame");
      } catch { this.close(this.#owner); return; }
    }
  }
  #authorize(owner: string) {
    if (owner !== this.#owner) throw Object.assign(new Error("terminal owner mismatch"), { status: 403 });
  }
  #checkValid() {
    if (!this.#valid()) { this.close(this.#owner); throw Object.assign(new Error("terminal target or session changed"), { status: 409 }); }
  }
  poll(owner: string, since: number) {
    this.#authorize(owner); this.#checkValid();
    if (!Number.isSafeInteger(since) || since < 0 || since > this.#sequence) throw Object.assign(new Error("invalid terminal cursor"), { status: 400 });
    if (this.#frames.length && since < this.#frames[0].sequence - 1) throw Object.assign(new Error("terminal output expired; reconnect"), { status: 409 });
    if (!this.#closed) this.#timer.refresh();
    return { frames: this.#frames.filter(frame => frame.sequence > since), cursor: this.#sequence, closed: this.#closed, exitCode: this.#exitCode };
  }
  send(owner: string, frame: { type: "input"; data: string } | { type: "resize"; rows: number; cols: number }) {
    this.#authorize(owner); this.#checkValid();
    if (this.#closed || this.#closing) throw Object.assign(new Error("terminal closed"), { status: 409 });
    if (frame.type === "input") {
      if (typeof frame.data !== "string" || frame.data.length > 21848 || !/^[A-Za-z0-9+/]*={0,2}$/.test(frame.data)) throw new Error("invalid terminal input");
    } else if (frame.type !== "resize" || !Number.isInteger(frame.rows) || !Number.isInteger(frame.cols) || frame.rows < 1 || frame.cols < 1 || frame.rows > 500 || frame.cols > 500) throw new Error("invalid terminal dimensions");
    if (this.#child.stdin.writableLength > 65536) throw Object.assign(new Error("terminal input backpressure"), { status: 429 });
    this.#timer.refresh(); this.#child.stdin.write(JSON.stringify(frame) + "\n");
  }
  close(owner: string) {
    this.#authorize(owner);
    if (this.#closed) return;
    if (this.#closing) return;
    this.#closing = true;
    this.#child.stdin.end();
    const kill = setTimeout(() => this.#child.kill("SIGKILL"), 3000); kill.unref();
    this.#child.once("exit", () => clearTimeout(kill));
  }
}
