import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import standalone from "ajv/dist/standalone/index.js";
import { Arch } from "electron-builder";
import { build } from "esbuild";
import { compiler } from "../electron/daozai-validators.mjs";

const require = createRequire(import.meta.url);

export default async function compileValidators({ arch, packager }) {
  const contents = standalone(compiler, {
    messageValidator: "daozai",
    snapshotValidator: "daozai#/$defs/snapshot",
  });
  const licenses = await Promise.all(["ajv", "ajv-formats"].map(name => readFile(require.resolve(`${name}/LICENSE`), "utf8")));
  await build({
    stdin: { contents, resolveDir: fileURLToPath(new URL("../", import.meta.url)) },
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    minify: true,
    banner: { js: `/*!\n${licenses.join("\n")}*/` },
    outfile: path.join(packager.projectDir, "dist-native", "daozai", Arch[arch], "daozai-validators.mjs"),
  });
}
