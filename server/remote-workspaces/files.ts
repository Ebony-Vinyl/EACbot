import type { AppConfig } from "../config.ts";
import { runWorkspaceCommand } from "./command.ts";

import type { WorkspaceFileEntry } from "../../shared/remote-files.ts";
import { WORKSPACE_DOWNLOAD_CHUNK_BYTES, WORKSPACE_LEGACY_CHUNK_BYTES } from "../../shared/remote-files.ts";

export function workspacePathParts(path: string): string[] {
  if (path.length > 4096 || path.includes("\0") || path.includes("\\") || path.startsWith("/")) throw new Error("path must be relative to the workspace");
  const parts = path.split("/").filter(part => part !== "" && part !== ".");
  if (parts.some(part => part === "..")) throw new Error("path cannot leave the workspace");
  return parts;
}

export function directoryCommand(path: string): string {
  const encoded = Buffer.from(JSON.stringify(workspacePathParts(path))).toString("base64");
  return `python3 - <<'EAC_FILES_PY'\nimport os, stat, json, base64
parts = json.loads(base64.b64decode('${encoded}'))
fd = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
try:
    for part in parts:
        child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
        os.close(fd)
        fd = child
    names = os.listdir(fd)
    if len(names) > 2000:
        raise ValueError('Directory has more than 2000 entries; open a smaller directory')
    entries = []
    for name in sorted(names):
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        kind = 'link' if stat.S_ISLNK(info.st_mode) else 'directory' if stat.S_ISDIR(info.st_mode) else 'file' if stat.S_ISREG(info.st_mode) else 'other'
        entries.append(dict(name=name, kind=kind, bytes=info.st_size))
    print(json.dumps(dict(entries=entries), ensure_ascii=True))
finally:
    os.close(fd)
EAC_FILES_PY`;
}

export async function listWorkspaceFiles(cfg: AppConfig, botId: string, path: string): Promise<{ entries: WorkspaceFileEntry[] }> {
  const result = await runWorkspaceCommand(cfg, botId, directoryCommand(path));
  const body = JSON.parse(result.stdout) as { entries?: WorkspaceFileEntry[] };
  if (!Array.isArray(body.entries) || body.entries.some(entry => typeof entry.name !== "string" || entry.name.includes("/") || !["directory", "file", "link", "other"].includes(entry.kind) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0)) throw new Error("invalid directory response");
  return { entries: body.entries };
}

export function fileReadCommand(path: string, offset: number, version?: string, chunkBytes = WORKSPACE_LEGACY_CHUNK_BYTES): string {
  const parts = workspacePathParts(path);
  if (!parts.length || !Number.isSafeInteger(offset) || offset < 0) throw new Error("invalid file read request");
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > WORKSPACE_DOWNLOAD_CHUNK_BYTES) throw new Error("invalid download chunk size");
  const payload = Buffer.from(JSON.stringify({ parts, offset, version, chunkBytes })).toString("base64");
  return `python3 - <<'EAC_READ_PY'\nimport os, stat, json, base64
request = json.loads(base64.b64decode('${payload}'))
parts = request['parts']
parent = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
try:
    for part in parts[:-1]:
        child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        os.close(parent)
        parent = child
    fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('Only regular files can be downloaded')
        version = str(info.st_dev) + ':' + str(info.st_ino) + ':' + str(info.st_size) + ':' + str(info.st_mtime_ns) + ':' + str(info.st_ctime_ns)
        if request.get('version') and request['version'] != version:
            raise ValueError('File changed during download; restart the download')
        if request['offset'] > info.st_size:
            raise ValueError('Offset is beyond the end of the file')
        os.lseek(fd, request['offset'], os.SEEK_SET)
        data = os.read(fd, request['chunkBytes'])
        after = os.fstat(fd)
        if (info.st_size, info.st_mtime_ns, info.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError('File changed during read')
        print(json.dumps(dict(data=base64.b64encode(data).decode('ascii'), offset=request['offset'], nextOffset=request['offset']+len(data), size=info.st_size, version=version, done=request['offset']+len(data)==info.st_size)))
    finally:
        os.close(fd)
finally:
    os.close(parent)
EAC_READ_PY`;
}

export async function readWorkspaceFile(cfg: AppConfig, botId: string, path: string, offset: number, version?: string, chunkBytes = WORKSPACE_LEGACY_CHUNK_BYTES) {
  const result = await runWorkspaceCommand(cfg, botId, fileReadCommand(path, offset, version, chunkBytes));
  const body = JSON.parse(result.stdout) as { data: string; offset: number; nextOffset: number; size: number; version: string; done: boolean };
  if (typeof body.data !== "string" || body.data.length > Math.ceil(chunkBytes / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.data) || body.offset !== offset || !Number.isSafeInteger(body.nextOffset) || body.nextOffset < offset || body.nextOffset - offset > chunkBytes || typeof body.version !== "string" || !Number.isSafeInteger(body.size) || body.size < body.nextOffset || body.done !== (body.nextOffset === body.size)) throw new Error("invalid file read response");
  if (Buffer.from(body.data, "base64").length !== body.nextOffset - offset) throw new Error("invalid file chunk length");
  return body;
}
