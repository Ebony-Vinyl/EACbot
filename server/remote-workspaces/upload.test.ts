import { execFileSync } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { uploadCommand } from "./upload.ts";
it("publishes only after the final chunk and never overwrites a file", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-upload-test-"));
  const input = { path: "中文.txt", uploadId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", offset: 0, data: Buffer.from("hello").toString("base64"), done: false };
  const run = (value: typeof input) => execFileSync("sh", ["-s"], { cwd: dir, input: uploadCommand(value), stdio: ["pipe", "pipe", "pipe"] });
  try {
    run(input); expect(existsSync(join(dir, input.path))).toBe(false);
    run({ ...input, offset: 5, data: Buffer.from(" world").toString("base64"), done: true });
    expect(readFileSync(join(dir, input.path), "utf8")).toBe("hello world");
    expect(() => run({ ...input, uploadId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", done: true })).toThrow();
    expect(readFileSync(join(dir, input.path), "utf8")).toBe("hello world");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it("cancels only its temporary upload and keeps the destination", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-upload-cancel-"));
  const input = { path: "file", uploadId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", offset: 0, data: "YQ==", done: false };
  const run = (command: string) => execFileSync("sh", ["-s"], { cwd: dir, input: command, stdio: ["pipe", "pipe", "pipe"] });
  try {
    run(uploadCommand(input));
    expect(existsSync(join(dir, `.eac-upload-${input.uploadId}`))).toBe(true);
    run(uploadCommand({ ...input, data: "", abort: true }));
    expect(existsSync(join(dir, `.eac-upload-${input.uploadId}`))).toBe(false);
    run(uploadCommand({ ...input, data: "", abort: true }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it("replaces only the file version that was read", async () => {
  const { fileReadCommand } = await import("./files.ts");
  const dir = mkdtempSync(join(tmpdir(), "eac-upload-edit-"));
  const input = { path: "file", uploadId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", offset: 0, data: "YQ==", done: true };
  const run = (command: string) => execFileSync("sh", ["-s"], { cwd: dir, input: command, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  try {
    run(uploadCommand(input));
    const before = JSON.parse(run(fileReadCommand("file", 0)));
    run(uploadCommand({ ...input, uploadId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", data: "Yg==", expectedVersion: before.version }));
    expect(readFileSync(join(dir, "file"), "utf8")).toBe("b");
    expect(() => run(uploadCommand({ ...input, uploadId: "cccccccc-cccc-cccc-cccc-cccccccccccc", expectedVersion: before.version }))).toThrow();
    expect(readFileSync(join(dir, "file"), "utf8")).toBe("b");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("writes a full 256 KiB chunk and rejects oversized or malformed payloads", () => {
  const dir = mkdtempSync(join(tmpdir(), "eac-upload-large-"));
  const bytes = Buffer.alloc(256 * 1024, 173);
  const input = { path: "large.bin", uploadId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", offset: 0, data: bytes.toString("base64"), done: true };
  try {
    const command = uploadCommand(input);
    expect(Buffer.byteLength(command)).toBeLessThan(512 * 1024);
    execFileSync("sh", ["-s"], { cwd: dir, input: command, stdio: ["pipe", "pipe", "pipe"] });
    expect(readFileSync(join(dir, input.path))).toEqual(bytes);
    for (const data of [Buffer.alloc(256 * 1024 + 1).toString("base64"), "A===", "a", "!!!!", "AB=="]) {
      expect(() => uploadCommand({ ...input, data })).toThrow("invalid upload chunk");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
