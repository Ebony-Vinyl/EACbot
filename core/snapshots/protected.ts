import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { realpathSync } from "node:fs";

export function protectedRoot(root: string, platform = process.platform, home = homedir(), env = process.env) {
  const path = platform === "win32" ? win32 : posix;
  const targets = [home, path.dirname(home), ...["Desktop","Documents","Downloads","Library"].map(part => path.join(home,part))];
  if (platform === "darwin") targets.push("/Users","/Volumes");
  if (platform === "win32") targets.push((env.SystemDrive || "C:") + "\\", env.APPDATA || path.join(home,"AppData","Roaming"), env.LOCALAPPDATA || path.join(home,"AppData","Local"));
  function contains(target:string) {
    const relative = path.relative(root,target);
    return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
  }
  return path.dirname(root) === root || targets.some(target => {
    if (contains(target)) return true;
    if (platform !== process.platform) return false;
    try { return contains(realpathSync(target)); } catch { return false; }
  });
}
