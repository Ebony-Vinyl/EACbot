import { createHash } from "node:crypto";
import { createReadStream, constants } from "node:fs";
import { copyFile, lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { git } from "./git.ts";

export async function regular(root: string, name: string) {
  const path = join(root, name);
  if ((await lstat(path)).isFile() && await realpath(path) === path) return path;
  throw new Error("不允许链接或特殊文件");
}

export async function optionalText(root: string, name: string) {
  try {
    const file = await regular(root, name);
    if ((await lstat(file)).size > 1024 * 1024) throw new Error("配置文件过大");
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function ignored(root: string) {
  return (await git(root, "ls-files", "--others", "--ignored", "--exclude-standard", "-z")).split("\0").filter(Boolean);
}

export async function copyIncluded(root: string, target: string, limits = { bytes: 2 ** 31, files: 50_000 }) {
  const config = await optionalText(root, ".worktreeinclude");
  if (!config) return;
  const names = new Set(config.split(/\r?\n/).map(line => line.trim().replace(/\/$/, "")).filter(line => line && !line.startsWith("#")));
  for (const name of names) {
    if (/[\\:*?[\]]/.test(name) || name.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) {
      throw new Error("只允许仓库内的字面相对路径");
    }
  }
  const planned = [];
  let bytes = 0;
  for (const file of await ignored(root)) {
    let part = file;
    while (!names.has(part) && part.includes("/")) part = part.slice(0, part.lastIndexOf("/"));
    if (!names.has(part)) continue;
    const source = await regular(root, file);
    bytes += (await lstat(source)).size;
    if (bytes > limits.bytes || planned.length >= limits.files) throw new Error("超过工作区复制上限");
    planned.push({ source, file });
  }
  for (const { source, file } of planned) {
    let parent = target;
    for (const component of file.split("/").slice(0, -1)) {
      parent = join(parent, component);
      try { await mkdir(parent); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      if (await realpath(parent) !== parent || !(await lstat(parent)).isDirectory()) throw new Error("目标目录不可为链接");
    }
    const dest = join(target, file);
    if (dirname(dest) !== parent) throw new Error("目标目录不匹配");
    await copyFile(source, dest, constants.COPYFILE_EXCL);
  }
}
