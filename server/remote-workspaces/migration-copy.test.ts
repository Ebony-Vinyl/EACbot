import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, readlinkSync, rmSync, chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { WORKSPACE_COPY_PROGRAM } from "./migration-copy.ts";

it("copies and verifies nested files, permissions and links without following them", () => {
  const root = mkdtempSync(join(tmpdir(), "eac-migration-"));
  try {
    const source = join(root, "source"), target = join(root, "target");
    mkdirSync(source); mkdirSync(target); mkdirSync(join(source, "nested"));
    writeFileSync(join(source, "nested", "中文.txt"), "persistent 中文");
    chmodSync(join(source, "nested", "中文.txt"), 0o600);
    symlinkSync("/outside-not-readable", join(source, "link"));
    const report = JSON.parse(execFileSync("python3", ["-I", "-c", WORKSPACE_COPY_PROGRAM, source, target], { encoding: "utf8" }));
    expect(report).toEqual({ verified: true, entries: 4 });
    expect(readFileSync(join(target, "nested", "中文.txt"), "utf8")).toBe("persistent 中文");
    expect(statSync(join(target, "nested", "中文.txt")).mode & 0o777).toBe(0o600);
    expect(readlinkSync(join(target, "link"))).toBe("/outside-not-readable");
    expect(readFileSync(join(source, "nested", "中文.txt"), "utf8")).toBe("persistent 中文");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("refuses occupied targets before overwriting files", () => {
  const root = mkdtempSync(join(tmpdir(), "eac-migration-occupied-"));
  try {
    const source = join(root, "source"), target = join(root, "target");
    mkdirSync(source); mkdirSync(target);
    writeFileSync(join(source, "file"), "new"); writeFileSync(join(target, "file"), "original");
    expect(() => execFileSync("python3", ["-I", "-c", WORKSPACE_COPY_PROGRAM, source, target], { stdio: "pipe" })).toThrow();
    expect(readFileSync(join(target, "file"), "utf8")).toBe("original");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("stops only the copy helper with the expected immutable image and volume", async () => {
  const { stopMigrationCopy } = await import("./migration-copy.ts");
  const { vi } = await import("vitest");
  const volume = `eacbot-data-${"a".repeat(64)}`, image = `sha256:${"b".repeat(64)}`, id = "c".repeat(64);
  const detail = { Id: id, Image: image, Config: { Labels: { "com.eacbot.migration-volume": volume } }, Mounts: [{ Type: "volume", Name: volume, Destination: "/eac-migration" }] };
  const run = vi.fn().mockResolvedValue({ stdout: JSON.stringify([detail]), stderr: "" });
  await stopMigrationCopy(run, image, volume);
  expect(run.mock.calls[1][0]).toEqual(["rm", "-f", id]);
  const foreign = vi.fn().mockResolvedValue({ stdout: JSON.stringify([{ ...detail, Image: `sha256:${"d".repeat(64)}` }]), stderr: "" });
  await expect(stopMigrationCopy(foreign, image, volume)).rejects.toThrow("ownership changed");
  expect(foreign).toHaveBeenCalledOnce();
});
