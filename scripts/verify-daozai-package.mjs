import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEvidenceDirectory, createEvidenceManifest, hashFile, parseStrictArguments,
  readBoundedJson, requireAbsolutePath, writeEvidence,
} from "./verify-daozai.mjs";

const hashPattern = /^[a-f0-9]{64}$/;

export function parsePackageOptions(argumentsList) {
  const parsed = parseStrictArguments(argumentsList, { flags: ["--help"], values: ["--resources"] });
  if (parsed["--help"]) return { help: true };
  return { help: false, resources: requireAbsolutePath(parsed["--resources"], "Resources directory") };
}

export function validateBuildIdentity(build) {
  return Boolean(build && build.name === "eacbot-daozai"
    && typeof build.version === "string" && /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/.test(build.version)
    && typeof build.revision === "string" && /^[a-zA-Z0-9._-]{1,160}$/.test(build.revision)
    && typeof build.target === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(build.target));
}

export function validatePackageManifest(manifest) {
  const issues = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return ["Package manifest must be an object."];
  if (manifest.protocol !== 1) issues.push("Manifest protocol must be 1.");
  if (!validateBuildIdentity(manifest.build)) issues.push("Missing or invalid native build identity.");
  if (!Array.isArray(manifest.features) || !manifest.features.every((feature) => typeof feature === "string"
    && /^[a-zA-Z0-9_-]{1,100}$/.test(feature)) || new Set(manifest.features).size !== manifest.features.length) {
    issues.push("Features must be a unique string array.");
  }
  const files = [];
  for (const [role, entries] of [["binary", [manifest.binary]], ["resources", manifest.resources], ["licenses", manifest.licenses]]) {
    if (!Array.isArray(entries) || !entries.length || entries.length > 10_000) {
      issues.push(`${role} must declare a bounded nonempty list.`);
      continue;
    }
    for (const entry of entries) {
      if (!entry || typeof entry.path !== "string" || !entry.path || entry.path.includes("\\")
        || entry.path.includes("\0") || entry.path.includes(":") || path.posix.isAbsolute(entry.path)
        || entry.path.split("/").some((part) => !part || part === "." || part === "..")
        || typeof entry.sha256 !== "string" || !hashPattern.test(entry.sha256)) {
        issues.push(`Invalid ${role} path or SHA256 declaration.`);
      } else files.push(entry.path);
    }
  }
  if (new Set(files).size !== files.length) issues.push("A package file cannot have duplicate roles or paths.");
  return issues;
}

export function resolvePackageFile(resourcesDirectory, relativePath) {
  const root = realpathSync(requireAbsolutePath(resourcesDirectory, "Resources directory"));
  const filename = path.resolve(root, relativePath);
  const relative = path.relative(root, filename);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
    throw new Error("Package file escapes the resources directory.");
  }
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    const info = lstatSync(current);
    if (info.isSymbolicLink()) throw new Error("Package files cannot traverse symbolic links or junctions.");
  }
  if (!lstatSync(filename).isFile()) throw new Error("A declared package resource must be a regular file.");
  return filename;
}

export async function inspectPackageResources(resourcesDirectory, manifestPath) {
  const resources = requireAbsolutePath(resourcesDirectory, "Resources directory");
  const filename = manifestPath ? requireAbsolutePath(manifestPath, "Manifest") : path.join(resources, "daozai-manifest.json");
  const inspection = { resources, manifestPath: filename, manifest: null, files: [], missing: [], failures: [], binaryPath: null };
  if (!existsSync(resources)) {
    inspection.missing.push(`未实现/缺证据: resources directory ${resources}`);
    return inspection;
  }
  if (!existsSync(filename)) {
    inspection.missing.push(`未实现/缺证据: package manifest ${filename}`);
    return inspection;
  }
  try {
    const relativeManifest = path.relative(realpathSync(resources), filename);
    resolvePackageFile(resources, relativeManifest);
    inspection.manifest = readBoundedJson(filename);
    const issues = validatePackageManifest(inspection.manifest);
    if (issues.length) {
      inspection.missing.push(...issues.map((issue) => `未实现/缺证据: ${issue}`));
      return inspection;
    }
    const declarations = [inspection.manifest.binary, ...inspection.manifest.resources, ...inspection.manifest.licenses];
    for (const declaration of declarations) {
      const candidate = path.resolve(resources, declaration.path);
      if (!existsSync(candidate)) {
        inspection.missing.push(`未实现/缺证据: declared resource ${declaration.path}`);
        continue;
      }
      const resource = resolvePackageFile(resources, declaration.path);
      const actualSha256 = await hashFile(resource);
      const matches = actualSha256 === declaration.sha256;
      inspection.files.push({ path: declaration.path, expectedSha256: declaration.sha256, actualSha256, matches });
      if (!matches) inspection.failures.push(`SHA256 mismatch: ${declaration.path}`);
      if (declaration === inspection.manifest.binary) inspection.binaryPath = resource;
    }
    const buildInfoPath = path.join(path.dirname(inspection.binaryPath ?? path.join(resources, inspection.manifest.binary.path)), "daozai-build-info.json");
    if (!existsSync(buildInfoPath)) inspection.missing.push(`未实现/缺证据: build identity sidecar ${buildInfoPath}`);
    else {
      resolvePackageFile(resources, path.relative(resources, buildInfoPath));
      const buildInfo = readBoundedJson(buildInfoPath);
      for (const key of ["name", "version", "revision", "target"]) {
        if (buildInfo[key] !== inspection.manifest.build[key]) inspection.failures.push(`Build identity mismatch: ${key}`);
      }
      if (buildInfo.protocol !== inspection.manifest.protocol) inspection.failures.push("Build protocol mismatch.");
      if (!Array.isArray(buildInfo.features)
        || JSON.stringify([...buildInfo.features].sort()) !== JSON.stringify([...inspection.manifest.features].sort())) {
        inspection.failures.push("Build feature mismatch.");
      }
      if (!declarations.some((declaration) => path.resolve(resources, declaration.path) === buildInfoPath)) {
        inspection.missing.push("未实现/缺证据: build identity sidecar must be covered by a resource SHA256.");
      }
    }
  } catch (error) {
    inspection.failures.push(error.message);
  }
  return inspection;
}

export async function verifyDaozaiPackage(options) {
  const startedAt = new Date().toISOString();
  const evidenceDirectory = createEvidenceDirectory("package");
  const inspection = await inspectPackageResources(options.resources);
  const status = inspection.failures.length ? "失败" : inspection.missing.length ? "阻断" : "通过";
  const manifest = createEvidenceManifest({ startedAt, mode: "package", status, scenarioId: "V01", level: "L5",
    commands: [{ executable: process.execPath, args: [fileURLToPath(import.meta.url), "--resources", options.resources], state: "executed" }],
    results: [{ scenarioId: "V01", status, scope: "Static package integrity and license declarations only", inspection }],
    missing: inspection.missing, cleanup: { ownedChildren: [], instructions: "Read-only package inspection. No installer, binary, registry, network, or runtime was used. Keep this evidence directory." },
    limitations: ["Static package hashes and declarations do not prove native startup, installation, license sufficiency, upgrade, rollback, or business completion."],
  });
  writeEvidence(evidenceDirectory, manifest);
  return { ...manifest, evidenceDirectory };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parsePackageOptions(process.argv.slice(2));
    if (options.help) console.log("node scripts/verify-daozai-package.mjs --resources ABSOLUTE_DIRECTORY");
    else {
      const result = await verifyDaozaiPackage(options);
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.exitCode;
    }
  } catch (error) {
    console.error(JSON.stringify({ status: "失败", exitCode: 1, error: error.message }));
    process.exitCode = 1;
  }
}
