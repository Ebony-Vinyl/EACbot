import { streamWorkspaceFile } from "./remote-file-download";

interface FileDestination {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}
export type WorkspaceSavePicker = (options: { suggestedName: string }) => Promise<{ createWritable(): Promise<FileDestination> }>;
export class WorkspaceDownloadCleanupError extends Error {}

export function workspaceSavePicker(): WorkspaceSavePicker | undefined {
  const host = window as unknown as { showSaveFilePicker?: WorkspaceSavePicker };
  return host.showSaveFilePicker?.bind(window);
}

export async function saveWorkspaceFileToDisk(input: Omit<Parameters<typeof streamWorkspaceFile>[0], "write" | "maxBytes">, name: string, pick: WorkspaceSavePicker): Promise<void> {
  const handle = await pick({ suggestedName: name });
  input.signal.throwIfAborted();
  const destination = await handle.createWritable();
  try {
    input.signal.throwIfAborted();
    await streamWorkspaceFile({ ...input, write: chunk => destination.write(chunk) });
    input.signal.throwIfAborted();
    await destination.close();
  } catch (error) {
    try { await destination.abort(); }
    catch { throw new WorkspaceDownloadCleanupError("下载未完成，且临时写入未能正常中止，请检查目标文件。", { cause: error }); }
    throw error;
  }
}
