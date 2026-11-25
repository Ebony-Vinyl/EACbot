import { createHash } from "node:crypto";
export function stableRemoteId(namespace: string, value: string): string {
  return `${namespace}-${createHash("sha256").update(value).digest("hex")}`;
}
