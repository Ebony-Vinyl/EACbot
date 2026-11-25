import { join } from "node:path";
import { resolveIdentityFileReference } from "../../core/environments/identity-files.ts";

export function resolveManagedIdentity(dataDir: string, reference: string): string {
  return resolveIdentityFileReference(join(dataDir, "ssh", "identity-files.json"), reference);
}
