import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { directoryCommand, workspacePathParts } from "./files.ts";
it("refuses absolute and parent paths", () => {
  for (const path of ["/etc", "../a", "a/../b", "a\\b", "a\0"]) expect(() => workspacePathParts(path)).toThrow();
  expect(workspacePathParts("./a//b")).toEqual(["a", "b"]);
});
it("lists unusual filenames without shell expansion and refuses symlink traversal", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-files-test-"));
  try {
    mkdirSync(join(dir, "work"));
    writeFileSync(join(dir, "work", "$(whoami)'中文"), "hello");
    symlinkSync("/tmp", join(dir, "outside"));
    const result = execFileSync("sh", ["-s"], { cwd: dir, input: directoryCommand("work"), encoding: "utf8" });
    expect(JSON.parse(result).entries).toEqual([{ name: "$(whoami)'中文", kind: "file", bytes: 5 }]);
    expect(() => execFileSync("sh", ["-s"], { cwd: dir, input: directoryCommand("outside"), stdio: ["pipe", "pipe", "pipe"] })).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it("reads bounded file chunks and detects replacement between chunks", async () => {
  const { fileReadCommand } = await import("./files.ts");
  const dir = mkdtempSync(join(tmpdir(), "eac-read-test-"));
  const run = (offset: number, version?: string) => JSON.parse(execFileSync("sh", ["-s"], { cwd: dir, input: fileReadCommand("file", offset, version), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }));
  try {
    writeFileSync(join(dir, "file"), Buffer.alloc(20000, 42));
    const first = run(0);
    expect(first.nextOffset).toBe(12288); expect(first.done).toBe(false);
    const last = run(first.nextOffset, first.version);
    expect(last.done).toBe(true); expect(last.size).toBe(20000);
    writeFileSync(join(dir, "file"), "replacement");
    expect(() => run(0, first.version)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it("reads negotiated larger chunks while preserving legacy defaults and bounds", async () => {
  const { fileReadCommand } = await import("./files.ts");
  const dir = mkdtempSync(join(tmpdir(), "eac-file-chunks-"));
  try {
    const content = Buffer.alloc(300000, 123); writeFileSync(join(dir, "large.bin"), content);
    const read = (size?: number) => JSON.parse(execFileSync("sh", ["-s"], { cwd: dir, input: fileReadCommand("large.bin", 0, undefined, size), encoding: "utf8", maxBuffer: 1024 * 1024 }));
    expect(read().nextOffset).toBe(12288);
    const larger = read(256 * 1024);
    expect(larger.nextOffset).toBe(256 * 1024);
    expect(Buffer.from(larger.data, "base64")).toEqual(content.subarray(0, 256 * 1024));
    for (const size of [0, -1, 1.5, 256 * 1024 + 1, NaN]) expect(() => fileReadCommand("large.bin", 0, undefined, size)).toThrow("chunk size");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
