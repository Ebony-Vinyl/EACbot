import { compareSemVer, parseSemVer } from "../shared/plugins/semver.ts";

const [current, bump, requested] = process.argv.slice(2);
const before = parseSemVer(current ?? "");
if (!before) throw new Error(`invalid current version: ${current}`);

let next;
if (bump === "patch") next = `${before.major}.${before.minor}.${before.patch + 1}`;
else if (bump === "minor") next = `${before.major}.${before.minor + 1}.0`;
else if (bump === "custom") next = (requested ?? "").trim().replace(/^v/, "");
else throw new Error(`unknown bump: ${bump}`);

const after = parseSemVer(next);
if (!after || after.prerelease.length || compareSemVer(after, before) <= 0) {
  throw new Error(`expected a stable version newer than ${current}; got ${next || "(empty)"}`);
}
console.log(next);
