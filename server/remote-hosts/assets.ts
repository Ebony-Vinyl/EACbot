import { existsSync, readFileSync } from "node:fs";

export function ownedHostAsset(name: "setup.sh" | "node.py"): string {
  const packaged = name === "setup.sh" ? "owned-host-setup.sh" : "owned-host-node.py";
  const paths = [new URL(`./${packaged}`, import.meta.url), new URL(`../../${packaged}`, import.meta.url), new URL(`../../deploy/owned-host/${name}`, import.meta.url)];
  const path = paths.find(candidate => existsSync(candidate));
  if (!path) throw new Error("Owned host resource is missing from this installation");
  return readFileSync(path, "utf8");
}
