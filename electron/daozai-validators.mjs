import { readFileSync } from "node:fs";
import Ajv from "ajv";
import addFormats from "ajv-formats";

export const compiler = new Ajv({
  strict: true, ownProperties: true, inlineRefs: false, messages: false, code: { source: true, esm: true },
});
addFormats(compiler);
compiler.addSchema(JSON.parse(readFileSync(new URL("../shared/daozai.schema.json", import.meta.url), "utf8")), "daozai");

export const messageValidator = compiler.getSchema("daozai");
export const snapshotValidator = compiler.getSchema("daozai#/$defs/snapshot");
if (!messageValidator || !snapshotValidator) throw new Error("Desktop bridge schema unavailable.");
