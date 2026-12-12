import fs from "node:fs";
import { z } from "zod";
import { DAOZAI_LIMITS, daozaiMessageSchema, daozaiSnapshotSchema, daozaiWorkItemSchema } from "../shared/daozai.ts";

const metadata = z.registry();
metadata.add(daozaiSnapshotSchema, { id: "snapshot" });
metadata.add(daozaiWorkItemSchema.shape.title, { id: "title" });
metadata.add(daozaiWorkItemSchema.shape.summary, { id: "preview" });
const scalarBudgets = new Map([
  [daozaiWorkItemSchema.shape.title, { minLength: 1, maxLength: DAOZAI_LIMITS.titleCharacters }],
  [daozaiWorkItemSchema.shape.summary, { minLength: 0, maxLength: DAOZAI_LIMITS.previewCharacters }],
]);
const generated = z.toJSONSchema(daozaiMessageSchema, {
  target: "draft-7", reused: "ref", metadata,
  override: ({ zodSchema, jsonSchema }) => {
    if (jsonSchema.allOf && ["array", "number", "string", "object"].includes(zodSchema.type)) jsonSchema.type = zodSchema.type;
    const budget = scalarBudgets.get(zodSchema);
    if (budget) Object.assign(jsonSchema, budget, { pattern: "^[^\\uD800-\\uDFFF]*$" });
  },
});

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [
      key === "definitions" ? "$defs" : key,
      key === "$ref" ? value[key].replace("#/definitions/", "#/$defs/") : canonicalize(value[key]),
    ]).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  }
  return value;
}

const output = `${JSON.stringify(canonicalize(generated), null, 2)}\n`;
const destination = new URL("../shared/daozai.schema.json", import.meta.url);
if (process.argv.includes("--check")) {
  if (fs.readFileSync(destination, "utf8") !== output) throw new Error("Daozai JSON Schema is out of date.");
} else {
  fs.writeFileSync(destination, output);
}
console.log(`Daozai draft-7 schema: ${Buffer.byteLength(output)} bytes from shared/daozai.ts.`);
