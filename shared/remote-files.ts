/** File metadata observed inside a remote workspace; links are listed but not followed. */
export interface WorkspaceFileEntry {
  name: string;
  kind: "directory" | "file" | "link" | "other";
  bytes: number;
}

/** Maximum requested download chunk; omitted requests retain the original 12 KiB size. */
export const WORKSPACE_DOWNLOAD_CHUNK_BYTES = 256 * 1024;
export const WORKSPACE_LEGACY_CHUNK_BYTES = 12 * 1024;

/** Maximum binary payload accepted by a workspace upload request. */
export const WORKSPACE_UPLOAD_CHUNK_BYTES = 256 * 1024;
