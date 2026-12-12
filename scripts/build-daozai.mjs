import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const buildTimeoutMs = 30 * 60 * 1000;
export const minimumFreeBytes = 4 * 1024 ** 3;
const inheritedEnvironmentKeys = Object.freeze([
  "PATH", "SystemRoot", "SystemDrive", "PATHEXT", "COMSPEC",
  "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "CARGO_HOME", "RUSTUP_HOME",
  "HOMEDRIVE", "HOMEPATH", "TEMP", "TMP", "USERPROFILE", "APPDATA",
  "LOCALAPPDATA", "HOME",
]);

export const profiles = Object.freeze({ base: Object.freeze({ features: Object.freeze([]) }) });

export function parseOptions(argumentsList) {
  let profile = "base";
  let hasProfile = false;
  let mode = "check";
  let hasMode = false;
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--check" || argument === "--binary") {
      if (hasMode) throw new Error(`Unsupported argument: ${argument}. Choose one mode.`);
      mode = argument === "--check" ? "check" : "binary";
      hasMode = true;
      continue;
    }
    if (hasProfile || (argument !== "--profile" && !argument.startsWith("--profile="))) {
      throw new Error(`Unsupported argument: ${argument}. Only --profile base, --check and --binary are accepted.`);
    }
    profile = argument === "--profile" ? argumentsList[++index] : argument.slice("--profile=".length);
    hasProfile = true;
    if (!Object.hasOwn(profiles, profile)) {
      throw new Error(`Unsupported profile: ${profile ?? "(missing)"}. Available profiles: base.`);
    }
  }
  return { profile, mode };
}

export function createBuildPaths(root = workspaceRoot) {
  const workspace = path.resolve(root);
  const scratch = path.join(workspace, ".omb-scratch", "daozai-build");
  const home = path.join(scratch, "home");
  return {
    workspace,
    cwd: path.join(workspace, "native", "daozai"),
    scratch,
    home,
    appData: path.join(home, "AppData", "Roaming"),
    localAppData: path.join(home, "AppData", "Local"),
    temporary: path.join(scratch, "tmp"),
    data: path.join(scratch, "data"),
    target: path.join(scratch, "target"),
    log: path.join(scratch, "build.log"),
    buildInfo: path.join(scratch, "build-info.json"),
    lock: path.join(workspace, "native", "daozai", "Cargo.lock"),
  };
}

function environmentValue(environment, key) {
  const actualKey = Object.keys(environment).find((candidate) => candidate.toUpperCase() === key.toUpperCase());
  return actualKey === undefined ? undefined : environment[actualKey];
}

export function createBuildEnvironment(sourceEnvironment, paths, { offline = false, mode = "check" } = {}) {
  const environment = {};
  for (const key of inheritedEnvironmentKeys) {
    const value = environmentValue(sourceEnvironment, key);
    if (typeof value === "string") environment[key] = value;
  }
  const originalHome = environment.USERPROFILE || environment.HOME;
  for (const [key, directory] of [["CARGO_HOME", ".cargo"], ["RUSTUP_HOME", ".rustup"]]) {
    const value = environment[key] || (originalHome && path.join(originalHome, directory));
    if (value) {
      if (!path.isAbsolute(value)) throw new Error(`${key} must be an absolute path.`);
      environment[key] = path.resolve(value);
    }
  }
  Object.assign(environment, {
    HOME: paths.home,
    USERPROFILE: paths.home,
    APPDATA: paths.appData,
    LOCALAPPDATA: paths.localAppData,
    TEMP: paths.temporary,
    TMP: paths.temporary,
    DAOZAI_DATA_DIR: paths.data,
    CARGO_TARGET_DIR: paths.target,
  });
  if (process.platform === "win32") {
    const driveRoot = path.parse(paths.home).root;
    environment.HOMEDRIVE = driveRoot.replace(/[\\/]$/, "");
    environment.HOMEPATH = paths.home.slice(driveRoot.length - 1);
  } else {
    delete environment.HOMEDRIVE;
    delete environment.HOMEPATH;
  }
  if (offline) {
    Object.assign(environment, {
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      ALL_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost",
    });
  }
  if (mode === "binary") {
    Object.assign(environment, {
      CARGO_PROFILE_DEV_DEBUG: "0",
      CARGO_PROFILE_DEV_INCREMENTAL: "false",
    });
  }
  return environment;
}

export function selectBuildTarget(paths, {
  mode = "check", availableBytes,
}) {
  if (!Number.isFinite(availableBytes) || availableBytes < 0) throw new Error("Available disk space must be known.");
  if (mode !== "check" && mode !== "binary") throw new Error(`Unsupported build mode: ${mode}`);
  return paths.target;
}

function ensureBuildDirectory(root, directory) {
  const relative = path.relative(root, directory);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Build directory escapes its allowed root: ${directory}`);
  }
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    try {
      const info = fs.lstatSync(current);
      if (!info.isDirectory() || info.isSymbolicLink()) {
        throw new Error(`Scratch path must be a real directory: ${current}`);
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      fs.mkdirSync(current);
    }
  }
}

export function resolveCargo(environment, paths, runSync = spawnSync) {
  const executableName = process.platform === "win32" ? "cargo.exe" : "cargo";
  if (environment.CARGO_HOME) {
    const candidate = path.join(environment.CARGO_HOME, "bin", executableName);
    if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
  }
  if (process.platform !== "win32" || !environment.SystemRoot) {
    throw new Error("Cargo was not found in CARGO_HOME/bin.");
  }
  const locator = path.resolve(environment.SystemRoot, "System32", "where.exe");
  const result = runSync(locator, [executableName], {
    cwd: paths.cwd, env: environment, shell: false, windowsHide: true,
    encoding: "utf8", timeout: 10_000,
  });
  if (result.error) throw result.error;
  const candidate = result.stdout?.split(/\r?\n/).find((line) => path.isAbsolute(line.trim()));
  if (result.status !== 0 || !candidate || !fs.existsSync(candidate.trim())) {
    throw new Error("Cargo was not found by the absolute Windows where.exe locator.");
  }
  return fs.realpathSync(candidate.trim());
}

export function createBuildCommands(cargoPath, mode = "check") {
  if (!path.isAbsolute(cargoPath)) throw new Error("Cargo executable must be an absolute path.");
  if (mode !== "check" && mode !== "binary") throw new Error(`Unsupported build mode: ${mode}`);
  return [
    { stage: "fetch", executable: cargoPath, arguments: ["fetch", "--locked"] },
    {
      stage: mode === "check" ? "check" : "build",
      executable: cargoPath,
      arguments: mode === "check"
        ? ["check", "--offline", "--locked", "--no-default-features", "--lib"]
        : ["build", "--locked", "--offline", "--no-default-features", "--bin", "daozai"],
    },
  ];
}

function lastLines(text) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-200).join("\n");
}

export function runCommand(executable, argumentsList, {
  cwd, environment, timeoutMs = buildTimeoutMs, spawnImpl = spawn,
  onStdout = () => {}, onStderr = () => {},
}) {
  if (!path.isAbsolute(executable)) throw new Error("Child executable must be an absolute path.");
  if (!Array.isArray(argumentsList) || !argumentsList.every((argument) => typeof argument === "string")) {
    throw new Error("Child arguments must be a string array.");
  }
  return new Promise((resolve, reject) => {
    const child = spawnImpl(executable, argumentsList, {
      cwd, env: environment, shell: false, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout = (stdout + chunk).slice(-65_536);
      onStdout(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = lastLines(`${stderr}${chunk}`);
      if (chunk.endsWith("\n")) stderr += "\n";
      onStderr(chunk);
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (exitCode, signal) => {
      clearTimeout(timeout);
      resolve({ exitCode, signal, timedOut, stdout, stderr: lastLines(stderr) });
    });
  });
}

function hashFile(filename) {
  return createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
}

export async function buildDaozai(options) {
  const startedAt = Date.now();
  const paths = createBuildPaths();
  const info = {
    profile: options.profile,
    mode: options.mode,
    cargoPath: null,
    cargoVersion: null,
    rustcVersion: null,
    target: null,
    targetDirectory: paths.target,
    diskSpace: null,
    features: [...profiles[options.profile].features],
    cargoLockSha256: null,
    binary: options.mode === "binary" ? { path: null, sha256: null, size: null } : null,
    stage: "prepare",
    durationMs: 0,
    exitCode: 1,
    signal: null,
    timedOut: false,
    error: null,
    artifactErrors: [],
  };
  let stderrTail = "";
  let scratchReady = false;
  try {
    for (const directory of [paths.home, paths.appData, paths.localAppData, paths.temporary, paths.data]) {
      ensureBuildDirectory(paths.workspace, directory);
    }
    scratchReady = true;
    if (process.platform !== "win32") throw new Error("The controlled Daozai build requires Windows.");
    const workspaceDisk = fs.statfsSync(paths.workspace);
    const workspaceFreeBytes = workspaceDisk.bavail * workspaceDisk.bsize;
    paths.target = selectBuildTarget(paths, { mode: options.mode, availableBytes: workspaceFreeBytes });
    info.targetDirectory = paths.target;
    const targetVolume = path.parse(paths.target).root;
    const targetDisk = fs.statfsSync(targetVolume);
    const targetFreeBytes = targetDisk.bavail * targetDisk.bsize;
    info.diskSpace = { workspaceFreeBytes, targetFreeBytes, minimumFreeBytes };
    console.log(`[daozai-build] target: ${paths.target}; available: ${targetFreeBytes} bytes`);
    if (targetFreeBytes < minimumFreeBytes) {
      throw new Error(`Insufficient disk space on ${targetVolume}: ${targetFreeBytes} bytes available; ${minimumFreeBytes} required. No build was started.`);
    }
    ensureBuildDirectory(paths.workspace, paths.target);
    if (info.binary) info.binary.path = path.join(paths.target, "debug", "daozai.exe");
    const onlineEnvironment = createBuildEnvironment(process.env, paths, { mode: options.mode });
    const offlineEnvironment = createBuildEnvironment(process.env, paths, { offline: true, mode: options.mode });
    info.cargoLockSha256 = hashFile(paths.lock);
    info.cargoPath = resolveCargo(offlineEnvironment, paths);
    const rustcPath = path.join(path.dirname(info.cargoPath), process.platform === "win32" ? "rustc.exe" : "rustc");
    const run = async (executable, argumentsList, environment, stream = false) => {
      const remainingMs = buildTimeoutMs - (Date.now() - startedAt);
      if (remainingMs <= 0) {
        info.timedOut = true;
        throw new Error("The 30 minute build deadline expired.");
      }
      const result = await runCommand(executable, argumentsList, {
        cwd: paths.cwd,
        environment,
        timeoutMs: remainingMs,
        onStdout: stream ? (chunk) => process.stdout.write(chunk) : undefined,
        onStderr: (chunk) => {
          stderrTail = lastLines(`${stderrTail}${chunk}`);
          if (chunk.endsWith("\n")) stderrTail += "\n";
          if (stream) process.stderr.write(chunk);
        },
      });
      info.exitCode = result.exitCode ?? 1;
      info.signal = result.signal;
      info.timedOut = result.timedOut;
      if (result.timedOut || result.exitCode !== 0) {
        throw new Error(result.timedOut
          ? `The 30 minute build deadline expired during ${info.stage}.`
          : `${info.stage} exited with ${result.exitCode ?? result.signal}.`);
      }
      return result;
    };
    info.stage = "versions";
    info.cargoVersion = (await run(info.cargoPath, ["--version"], offlineEnvironment)).stdout.trim();
    info.rustcVersion = (await run(rustcPath, ["-vV"], offlineEnvironment)).stdout.trim();
    info.target = info.rustcVersion.match(/^host:\s*(\S+)/m)?.[1] ?? null;
    if (!info.target) throw new Error("rustc did not report its host target.");
    for (const command of createBuildCommands(info.cargoPath, options.mode)) {
      info.stage = command.stage;
      console.log(`[daozai-build] ${command.stage}: ${command.executable} ${command.arguments.join(" ")}`);
      await run(command.executable, command.arguments, command.stage === "fetch" ? onlineEnvironment : offlineEnvironment, true);
    }
    if (info.binary) {
      info.binary.sha256 = hashFile(info.binary.path);
      info.binary.size = fs.statSync(info.binary.path).size;
    }
    info.stage = "complete";
    info.exitCode = 0;
  } catch (error) {
    info.exitCode ||= 1;
    info.error = error.message;
    console.error(`[daozai-build] failed: ${error.message}`);
    if (scratchReady) {
      try {
        fs.writeFileSync(paths.log, `${lastLines(stderrTail || error.message)}\n`, "utf8");
      } catch (artifactError) {
        info.artifactErrors.push({ path: paths.log, error: artifactError.message });
      }
    }
  } finally {
    info.durationMs = Date.now() - startedAt;
    if (scratchReady) {
      try {
        fs.writeFileSync(paths.buildInfo, `${JSON.stringify(info, null, 2)}\n`, "utf8");
      } catch (artifactError) {
        info.artifactErrors.push({ path: paths.buildInfo, error: artifactError.message });
      }
    }
    console.log(`[daozai-build] build-info\n${JSON.stringify(info, null, 2)}`);
  }
  return info;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const info = await buildDaozai(parseOptions(process.argv.slice(2)));
    process.exitCode = info.exitCode;
  } catch (error) {
    console.error(`[daozai-build] ${error.message}`);
    process.exitCode = 1;
  }
}
