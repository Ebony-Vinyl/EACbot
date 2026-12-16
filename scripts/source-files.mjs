import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const roots = ["server", "core", "packages", "shared", "src", "scripts", "evals", "electron", "companion"];

export function countedSource(file) {
  return roots.includes(file.split("/", 1)[0]) && /\.[cm]?[jt]sx?$/.test(file)
    && !file.includes(".test.") && !file.includes("/testing/") && !file.includes("goldens") && !file.startsWith("electron/vendor/");
}

export function sourceFiles() {
  return execFileSync("git", ["ls-files", "-z", "--", ...roots], { cwd: root, encoding: "utf8" }).split("\0").filter(countedSource);
}

export function lineCount(file) {
  const text = readFileSync(join(root, file), "utf8");
  return text.split("\n").length - Number(text.endsWith("\n") || !text);
}

export function serverLines(files, count = lineCount) {
  return files.reduce((total, file) => total + (file.startsWith("server/") ? count(file) : 0), 0);
}
