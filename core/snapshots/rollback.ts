import { chmodSync, linkSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { digest, type Entry, type Image, type Shadow } from "./shadow.ts";

export const same = (a?: Entry, b?: Entry) => a?.bytes === b?.bytes && a?.mode === b?.mode;
export function blocked(image: Image, name: string) {
  const parts = name.split("/");
  return parts.some((_, i) => image.get(parts.slice(0, i + 1).join("/"))?.mode === -1);
}

function content(image: Image, name: string) {
  const entry = image.get(name);
  return entry?.mode === -2 ? undefined : entry;
}

function sample(entry?: Entry) {
  if (!entry) return null;
  const data = Buffer.from(entry.bytes, "base64");
  return data.includes(0) ? `二进制文件（${data.length} 字节）` : data.subarray(0, 512).toString("utf8");
}

function check(shadow: Shadow, name: string, expected?: Entry, ignored = shadow.ignoredPaths([name])) {
  if (ignored.has(name) || !same(shadow.current(name), expected)) throw Error("路径冲突");
}

function replace(shadow: Shadow, name: string, expected?: Entry, target?: Entry) {
  check(shadow, name, expected);
  const file = shadow.path(name);
  const suffix = ".eac-" + randomUUID();
  const old = file + suffix;
  const staged = old + ".new";
  let stagedOwned = false;
  let moved = false;
  let installed = false;
  try {
    if (target) {
      writeFileSync(staged, Buffer.from(target.bytes, "base64"), { flag: "wx", mode: 0o600 });
      stagedOwned = true;
      chmodSync(staged, target.mode);
    }
    check(shadow, name, expected);
    if (expected) {
      renameSync(file, old);
      moved = true;
      if (!same(shadow.current(name + suffix), expected)) throw Error("内容已变化");
    }
    // link fails if another writer re-created the path. rename would replace their file.
    if (target) {
      linkSync(staged, file);
      installed = true;
      unlinkSync(staged);
    }
    if (moved) unlinkSync(old);
  } catch (error) {
    if (installed && same(shadow.current(name), target)) unlinkSync(file);
    if (moved) {
      linkSync(old, file);
      unlinkSync(old);
    }
    throw error;
  } finally {
    if (stagedOwned && !installed) unlinkSync(staged);
  }
}

export function preview(shadow: Shadow, run: string, undo = false) {
  const before = shadow.read(run, "before");
  const after = shadow.read(run, "after");
  const backup = undo ? shadow.read(run, "backup") : undefined;
  const from = undo ? before : after;
  const to = backup ?? before;
  const names = backup ? [...backup.keys()] : [...new Set([...before.keys(), ...after.keys()])].sort();
  const files = [];
  const ignored = shadow.ignoredPaths(names);
  for (const name of names) {
    if (blocked(before, name) || blocked(after, name)) continue;
    const source = from.get(name);
    const target = content(to, name);
    if (same(source, target)) continue;
    let conflict = false;
    try { check(shadow, name, source, ignored); } catch { conflict = true; }
    files.push({ name, current: sample(source), target: sample(target), conflict });
  }
  return { files, confirmation: digest(JSON.stringify([run, undo, [...from], [...to]])).slice(0, 12) };
}

export function restore(shadow: Shadow, run: string, paths: string[], confirmation: string, undo = false, backedUp?: () => void) {
  const view = preview(shadow, run, undo);
  if (!paths.length || new Set(paths).size !== paths.length || confirmation !== view.confirmation ||
      paths.some(name => !view.files.some(file => file.name === name && !file.conflict))) throw Error("确认摘要不匹配或文件冲突");
  const from = shadow.read(run, undo ? "before" : "after");
  const to = shadow.read(run, undo ? "backup" : "before");
  const backup: Image = new Map();
  for (const name of paths) {
    check(shadow, name, from.get(name));
    backup.set(name, from.get(name) ?? { mode: -2, bytes: "" });
  }
  shadow.save(run, undo ? "undo-backup" : "backup", backup);
  backedUp?.();
  const done: string[] = [];
  for (const name of paths) {
    try {
      replace(shadow, name, from.get(name), content(to, name));
      done.push(name);
    } catch {
      const failed = [name];
      for (const path of done.reverse()) {
        try { replace(shadow, path, content(to, path), from.get(path)); } catch { failed.push(path); }
      }
      throw Error("写入或恢复失败：" + failed.join("、"));
    }
  }
}

export function recoveryPreview(shadow: Shadow, run: string, undo: boolean) {
  const backup = shadow.read(run, undo ? "undo-backup" : "backup");
  const interrupted = shadow.read(run, undo ? "backup" : "before");
  const files = [];
  const ignored = shadow.ignoredPaths([...backup.keys()]);
  for (const name of backup.keys()) {
    const target = content(backup,name);
    const source = content(interrupted,name);
    let conflict = false;
    try {
      if (same(shadow.current(name),target)) continue;
      check(shadow,name,source,ignored);
    } catch { conflict = true; }
    files.push({name, current:sample(source),target:sample(target),conflict});
  }
  return {files, confirmation:digest(JSON.stringify(["recover",run,undo,[...backup],files])).slice(0,12)};
}

export function recover(shadow:Shadow, run:string, undo:boolean, paths:string[], confirmation:string) {
  const view = recoveryPreview(shadow,run,undo);
  if (view.confirmation !== confirmation || paths.length !== view.files.length ||
    view.files.some(file => file.conflict || !paths.includes(file.name))) throw Error("备份路径冲突或确认已失效");
  const from = shadow.read(run,undo ? "backup" : "before");
  const to = shadow.read(run,undo ? "undo-backup" : "backup");
  for (const name of paths) {
    try { replace(shadow,name,content(from,name),content(to,name)); }
    catch { throw Error("恢复中断，请重新预览：" + name); }
  }
}
