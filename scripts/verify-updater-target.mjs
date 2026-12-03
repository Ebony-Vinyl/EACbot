import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";

const app = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const [owner, repo] = new URL(app.repository.url).pathname.slice(1).replace(/\.git$/, "").split("/");
const target = `${owner}/${repo}`;

export function verifyUpdaterTarget(path, { unsignedWindows = false, windowsPublisher } = {}) {
  const feed = parse(readFileSync(path, "utf8"));
  if (feed?.provider !== "github" || feed.owner !== owner || feed.repo !== repo || feed.private === true) {
    throw new Error(`${path} must use the public GitHub updater at ${target}`);
  }
  if (unsignedWindows && Object.hasOwn(feed, "publisherName")) {
    throw new Error(`${path} specifies a publisher for an unsigned Windows installer`);
  }
  if (windowsPublisher !== undefined &&
      (!windowsPublisher || feed.verifyUpdateCodeSignature === false ||
        !Array.isArray(feed.publisherName) || !feed.publisherName.includes(windowsPublisher))) {
    throw new Error(`${path} must verify Windows updates from ${windowsPublisher}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, flag, publisher, ...rest] = process.argv.slice(2);
  const unsignedWindows = flag === "--unsigned-windows";
  const signedWindows = flag === "--windows-publisher";
  if (!path || rest.length || (flag && !unsignedWindows && !signedWindows) ||
      (signedWindows ? !publisher : publisher !== undefined)) {
    throw new Error("Usage: node scripts/verify-updater-target.mjs <app-update.yml> [--unsigned-windows | --windows-publisher <name>]");
  }
  verifyUpdaterTarget(path, { unsignedWindows, windowsPublisher: publisher });
  console.log(`Verified updater target ${target}: ${path}`);
}
