import { WORKSPACE_UPLOAD_CHUNK_BYTES } from "../../../shared/remote-files";
export async function uploadWorkspaceFile(input: {
  hostId: string; workspaceId: string; path: string; file: Blob; signal: AbortSignal; expectedVersion?: string;
  progress: (sent: number, total: number) => void;
}): Promise<void> {
  const uploadId = crypto.randomUUID();
  const url = `/api/computers/hosts/${encodeURIComponent(input.hostId)}/workspaces/${encodeURIComponent(input.workspaceId)}/upload`;
  let offset = 0;
  const request = (body: unknown, signal: AbortSignal) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  try {
    do {
      input.signal.throwIfAborted();
      const bytes = new Uint8Array(await input.file.slice(offset, offset + WORKSPACE_UPLOAD_CHUNK_BYTES).arrayBuffer());
      const segments: string[] = [];
      for (let start = 0; start < bytes.length; start += 8192) segments.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
      const data = btoa(segments.join(""));
      const done = offset + bytes.length === input.file.size;
      const response = await request({ path: input.path, uploadId, offset, data, done, expectedVersion: input.expectedVersion }, input.signal);
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `上传失败（${response.status}）`);
      if (body.hostId !== input.hostId || body.workspaceId !== input.workspaceId || body.path !== input.path || body.uploadId !== uploadId || body.nextOffset !== offset + bytes.length || body.done !== done) throw new Error("上传确认与当前文件不匹配。");
      offset = body.nextOffset;
      input.progress(offset, input.file.size);
      if (done) return;
    } while (offset < input.file.size);
  } catch (error) {
    try {
      const cleanupSignal = AbortSignal.timeout(120_000);
      for (;;) {
        const cleaned = await request({ path: input.path, uploadId, offset: 0, data: "", done: false, abort: true }, cleanupSignal);
        if (cleaned.ok) break;
        const body = await cleaned.json().catch(() => null);
        if (cleaned.status !== 409 || typeof body?.error !== "string" || !body.error.includes("being changed")) throw new Error("cleanup failed");
        await new Promise(resolve => setTimeout(resolve, 1000));
        cleanupSignal.throwIfAborted();
      }
    } catch {
      throw new Error("上传未确认完成，临时文件清理失败。请刷新目录检查目标文件和 .eac-upload- 临时文件。");
    }
    throw error;
  }
}
