// app-builder-lib 26.15.3 exposes doMergeConfigs and getFileMatchers through internal out/ paths.
import { execFileSync } from "node:child_process";
import { createRequire, isBuiltin } from "node:module";
import { copyFileSync, cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, expect, it } from "vitest";
import { parse } from "yaml";

const root = fileURLToPath(new URL("../", import.meta.url));
const builder = createRequire(createRequire(import.meta.url).resolve("electron-builder"));
const { doMergeConfigs } = builder("app-builder-lib/out/util/config/config.js");
const { getFileMatchers } = builder("app-builder-lib/out/fileMatcher.js");
const asar = createRequire(builder.resolve("app-builder-lib"))("@electron/asar");
const scratch = mkdtempSync(path.join(tmpdir(), "eac-desktop-files-"));
const source = path.join(scratch, "source");
const assembled = path.join(scratch, "app");
const archive = path.join(scratch, "app.asar");
const config = doMergeConfigs([parse(readFileSync(path.join(root, "electron-builder.yml"), "utf8"))]);

beforeAll(async () => {
  for (const file of ["electron", "src/locales", "shared/daozai.schema.json", "package.json"]) {
    cpSync(path.join(root, file), path.join(source, file), { recursive: true });
  }
  if (config.beforePack) {
    const { default: beforePack } = await import(pathToFileURL(path.join(root, config.beforePack)).href);
    await beforePack({ packager: { projectDir: source }, arch: builder("app-builder-lib").Arch.x64 });
  }
  const matchers = getFileMatchers(config, "files", assembled, {
    defaultSrc: source, globalOutDir: path.join(source, "release"), customBuildOptions: {},
    macroExpander: pattern => pattern.replaceAll("${arch}", "x64"),
  });
  const destinations = new Set();
  for (const matcher of matchers) {
    const include = matcher.createFilter();
    for (const name of globSync("**/*", { cwd: matcher.from })) {
      const from = path.join(matcher.from, name);
      const stat = statSync(from);
      if (!stat.isFile() || !include(from, stat)) continue;
      const to = path.join(matcher.to, name);
      if (destinations.has(to)) throw new Error(`Duplicate packaged file: ${name}`);
      destinations.add(to);
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(from, to);
    }
  }
  await asar.createPackage(assembled, archive);
}, 30_000);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function references(file, contents) {
  const tree = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const found = new Set();
  function visit(node) {
    if (ts.isIfStatement(node) && node.expression.getText(tree) === "!app.isPackaged") {
      if (node.elseStatement) visit(node.elseStatement);
      return;
    }
    let value;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) value = node.moduleSpecifier;
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))) value = node.arguments[0];
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" &&
      node.arguments?.[1]?.getText(tree) === "import.meta.url") value = node.arguments[0];
    if (value && ts.isStringLiteralLike(value)) found.add(value.text);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}

function resolves(files, file, name) {
  if (isBuiltin(name) || name === "electron") return true;
  if (name.startsWith(".")) return files.has(path.posix.join(path.posix.dirname(file), name));
  try {
    const resolved = createRequire(path.join(assembled, file)).resolve(name);
    return files.has(path.relative(assembled, resolved).replaceAll("\\", "/"));
  } catch {
    return false;
  }
}

it("resolves renderer preloads, relative imports and bare desktop dependencies inside app.asar", () => {
  const files = new Set(asar.listPackage(archive).map(file => file.replaceAll("\\", "/").replace(/^\//, "")));
  const main = JSON.parse(asar.extractFile(archive, "package.json")).main;
  expect(files.has(main)).toBe(true);
  expect([...files].filter(file => file.startsWith("electron/") && file.includes(".test."))).toEqual([]);
  const missing = [];
  for (const file of files) {
    if (!file.startsWith("electron/") || !/\.[cm]?js$/.test(file) || /(?:[.-]test\.|\/fixtures\/)/.test(file)) continue;
    const imports = references(file, asar.extractFile(archive, file).toString("utf8"));
    for (const name of imports) {
      if (!resolves(files, file, name)) missing.push(`${file} → ${name}`);
    }
  }
  expect(missing).toEqual([]);
});

it("includes the protocol schema but excludes the test inputs", () => {
  expect(asar.extractFile(archive, "shared/daozai.schema.json").equals(readFileSync(path.join(root, "shared/daozai.schema.json")))).toBe(true);
  expect(asar.listPackage(archive).some(name => name.includes("daozai-fixtures"))).toBe(false);
});

it("runs the packaged message and snapshot validators without a project dependency tree", () => {
  const sample = readFileSync(path.join(root, "shared/daozai-fixtures/valid-snapshot.json"));
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { validateDaozaiMessage, validateDaozaiSnapshot } from "./electron/daozai-wire.mjs";
    const message = JSON.parse(readFileSync(0, "utf8"));
    assert.equal(validateDaozaiMessage(message).ok, true);
    assert.equal(validateDaozaiSnapshot(message.snapshot).ok, true);
    assert.equal(validateDaozaiMessage({ ...message, sequence: -1 }).ok, false);
    message.snapshot.connection.observedAt = "2026-02-30T00:00:00Z";
    assert.equal(validateDaozaiMessage(message).ok, false);
    assert.equal(validateDaozaiSnapshot(message.snapshot).ok, false);
  `], { cwd: assembled, env: { ...process.env, NODE_PATH: "", NODE_OPTIONS: "" }, input: sample, stdio: "pipe" });
});
