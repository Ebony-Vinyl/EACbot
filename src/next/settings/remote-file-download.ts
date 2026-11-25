import { WORKSPACE_DOWNLOAD_CHUNK_BYTES } from "../../../shared/remote-files";
interface FileDownloadInput {
  hostId: string; workspaceId: string; path: string; signal: AbortSignal;
  progress: (received: number, total: number) => void;
  observedVersion?: (version: string) => void;
}

export async function streamWorkspaceFile(input: FileDownloadInput & {
  write: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>;
  maxBytes?: number;
}): Promise<void> {
  let offset = 0;
  let version: string | undefined;
  let size: number | undefined;
  for (;;) {
    input.signal.throwIfAborted();
    const response = await fetch(`/api/computers/hosts/${encodeURIComponent(input.hostId)}/workspaces/${encodeURIComponent(input.workspaceId)}/read-file`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: input.path, offset, version, chunkBytes: WORKSPACE_DOWNLOAD_CHUNK_BYTES }), signal: input.signal,
    });
    const body = await response.json();
    input.signal.throwIfAborted();
    if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `下载失败（${response.status}）`);
    if (body.hostId !== input.hostId || body.workspaceId !== input.workspaceId || body.path !== input.path || body.offset !== offset || typeof body.data !== "string" || typeof body.version !== "string" || !Number.isSafeInteger(body.size) || body.size < 0 || !Number.isSafeInteger(body.nextOffset)) throw new Error("文件分块响应不匹配。");
    if ((version !== undefined && body.version !== version) || (size !== undefined && body.size !== size)) throw new Error("文件已变化，请重新下载。");
    if (input.maxBytes !== undefined && body.size > input.maxBytes) throw new Error("浏览器下载暂支持不超过 128 MiB 的文件。");
    if (body.data.length > Math.ceil(WORKSPACE_DOWNLOAD_CHUNK_BYTES / 3) * 4) throw new Error("文件分块过大。");
    const bytes = Uint8Array.from(atob(body.data), char => char.charCodeAt(0));
    if (bytes.length > WORKSPACE_DOWNLOAD_CHUNK_BYTES || body.nextOffset !== offset + bytes.length || body.nextOffset > body.size || body.done !== (body.nextOffset === body.size) || (!body.done && bytes.length === 0)) throw new Error("文件分块不完整。");
    await input.write(bytes);
    input.signal.throwIfAborted();
    offset = body.nextOffset; version = body.version; size = body.size;
    input.progress(offset, size!);
    if (body.done) { input.observedVersion?.(body.version); return; }
  }
}

export async function downloadWorkspaceFile(input: FileDownloadInput): Promise<Blob> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  await streamWorkspaceFile({ ...input, maxBytes: 128 * 1024 * 1024, write: async chunk => { chunks.push(chunk); } });
  return new Blob(chunks, { type: "application/octet-stream" });
}
