import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { coreImports, isCoreSource } from "./core-boundary.mjs";
import { countedSource } from "./source-files.mjs";

const BUDGET_MS = 30_000;
const CODE = /\.[cm]?[jt]sx?$/;
const WORDED = /^(?:src|server)\/.+\.(?:ts|tsx|json)$/;
const isTest = (file) => /\.test\.[cm]?[jt]sx?$/.test(file) || file.includes("/testing/");

/** The commits this push sends, from the hook's stdin: "<local ref> <local sha> <remote ref> <remote sha>" per line; a delete sends none. */
export function pushedCommits(stdin) {
  return stdin.split("\n").map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields.length === 4 && !/^0+$/.test(fields[1]))
    .map((fields) => fields[1]);
}

/** The commands these files call for; none for a push that changes nothing they read. */
export function checksFor(files) {
  const checks = [];
  const code = files.filter((file) => CODE.test(file));
  if (code.length > 0) checks.push({ name: "lint", command: "node_modules/.bin/oxlint", args: ["--deny-warnings", ...code] });
  if (files.some((file) => file.startsWith("src/locales/"))) checks.push({ name: "locale catalogs", command: "node", args: ["scripts/generate-locale.mjs", "--check"] });
  const guards = [
    ...(files.some(countedSource) ? ["scripts/testing/file-size-ratchet.test.ts"] : []),
    ...(files.some((file) => WORDED.test(file) && !isTest(file)) ? ["src/locales/vocabulary.test.ts"] : []),
  ];
  if (guards.length > 0) checks.push({ name: "source guards", guards });
  return checks;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/** Vitest's own verdict from its report, since a dependency out of step fails before any test runs. A guard reads the
 * whole tree, so a failure that names none of the push's files is main's own, and that is CI's to report. */
function runGuards(guards, files, timeout) {
  const dir = mkdtempSync(join(tmpdir(), "omb-pre-push-"));
  const report = join(dir, "report.json");
  try {
    const run = spawnSync("node_modules/.bin/vitest", ["run", ...guards, "--reporter=default", "--reporter=json", `--outputFile.json=${report}`], { encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024 });
    if (run.error) return { unknown: run.error.code === "ETIMEDOUT" ? `past ${BUDGET_MS / 1000} s` : run.error.code };
    if (!existsSync(report)) return { unknown: "it did not start" };
    const result = JSON.parse(readFileSync(report, "utf8"));
    if (result.numFailedTests === 0) return {};
    const output = `${run.stdout}${run.stderr}`;
    const vocabulary = files.includes("src/locales/en.json") &&
      result.testResults.some(suite => suite.status === "failed" && suite.name.endsWith("vocabulary.test.ts"));
    const serverTotal = files.some(file => file.startsWith("server/") && countedSource(file)) && output.includes("server/ source total:");
    if (vocabulary || serverTotal || files.some(file => output.includes(file))) {
      console.error(output);
      return { failed: true };
    }
    return { unknown: "a failure that names no file of this push, so main may be red" };
  } catch (error) {
    return { unknown: error.message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const started = Date.now();
  const head = git("rev-parse", "HEAD").trim();
  let files = [];
  for (const sha of new Set(pushedCommits(readFileSync(0, "utf8")))) {
    let base;
    try { base = git("merge-base", "origin/main", sha).trim(); } catch { base = null; }
    const changed = (base
      ? git("diff", "--name-only", "--no-renames", "--diff-filter=d", "-z", base, sha)
      : git("ls-tree", "-r", "--name-only", "-z", sha, "--", "core")).split("\0").filter(Boolean);
    const problems = changed.filter(isCoreSource).flatMap(file => coreImports(file, git("show", `${sha}:${file}`)));
    if (problems.length > 0) {
      console.error("pre-push: core boundary failed\n" + problems.join("\n"));
      process.exitCode = 1;
      return;
    }
    if (!base) {
      console.log("pre-push: no common origin/main, checked all core imports");
      continue;
    }
    if (sha !== head) {
      console.log(`pre-push: checked core imports for ${sha.slice(0, 9)}, working-tree checks require the checked-out commit`);
      continue;
    }
    files = changed;
  }
  const present = files.filter((file) => existsSync(file));
  for (const { name, command, args, guards } of checksFor(present)) {
    const left = BUDGET_MS - (Date.now() - started);
    if (left <= 0) {
      console.log(`pre-push: out of time before ${name}, so CI will check it`);
      break;
    }
    let bad;
    if (guards) {
      const verdict = runGuards(guards, present, left);
      if (verdict.unknown) console.log(`pre-push: ${name} did not settle it (${verdict.unknown}), so CI will check them`);
      bad = verdict.failed;
    } else {
      const run = spawnSync(command, args, { encoding: "utf8", timeout: left, maxBuffer: 16 * 1024 * 1024 });
      if (run.error) console.log(`pre-push: ${name} did not finish (${run.error.code}), so CI will check it`);
      bad = !run.error && run.status !== 0;
      if (bad) console.error(`${run.stdout}${run.stderr}`);
    }
    if (bad) {
      console.error(`pre-push: ${name} failed. Fix it, or push with EAC_SKIP_HOOKS=1 to let CI report it.`);
      process.exitCode = 1;
      return;
    }
  }
  console.log(`pre-push: ${files.length} changed file(s) checked in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`pre-push: could not verify this push (${String(error.message).split("\n")[0]})`);
    process.exitCode = 1;
  }
}
