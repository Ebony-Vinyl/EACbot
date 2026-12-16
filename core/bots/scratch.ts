import { randomUUID } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

function base(target: string) {
  const root = join(realpathSync(target), "import-scratch");
  if (!lstatSync(root, { throwIfNoEntry: false }))
    mkdirSync(root, { mode: 0o700 });
  if (!lstatSync(root).isDirectory() || realpathSync(root) !== root)
    throw Error("导入暂存目录不可用");
  chmodSync(root, 0o700);
  return root;
}
export function scratch(target: string) {
  const path = join(base(target), randomUUID());
  mkdirSync(path, { mode: 0o700 });
  return path;
}
export function discard(path: string) {
  try {
    if (realpathSync(path) !== path || !lstatSync(path).isDirectory())
      throw Error();
    rmSync(path, { recursive: true });
  } catch {
    console.warn("导入暂存目录未清理，请检查磁盘权限");
  }
}
export function recoverScratch(target: string) {
  const root = base(target);
  for (const id of readdirSync(root))
    if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
      discard(join(root, id));
}
