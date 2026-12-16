import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { coreImports, isCoreSource } from "../core-boundary.mjs";

const path = "core/herdr/images.ts";

describe("core has no dependencies on server", () => {
  it.each([
    'import type { A } from "../../server/a.ts"',
    'import "../../server/a.ts"',
    'export { b } from "../../shared/../server/b.js"',
    'export * as b from "../../server/b.ts"',
    'type Alias = import("../../server/c.ts").C',
    'const module = import(`../../server/${name}.ts`)',
    'const value = require("../../server/d.cjs")',
    'const p = require.resolve("../../server/f.mjs")',
    'import legacy = require("../../server/e.ts")',
    'const config = { setupFiles: ["server/testing/setup.ts"] }',
    '/// <reference path="../../server/f.d.ts" />',
  ])("rejects %s", (line) => {
    expect(coreImports(path, "\n" + line)).toEqual([expect.stringContaining(path + ":2")]);
  });

  it("ignores comments, ordinary strings and namesakes outside the legacy service", () => {
    expect(coreImports(path, [
      '// import "../../server/ignored.ts"',
      'const doc = "https://example.invalid/server/"',
      'const prose = "server/testing/setup.ts"',
      'import "../server/inside-core.ts"',
      'import "../../packages/server/api.ts"',
      'import "./server.ts"',
      'import "../../server-tools/ok.ts"',
    ].join("\n"))).toEqual([]);
    expect(isCoreSource("core/testing/fake.test.mts")).toBe(true);
    expect(isCoreSource("packages/core/example.ts")).toBe(false);
  });

  it("checks every tracked core source, including tests and both Vitest configs", () => {
    const files = execFileSync("git", ["ls-files", "-z", "--", "core"], { encoding: "utf8" }).split("\0").filter(isCoreSource);
    expect(files).toContain(path);
    const problems = files.flatMap((file) => coreImports(file, readFileSync(resolve(file), "utf8")));
    expect(problems).toEqual([]);
  });
});
