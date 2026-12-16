import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve, sep, dirname } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";

export const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export type Entry = { bytes: string; mode: number };
export type Image = Map<string, Entry>;
const limit = 16 * 1024 * 1024;
const EXCLUDES = `# EACbot checkpoint excludes — never snapshotted
.git/
.svn/
.hg/
.eacbot-secrets/
node_modules/
bower_components/
.pnpm-store/
.venv/
venv/
.direnv/
__pycache__/
.pytest_cache/
.mypy_cache/
.ruff_cache/
.tox/
.gradle/
Pods/
dist/
build/
out/
.next/
.nuxt/
.output/
.svelte-kit/
target/
coverage/
.cache/
.parcel-cache/
.turbo/
.vite/
.terraform/
*.log
logs/
*.tmp
*.swp
.DS_Store
Thumbs.db
*.env*
.env
.env.*
*.pem
*.key
*.jpg
*.jpeg
*.png
*.gif
*.bmp
*.tiff
*.webp
*.ico
*.icns
*.psd
*.mp3
*.wav
*.flac
*.ogg
*.mp4
*.mov
*.avi
*.mkv
*.webm
*.zip
*.tar
*.gz
*.tgz
*.bz2
*.xz
*.7z
*.rar
*.jar
*.iso
*.dmg
*.sqlite
*.sqlite3
*.db
*.parquet
*.onnx
*.safetensors
*.gguf
`;

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

export class Shadow {
  readonly root: string;
  readonly repo: string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(storage: string, workspace: string, root: string) {
    if (root.split(sep).some(name => /^\.(git|eacbot-secrets)$/i.test(name))) throw Error("受保护目录");
    this.root = root;
    mkdirSync(storage, { recursive: true, mode: 0o700 });
    storage = realpathSync(storage);
    this.repo = join(storage, digest(workspace));
    if (realpathSync(root) !== root || dirname(root) === root || (resolve(storage) + sep).startsWith(root + sep)) throw Error("工作区路径不可用");
    const home = homedir();
    if ([home, ...["Documents", "Desktop", "Downloads"].map(name => join(home, name))].some(path => stat(path) && realpathSync(path) === root)) throw Error("受保护目录");
    this.env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" };
    if (stat(this.repo) && realpathSync(this.repo) !== this.repo) throw Error("影子仓库路径异常");
    if (!stat(join(this.repo, "HEAD"))) {
      mkdirSync(this.repo, { recursive: true, mode: 0o700 });
      execFileSync("git", ["init", "--bare", "--quiet", "--template=", this.repo], { env: this.env, cwd: storage });
    }
    mkdirSync(join(this.repo, "info"), { recursive: true });
    writeFileSync(join(this.repo, "info", "exclude"), EXCLUDES + ".git\n.eacbot-secrets\n");
    this.env.GIT_DIR = this.repo;
    this.env.GIT_WORK_TREE = root;
  }

  private git(args: string[], input?: string) {
    return execFileSync("git", args, { cwd: this.root, env: this.env, encoding: "utf8", stdio: "pipe", input, maxBuffer: limit * 2, timeout: 15000 });
  }

  ref(run: string, side: string) {
    return "refs/eac/" + digest(run) + "/" + side;
  }

  save(run: string, side: string, files: Image) {
    const hash = this.git(["hash-object", "-w", "--stdin"], JSON.stringify([...files])).trim();
    this.git(["update-ref", this.ref(run, side), hash]);
    return hash;
  }

  has(run: string, side: string) {
    try { this.git(["cat-file", "-e", this.ref(run, side)]); return true; }
    catch { return false; }
  }

  read(run: string, side: string): Image {
    const rows: [string, Entry][] = JSON.parse(this.git(["cat-file", "blob", this.ref(run, side)]));
    return new Map(rows);
  }

  prune(run: string) {
    for (const side of ["before", "after", "backup", "undo-backup"]) this.git(["update-ref", "-d", this.ref(run, side)]);
    this.git(["prune", "--expire=now"]);
  }

  path(name: string) {
    const pieces = name.split("/");
    if (realpathSync(this.root) !== this.root || /[\\:\ufffd]/u.test(name) || [...name].some(c => c.charCodeAt(0) < 32) ||
      pieces.some(p => !p || /[. ]$/.test(p) || /^\.(git|eacbot-secrets)$/i.test(p))) throw Error("不安全路径");
    let dir = this.root;
    for (const part of pieces.slice(0, -1)) {
      dir = join(dir, part);
      if (!stat(dir)?.isDirectory() || realpathSync(dir) !== dir || stat(join(dir, ".git"))) throw Error("父目录不可用");
    }
    const path = join(dir, pieces.at(-1)!);
    const info = stat(path);
    if (info && (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path || info.size > limit)) throw Error("不是独立普通文件");
    return path;
  }

  current(name: string): Entry | undefined {
    const path = this.path(name);
    const info = stat(path);
    return info ? { bytes: readFileSync(path).toString("base64"), mode: info.mode & 0o777 } : undefined;
  }

  ignoredPaths(names: string[]) {
    if (!names.length) return new Set<string>();
    try {
      return new Set(this.git(["check-ignore", "--no-index", "--stdin", "-z"], names.join("\0") + "\0").split("\0"));
    } catch (e) {
      if ((e as { status?: number }).status === 1) return new Set<string>();
      throw e;
    }
  }

  async capture(run: string, side: string) {
    const { stdout } = await promisify(execFile)("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
      cwd: this.root, env: this.env, timeout: 30000, maxBuffer: limit,
    });
    const blocked = (await promisify(execFile)("git", ["ls-files", "--others", "--ignored", "--directory", "--exclude-standard", "-z"], {
      cwd: this.root, env: this.env, timeout: 30000, maxBuffer: limit,
    })).stdout.split("\0").filter(Boolean);
    const files: Image = new Map();
    let size = 0;
    for (const name of stdout.split("\0")) {
      if (!name) continue;
      if (name.endsWith("/")) { blocked.push(name); continue; }
      let entry;
      try { entry = this.current(name); } catch { blocked.push(name); continue; }
      if (!entry) { blocked.push(name); continue; }
      if (files.size % 64 === 0) await new Promise<void>(resolve => setImmediate(resolve));
      size += entry.bytes.length + Buffer.byteLength(name) + 64;
      if (size > limit || files.size >= 10000) throw Error("快照过大");
      files.set(name, entry);
    }
    for (const name of blocked) files.set(name.replace(/\/$/, ""), { mode: -1, bytes: "" });
    if (Buffer.byteLength(JSON.stringify([...files])) > limit) throw Error("快照过大");
    this.save(run, side, files);
  }
}
