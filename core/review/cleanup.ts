import { lstat, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function cleanupReviews(temp = tmpdir(), now = Date.now()) {
  const root = await realpath(temp);
  const cutoff = now - 3600000;
  const uid = process.getuid?.();
  for (const entry of await readdir(root,{withFileTypes:true})) {
    if (!entry.isDirectory() || !/^eac-review-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    const dir = join(root, entry.name);
    try {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.mtimeMs >= cutoff || (uid !== undefined && info.uid !== uid)) continue;
      const files = await readdir(dir,{withFileTypes:true});
      if (files.some(file => !file.isFile() || !["before","after"].includes(file.name))) continue;
      const paths = files.map(file => join(dir,file.name));
      const stats = await Promise.all(paths.map(path => lstat(path)));
      if (stats.some(file => !file.isFile() || file.nlink !== 1 || file.mtimeMs >= cutoff || (uid !== undefined && file.uid !== uid))) continue;
      for (const path of paths) {
        const check = await lstat(dir);
        if (!check.isDirectory() || check.ino !== info.ino || check.dev !== info.dev) throw Error("目录已变更");
        await unlink(path);
      }
      await rmdir(dir);
    } catch {
      continue;
    }
  }
}
