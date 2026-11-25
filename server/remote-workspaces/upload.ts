import { WORKSPACE_UPLOAD_CHUNK_BYTES } from "../../shared/remote-files.ts";
import { workspacePathParts } from "./files.ts";
import type { AppConfig } from "../config.ts";
import { runWorkspaceScript } from "./command.ts";

export interface UploadChunk {
  path: string;
  uploadId: string;
  offset: number;
  data: string;
  done: boolean;
  abort?: boolean;
  expectedVersion?: string;
}

export function uploadCommand(input: UploadChunk): string {
  const parts = workspacePathParts(input.path);
  if (!parts.length || !/^[a-f0-9-]{36}$/.test(input.uploadId) || !Number.isSafeInteger(input.offset) || input.offset < 0 || typeof input.done !== "boolean" || typeof input.data !== "string" || input.data.length > Math.ceil(WORKSPACE_UPLOAD_CHUNK_BYTES / 3) * 4 || input.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data) || Buffer.from(input.data, "base64").length > WORKSPACE_UPLOAD_CHUNK_BYTES || Buffer.from(input.data, "base64").toString("base64") !== input.data) throw new Error("invalid upload chunk");
  if (input.expectedVersion !== undefined && (typeof input.expectedVersion !== "string" || !/^[0-9]+(?::[0-9]+){4}$/.test(input.expectedVersion))) throw new Error("invalid expected file version");
  const payload = Buffer.from(JSON.stringify({ ...input, parts })).toString("base64");
  if (input.abort !== undefined && typeof input.abort !== "boolean") throw new Error("invalid abort flag");
  return `python3 - <<'EAC_UPLOAD_PY'\nimport os, json, base64, stat
r = json.loads(base64.b64decode('${payload}'))
parent = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
try:
    for part in r['parts'][:-1]:
        child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        os.close(parent)
        parent = child
    name = r['parts'][-1]
    temporary = '.eac-upload-' + r['uploadId']
    if name.startswith('.eac-upload-'):
        raise ValueError('Reserved upload name')
    if r.get('abort'):
        try:
            os.unlink(temporary, dir_fd=parent)
        except FileNotFoundError:
            pass
        print(json.dumps(dict(nextOffset=r['offset'], done=r['done'])))
        raise SystemExit(0)
    data = base64.b64decode(r['data'], validate=True)
    flags = os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
    if r['offset'] == 0:
        flags |= os.O_CREAT | os.O_EXCL
    fd = os.open(temporary, flags, 0o600, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size != r['offset']:
            raise ValueError('Upload offset mismatch; restart upload')
        os.lseek(fd, r['offset'], os.SEEK_SET)
        remaining = memoryview(data)
        while remaining:
            count = os.write(fd, remaining)
            remaining = remaining[count:]
        os.fsync(fd)
        if r['done']:
            staged = os.stat(temporary, dir_fd=parent, follow_symlinks=False)
            opened = os.fstat(fd)
            if (staged.st_dev, staged.st_ino) != (opened.st_dev, opened.st_ino):
                raise ValueError('Upload temporary file changed')
            if r.get('expectedVersion'):
                previous = os.stat(name, dir_fd=parent, follow_symlinks=False)
                if not stat.S_ISREG(previous.st_mode):
                    raise ValueError('Only a regular file can be replaced')
                version = str(previous.st_dev) + ':' + str(previous.st_ino) + ':' + str(previous.st_size) + ':' + str(previous.st_mtime_ns) + ':' + str(previous.st_ctime_ns)
                if version != r['expectedVersion']:
                    raise ValueError('File changed; reload before saving')
                os.fchmod(fd, stat.S_IMODE(previous.st_mode) & 0o777)
                os.replace(temporary, name, src_dir_fd=parent, dst_dir_fd=parent)
            else:
                os.link(temporary, name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
                os.unlink(temporary, dir_fd=parent)
            os.fsync(parent)
        print(json.dumps(dict(nextOffset=r['offset']+len(data), done=r['done'])))
    finally:
        os.close(fd)
finally:
    os.close(parent)
EAC_UPLOAD_PY`;
}

export async function uploadWorkspaceChunk(cfg: AppConfig, botId: string, input: UploadChunk) {
  const result = await runWorkspaceScript(cfg, botId, uploadCommand(input));
  const body = JSON.parse(result.stdout) as { nextOffset: number; done: boolean };
  if (body.nextOffset !== input.offset + Buffer.from(input.data, "base64").length || body.done !== input.done) throw new Error("upload acknowledgement mismatch");
  return body;
}
