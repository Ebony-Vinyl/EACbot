import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import coreConfig from "../core/vitest.config.ts";
import { REQUIRED_CI_JOBS } from "./release-ci.mjs";

const workflowFile = (name: string) => parse(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8"));
const workflow = workflowFile("ci.yml");
const required = ["static", "build", "tests"];
type Step = { run?: string; uses?: string; if?: string; with?: Record<string, unknown> };

function runGate(needs: Record<string, { result: string }>) {
  const command = workflow.jobs.gate.steps[0].run as string;
  const script = command.match(/node --input-type=module -e '([\s\S]+)'/);
  expect(script).not.toBeNull();
  const check = spawnSync(process.execPath, ["--input-type=module", "-e", script![1]], {
    env: { ...process.env, NEEDS: JSON.stringify(needs) }, encoding: "utf8", timeout: 5_000,
  });
  expect(check.error).toBeUndefined();
  return check;
}

const greenNeeds = () => Object.fromEntries(required.map((name) => [name, { result: "success" }]));

describe("essential CI", () => {
  it("runs three fixed checks and one summary, without a matrix or scheduled fan-out", () => {
    expect(Object.keys(workflow.jobs).sort()).toEqual([...required, "gate"].sort());
    expect(Object.keys(workflow.on).sort()).toEqual(["push", "pull_request", "merge_group", "workflow_dispatch"].sort());
    for (const name of required) {
      expect(workflow.jobs[name]["runs-on"]).toBe("ubuntu-latest");
      expect(workflow.jobs[name].strategy).toBeUndefined();
      expect(workflow.jobs[name].if).toBeUndefined();
      expect(workflow.jobs[name].outputs).toBeUndefined();
    }
    expect(required.map((name) => workflow.jobs[name].name)).toEqual(REQUIRED_CI_JOBS);
    expect(workflow.jobs.build.needs).toBe("static");
    expect(workflow.jobs.tests.needs).toBe("static");
  });

  it("cancels old PR runs without joining main or a release branch's group", () => {
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.concurrency["cancel-in-progress"]).toBe("${{ github.event_name == 'pull_request' }}");
    expect(workflow.concurrency.group).toBe(
      "ci-${{ github.event_name == 'merge_group' && github.event.merge_group.head_ref || github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || github.event_name == 'push' && github.ref || format('{0}-{1}', github.event_name, github.ref) }}",
    );
    const stop = workflowFile("ci-stop-closed.yml");
    expect(stop.on).toEqual({ pull_request: { types: ["closed"] } });
    expect(stop.concurrency).toEqual({ group: "ci-pr-${{ github.event.pull_request.number }}", "cancel-in-progress": true });
    expect(stop.permissions).toEqual({});
  });

  it("keeps validation read-only and does not persist checkout credentials", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    for (const name of required) {
      expect(workflow.jobs[name].permissions).toBeUndefined();
      const checkout = workflow.jobs[name].steps.find((step: Step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkout.with["persist-credentials"]).toBe(false);
      const commands = workflow.jobs[name].steps.map((step: Step) => step.run);
      expect(commands).toContain("pnpm install --frozen-lockfile");
    }
  });

  it("checks lint and locales, builds the app, and includes every core test", () => {
    const runs = (name: string) => workflow.jobs[name].steps.map((step: Step) => step.run);
    expect(runs("static")).toEqual(expect.arrayContaining(["pnpm lint", "pnpm i18n:check"]));
    expect(runs("build")).toEqual(expect.arrayContaining(["pnpm typecheck", "pnpm check:electron", "pnpm exec vite build"]));
    expect(runs("tests")).toEqual(expect.arrayContaining([
      "pnpm exec vitest run --config core/vitest.config.ts --reporter=default --reporter=github-actions",
      "pnpm exec vitest run --reporter=default --reporter=github-actions",
      "pnpm broker:test", "pnpm test:electron",
    ]));
    const root = fileURLToPath(new URL("..", import.meta.url));
    const files = globSync(coreConfig.test!.include!, { cwd: root }).sort();
    expect(files).toEqual(globSync("core/**/*.test.ts", { cwd: root }).sort());
    expect(files.length).toBeGreaterThan(0);
    expect(coreConfig.test!.setupFiles).toContain("server/testing/setup.ts");
  });

  it("reports failures and skips as a failed summary", () => {
    expect(workflow.jobs.gate.name).toBe("CI");
    expect(workflow.jobs.gate.needs).toEqual(required);
    expect(workflow.jobs.gate.if).toBe("${{ !cancelled() }}");
    expect(runGate(greenNeeds()).status).toBe(0);
    for (const name of required) {
      for (const result of ["failure", "cancelled", "skipped"]) {
        const check = runGate({ ...greenNeeds(), [name]: { result } });
        expect(check.status).toBe(1);
        expect(check.stderr).toContain(`${name}: ${result}`);
      }
      const needs = greenNeeds();
      delete needs[name];
      expect(runGate(needs).status).toBe(1);
    }
  });
});

describe("optional checks and release", () => {
  it("keeps automatic PR validation in CI and removes scheduled checks", () => {
    const workflows = readdirSync(new URL("../.github/workflows", import.meta.url)).sort();
    expect(workflows.filter((file) => "pull_request" in workflowFile(file).on)).toEqual(["ci-stop-closed.yml", "ci.yml"]);
    expect(workflows.filter((file) => workflowFile(file).on.push?.branches?.includes("main"))).toEqual(["ci.yml", "release.yml"]);
    expect(workflows.filter((file) => "schedule" in workflowFile(file).on)).toEqual([]);
  });

  it.each(["browser-vendor-windows.yml", "connector-e2e.yml", "docs.yml", "windows-defender-check.yml", "shared-terminal-smoke.yml", "deploy-composio-broker.yml"])("keeps %s manual", (file) => {
    expect(workflowFile(file).on).toEqual({ workflow_dispatch: null });
  });

  it.each(["docker.yml", "npm-package.yml", "connector-release.yml"])("keeps %s for tags and manual releases", (file) => {
    expect(workflowFile(file).on).toEqual({ workflow_dispatch: null, push: { tags: ["v*"] } });
  });

  it("requires broker tests and a main-branch manual run before deployment", () => {
    const deploy = workflowFile("deploy-composio-broker.yml").jobs.deploy;
    expect(deploy.if).toBe("github.ref == 'refs/heads/main'");
    const steps: Step[] = deploy.steps;
    expect(steps[0].run).toContain("::warning");
    for (const step of steps.slice(1)) expect(step.if).toBe("steps.token.outputs.present == 'true'");
    const commands = steps.map((step) => step.run);
    const publish = steps.findIndex((step) => step.uses?.startsWith("cloudflare/wrangler-action@"));
    for (const command of ["pnpm broker:check", "pnpm broker:test"]) {
      expect(commands.indexOf(command)).toBeGreaterThan(-1);
      expect(commands.indexOf(command)).toBeLessThan(publish);
    }
  });

  it("sets the runner-specific retry log from a step", () => {
    expect(workflow.jobs.tests.env).not.toHaveProperty("EAC_VITEST_RETRY_LOG");
    expect(workflow.jobs.tests.steps.map((step: Step) => step.run)).toContain(
      'echo "EAC_VITEST_RETRY_LOG=$RUNNER_TEMP/vitest-retries.jsonl" >> "$GITHUB_ENV"',
    );
  });

  it("verifies desktop feeds against this repository and can stop before creating a release", () => {
    const app = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const builder = parse(readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8"));
    const release = workflowFile("release.yml");
    const publish = { provider: "github", owner: "Ebony-Vinyl", repo: "EACbot" };
    expect(app.homepage).toBe("https://github.com/Ebony-Vinyl/EACbot");
    expect(app.repository.url).toBe(app.homepage + ".git");
    expect(builder.publish).toEqual([publish]);
    expect(release.on.workflow_dispatch.inputs.verify_only.type).toBe("boolean");
    expect(release.jobs.mac.steps.some((step: Step) => step.run?.includes("verify-updater-target.mjs"))).toBe(true);
    expect(release.jobs.windows.steps.some((step: Step) => step.run?.includes("verify-updater-target.mjs"))).toBe(true);
    expect(release.jobs.linux.steps.some((step: Step) => step.run?.includes("verify-updater-target.mjs"))).toBe(true);
    expect(release.jobs.assemble.steps.filter((step: Step) => step.run?.includes("gh release ") || step.run?.includes('["release", "view"'))
      .every((step: Step) => step.if?.includes("!inputs.verify_only"))).toBe(true);

    const fixture = mkdtempSync(join(tmpdir(), "eac-updater-"));
    try {
      const file = join(fixture, "app-update.yml");
      const script = fileURLToPath(new URL("./verify-updater-target.mjs", import.meta.url));
      const check = (feed: object, ...args: string[]) => {
        writeFileSync(file, JSON.stringify(feed));
        return spawnSync(process.execPath, [script, file, ...args], { encoding: "utf8", timeout: 5_000 }).status;
      };
      expect(check(publish)).toBe(0);
      expect(check({ ...publish, owner: "some-other-account" })).toBe(1);
      expect(check({ ...publish, private: true })).toBe(1);
      expect(check({ ...publish, publisherName: ["Unknown publisher"] }, "--unsigned-windows")).toBe(1);
      expect(check(publish, "--windows-publisher", "EACbot fixture")).toBe(1);
      expect(check({ ...publish, publisherName: ["EACbot fixture"] }, "--windows-publisher", "EACbot fixture")).toBe(0);
      expect(check({ ...publish, publisherName: ["Other publisher"] }, "--windows-publisher", "EACbot fixture")).toBe(1);
      expect(check({ ...publish, publisherName: ["EACbot fixture"], verifyUpdateCodeSignature: false },
        "--windows-publisher", "EACbot fixture")).toBe(1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("promotes the preview without skipping 0.2.0 or accepting the same stable version", () => {
    const script = fileURLToPath(new URL("./next-release-version.mjs", import.meta.url));
    const next = (from: string, to: string) => spawnSync(process.execPath, [script, from, "custom", to], { encoding: "utf8", timeout: 5_000 });
    expect(next("0.2.0-preview.1", "0.2.0").stdout.trim()).toBe("0.2.0");
    expect(next("0.2.0", "0.2.0").status).toBe(1);
    expect(next("0.2.0", "0.2.1-preview.1").status).toBe(1);
  });

  it("waits for passing critical checks before assembling a release", () => {
    const release = workflowFile("release.yml");
    expect(release.jobs.assemble.needs).toContain("ci");
    expect(release.jobs.ci.needs).toBe("prepare");
    expect(release.jobs.ci.permissions).toEqual({ actions: "write", contents: "write" });
    const wait = release.jobs.ci.steps.find((step: Step) => step.run === "node scripts/release-ci.mjs");
    expect(wait.if).toBe("${{ !inputs.ship_without_ci }}");
    expect(wait.env).toMatchObject({ SHA: "${{ needs.prepare.outputs.sha }}", VERSION: "${{ needs.prepare.outputs.version }}" });
    const checkout = release.jobs.ci.steps.find((step: Step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout.with["sparse-checkout"].trim()).toBe("scripts/release-ci.mjs");
    const script = readFileSync(new URL("./release-ci.mjs", import.meta.url), "utf8");
    expect(script).not.toMatch(/from ["']\.\.?\//);
  });

  it("builds the Defender-check installer with the release's Windows toolchain", () => {
    const release = workflowFile("release.yml");
    const check = workflowFile("windows-defender-check.yml");
    const installerSteps = (steps: Step[]) => steps.slice(1, steps.findIndex((step) => step.run?.startsWith("pnpm package:win")))
      .map(({ uses, with: inputs, run }) => ({ uses, with: inputs, run }));
    expect(installerSteps(check.jobs.check.steps)).toEqual(installerSteps(release.jobs.windows.steps));
    expect(check.jobs.check["runs-on"]).toBe(release.jobs.windows["runs-on"]);
    expect(check.jobs.check.steps.some((step: Step) => step.run === "pnpm package:win")).toBe(true);
  });

  it("requires Windows release signing and validates the publisher before uploading", () => {
    const steps = workflowFile("release.yml").jobs.windows.steps as (Step & { env?: Record<string, string> })[];
    const build = steps.findIndex((step) => step.run === "pnpm package:win -c.forceCodeSigning=true");
    const signature = steps.findIndex((step) => step.run?.includes("Get-AuthenticodeSignature"));
    const upload = steps.findIndex((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(build).toBeGreaterThanOrEqual(0);
    expect(steps[build].env).toEqual({
      WIN_CSC_LINK: "${{ secrets.WIN_CSC_LINK }}",
      WIN_CSC_KEY_PASSWORD: "${{ secrets.WIN_CSC_KEY_PASSWORD }}",
    });
    expect(signature).toBeGreaterThan(build);
    expect(upload).toBeGreaterThan(signature);
    expect(steps[signature].if).toBeUndefined();
    expect(steps[signature].run).toContain("--windows-publisher");
  });

  it("runs the copied Ubuntu install command before introducing the upgrade fixture", () => {
    const release = workflowFile("release.yml");
    const packageLinux = workflowFile("package-linux.yml");
    for (const job of [release.jobs.linux, packageLinux.jobs.package]) {
      const commands = (job.steps as Step[]).map((step) => step.run ?? "");
      const cleanInstall = commands.findIndex((run) => run.includes("pnpm smoke:deb-command") && run.includes("--runner-vm"));
      const upgrade = commands.findIndex((run) => run.includes("smoke-deb-upgrade.mjs"));
      expect(cleanInstall).toBeGreaterThanOrEqual(0);
      expect(upgrade).toBeGreaterThan(cleanInstall);
    }
  });

  it("pins all external workflow actions to full commit SHAs", () => {
    for (const file of readdirSync(new URL("../.github/workflows", import.meta.url))) {
      const jobs = Object.values(workflowFile(file).jobs) as { steps?: Step[] }[];
      for (const step of jobs.flatMap((entry) => entry.steps ?? [])) {
        if (step.uses && !step.uses.startsWith("./")) expect(step.uses, file).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      }
    }
  });

  it("checks delegated approval modes on the receipt's work thread, not the selected sibling", () => {
    const smoke = readFileSync(new URL("./smoke-approval-modes.cjs", import.meta.url), "utf8");
    const delegated = smoke.slice(smoke.indexOf("const peerTarget ="), smoke.indexOf("const customCalls ="));
    expect(delegated).toContain("const peerWorkThreadId = peerResponse.body.receipts[0].threadId;");
    expect(delegated).toContain("assert.notEqual(peerWorkThreadId, peerThread.threadId);");
    expect(delegated).toContain("task.threadId === peerWorkThreadId)?.busy === false");
    expect(delegated).toContain("/tasks/${peerWorkThreadId}`");
    expect(delegated).toContain("assert.equal(askPeerResponse.body.receipts[0].threadId, peerWorkThreadId);");
    expect(delegated).toContain("/api/threads/${peerWorkThreadId}/messages");
    expect(delegated).toContain("/api/threads/${peerWorkThreadId}/respond");
    expect(delegated).toContain("const customThreadId = customResponse.body.receipts[0].threadId;");
    expect(delegated).toContain("/api/threads/${customThreadId}/messages");
    expect(delegated).toContain("/api/threads/${customThreadId}/respond");
    expect(delegated).not.toContain("pendingCard((await api(\"/api/bots\"))");
    expect(delegated).not.toContain("/tasks/${peerThread.threadId}`");
  });
});
