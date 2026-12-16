import { statSync } from "node:fs";
export function metadataCache<T>(read: () => T) {
  let held: { key: string; value: T } | undefined;
  return (file: string) => {
    const s = statSync(file, { bigint: true });
    const key = [file, s.dev, s.ino, s.mtimeNs, s.ctimeNs, s.size].join(":");
    if (held?.key !== key) held = { key, value: read() };
    return held.value;
  };
}
