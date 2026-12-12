import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import { it as test } from "vitest";
import {
  createBuildCommands, createBuildEnvironment, createBuildPaths,
  minimumFreeBytes, parseOptions, profiles, resolveCargo, runCommand, selectBuildTarget,
} from "./build-daozai.mjs";

test("only the base profile is accepted and its features are empty", () => {
  assert.deepEqual(Object.keys(profiles), ["base"]);
  assert.deepEqual(profiles.base.features, []);
  assert.deepEqual(parseOptions([]), { profile: "base", mode: "check" });
  assert.deepEqual(parseOptions(["--profile", "base"]), { profile: "base", mode: "check" });
  assert.deepEqual(parseOptions(["--profile=base", "--check"]), { profile: "base", mode: "check" });
  assert.deepEqual(parseOptions(["--binary", "--profile", "base"]), { profile: "base", mode: "binary" });
  for (const profile of ["sdk-js", "sdk-material", "sdk-wasm", "record", "__proto__", "constructor", ""]) {
    assert.throws(() => parseOptions(["--profile", profile]), /Unsupported profile/);
  }
});

test("arbitrary cargo options and duplicate profiles are rejected", () => {
  for (const argumentsList of [
    ["--features", "sdk-js"], ["--", "--features=sdk-js"], ["--offline"],
    ["--profile", "base", "--target", "elsewhere"],
    ["--profile=base", "--profile=base"], ["base; powershell.exe"],
    ["--release"], ["--check", "--binary"], ["--binary", "--binary"],
  ]) {
    assert.throws(() => parseOptions(argumentsList), /Unsupported argument/);
  }
  assert.throws(() => parseOptions(["--profile"]), /Unsupported profile/);
});

test("the allowlist drops secrets, wrappers and upstream feature controls", () => {
  const paths = createBuildPaths(".");
  const source = {
    Path: "trusted-tool-path",
    SystemRoot: path.resolve("Windows"),
    CARGO_HOME: path.resolve("toolchain", ".cargo"),
    RUSTUP_HOME: path.resolve("toolchain", ".rustup"),
    USERPROFILE: path.resolve("private-user"),
    OPENAI_API_KEY: "fake-secret",
    AWS_SESSION_TOKEN: "fake-token",
    GITHUB_TOKEN: "fake-token",
    RUSTC_WRAPPER: "untrusted-wrapper",
    RUSTC_WORKSPACE_WRAPPER: "untrusted-wrapper",
    RUSTFLAGS: "untrusted-flags",
    CARGO_ENCODED_RUSTFLAGS: "untrusted-flags",
    CARGO_FEATURE_SDK_JS: "1",
    CARGO_PROFILE_DEV_DEBUG: "2",
    CARGO_PROFILE_DEV_INCREMENTAL: "true",
    DAOZAI_BUNDLED_HALO: "untrusted-file",
    HTTPS_PROXY: "http://untrusted-proxy",
    UNLISTED_VARIABLE: "untrusted",
  };
  const environment = createBuildEnvironment(source, paths);
  assert.equal(environment.PATH, source.Path);
  assert.equal(environment.CARGO_HOME, source.CARGO_HOME);
  assert.equal(environment.RUSTUP_HOME, source.RUSTUP_HOME);
  for (const key of Object.keys(source).filter((key) => !["Path", "SystemRoot", "CARGO_HOME", "RUSTUP_HOME", "USERPROFILE"].includes(key))) {
    assert.equal(environment[key], undefined, key);
  }
  assert.equal(environment.HOME, paths.home);
  assert.equal(environment.USERPROFILE, paths.home);
  assert.equal(environment.APPDATA, paths.appData);
  assert.equal(environment.LOCALAPPDATA, paths.localAppData);
  assert.equal(environment.TEMP, paths.temporary);
  assert.equal(environment.TMP, paths.temporary);
  assert.equal(environment.DAOZAI_DATA_DIR, paths.data);
  assert.equal(environment.CARGO_TARGET_DIR, paths.target);
  assert.equal(source.USERPROFILE, path.resolve("private-user"));
});

test("offline build proxies are fixed and the fetch environment has none", () => {
  const paths = createBuildPaths(".");
  const source = { HTTP_PROXY: "untrusted", HTTPS_PROXY: "untrusted", ALL_PROXY: "untrusted", NO_PROXY: "*" };
  const online = createBuildEnvironment(source, paths);
  const offline = createBuildEnvironment(source, paths, { offline: true });
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    assert.equal(online[key], undefined);
    assert.equal(offline[key], "http://127.0.0.1:9");
  }
  assert.equal(online.NO_PROXY, undefined);
  assert.equal(offline.NO_PROXY, "127.0.0.1,localhost");
  const binary = createBuildEnvironment(source, paths, { offline: true, mode: "binary" });
  assert.equal(binary.CARGO_PROFILE_DEV_DEBUG, "0");
  assert.equal(binary.CARGO_PROFILE_DEV_INCREMENTAL, "false");
});

test("all build paths are absolute and remain in the dedicated scratch directory", () => {
  const paths = createBuildPaths(path.join("relative-workspace", "..", "workspace with spaces"));
  for (const value of Object.values(paths)) assert.equal(path.isAbsolute(value), true, value);
  assert.equal(paths.cwd, path.join(paths.workspace, "native", "daozai"));
  assert.equal(paths.target, path.join(paths.workspace, ".omb-scratch", "daozai-build", "target"));
  assert.equal(path.relative(paths.scratch, paths.home), "home");
  assert.throws(() => createBuildEnvironment({ CARGO_HOME: "relative-cargo" }, paths), /absolute path/);
  assert.throws(() => createBuildEnvironment({ RUSTUP_HOME: "relative-rustup" }, paths), /absolute path/);
  assert.throws(() => createBuildCommands("cargo.exe"), /absolute path/);
  assert.equal(selectBuildTarget(paths, { availableBytes: minimumFreeBytes }), paths.target);
  assert.equal(selectBuildTarget(paths, { availableBytes: minimumFreeBytes - 1 }), paths.target);
  assert.equal(selectBuildTarget(paths, { mode: "binary", availableBytes: minimumFreeBytes * 2 }), paths.target);
  assert.equal(path.relative(paths.workspace, paths.target).startsWith(".."), false);
  assert.throws(() => selectBuildTarget(paths, { availableBytes: Number.NaN }), /disk space must be known/);
});

test("Windows cargo discovery invokes only an absolute locator with an argument array", { skip: process.platform !== "win32" }, () => {
  const paths = createBuildPaths(".");
  const environment = createBuildEnvironment({ SystemRoot: path.resolve("Windows") }, paths);
  let call;
  assert.throws(() => resolveCargo(environment, paths, (...argumentsList) => {
    call = argumentsList;
    return { status: 1, stdout: "" };
  }), /Cargo was not found/);
  assert.equal(path.isAbsolute(call[0]), true);
  assert.equal(path.basename(call[0]), "where.exe");
  assert.deepEqual(call[1], ["cargo.exe"]);
  assert.equal(call[2].shell, false);
  assert.equal(call[2].windowsHide, true);
  assert.equal(call[2].env, environment);
});

test("fake spawn receives fixed cargo argument arrays without shell concatenation", async () => {
  const paths = createBuildPaths("workspace with spaces");
  const cargo = path.resolve("toolchain with spaces", "cargo.exe");
  const commands = [...createBuildCommands(cargo), ...createBuildCommands(cargo, "binary")];
  assert.deepEqual(commands.map((command) => command.arguments), [
    ["fetch", "--locked"],
    ["check", "--offline", "--locked", "--no-default-features", "--lib"],
    ["fetch", "--locked"],
    ["build", "--locked", "--offline", "--no-default-features", "--bin", "daozai"],
  ]);
  const calls = [];
  for (const command of commands) {
    const environment = createBuildEnvironment({}, paths, { offline: command.stage !== "fetch" });
    const result = await runCommand(command.executable, command.arguments, {
      cwd: paths.cwd,
      environment,
      spawnImpl: (...argumentsList) => {
        calls.push(argumentsList);
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => assert.fail("Successful fake child must not be killed");
        queueMicrotask(() => {
          child.stdout.end("fake cargo\n");
          child.stderr.end("fake diagnostic\n");
          child.emit("close", 0, null);
        });
        return child;
      },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.timedOut, false);
  }
  for (const [executable, argumentsList, options] of calls) {
    assert.equal(executable, cargo);
    assert.equal(Array.isArray(argumentsList), true);
    assert.equal(argumentsList.some((argument) => /[;&|]/.test(argument)), false);
    assert.equal(options.cwd, paths.cwd);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.deepEqual(options.stdio, ["ignore", "pipe", "pipe"]);
  }
});

test("timeouts terminate only the child held by the runner", async () => {
  const paths = createBuildPaths(".");
  let killCount = 0;
  const result = await runCommand(path.resolve("fake-cargo.exe"), ["build"], {
    cwd: paths.cwd,
    environment: {},
    timeoutMs: 10,
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {
        killCount += 1;
        queueMicrotask(() => child.emit("close", null, "SIGTERM"));
        return true;
      };
      return child;
    },
  });
  assert.equal(killCount, 1);
  assert.equal(result.timedOut, true);
  assert.equal(result.signal, "SIGTERM");
});

test("failed commands retain only the final 200 stderr lines", async () => {
  const paths = createBuildPaths(".");
  const diagnostics = Array.from({ length: 245 }, (_, index) => `diagnostic ${index}`);
  const result = await runCommand(path.resolve("fake-cargo.exe"), ["build"], {
    cwd: paths.cwd,
    environment: {},
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      queueMicrotask(() => {
        child.stderr.write(`${diagnostics.slice(0, 100).join("\n")}\n`);
        child.stderr.end(`${diagnostics.slice(100).join("\n")}\n`);
        child.emit("close", 7, null);
      });
      return child;
    },
  });
  assert.equal(result.exitCode, 7);
  assert.deepEqual(result.stderr.split("\n"), diagnostics.slice(-200));
});
