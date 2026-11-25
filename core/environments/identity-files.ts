import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

function privateFile(path: string): void {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) throw new Error("SSH identity configuration requires a regular private file");
  if (process.platform === "win32") throw new Error("SSH identity references require Windows ACL support before use");
  if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) throw new Error("SSH identity file must belong to this user and deny group/other access");
}

export function resolveIdentityFileReference(registry: string, reference: string): string {
  if (!reference || reference.length > 200 || Array.from(reference).some(character => character.charCodeAt(0) < 32)) throw new Error("Invalid SSH credential reference");
  privateFile(registry);
  const document = JSON.parse(readFileSync(registry, "utf8"));
  if (document?.version !== 1 || !document.identities || typeof document.identities !== "object" || Array.isArray(document.identities) || Object.keys(document.identities).length > 256) throw new Error("Invalid SSH identity reference configuration");
  const path = Object.hasOwn(document.identities, reference) ? document.identities[reference] : undefined;
  if (typeof path !== "string" || !isAbsolute(path) || Array.from(path).some(character => character.charCodeAt(0) < 32)) throw new Error("SSH credential reference has no valid local identity file");
  privateFile(path);
  return path;
}
