import fs from "node:fs";
import path from "node:path";
import { jsonFile } from "./desktop-prefs.mjs";
import { isSafeIdentifier } from "./daozai-wire.mjs";

export const DAOZAI_DEFAULT_PREFS = Object.freeze({
  enabled: false, startHidden: false, dock: "top", shape: "notch", skin: "classic",
  showWork: true, showNeedsYou: true, hideContent: true, reduceMotion: false,
  allowLocalTools: false, allowNotifications: false, allowFileHandoff: false, pageOrder: [], islandBotIds: [],
});
const enumValue = values => value => values.includes(value);
const name = value => typeof value === "string" && value.length > 0 && value.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(value);
const validators = Object.fromEntries(Object.entries(DAOZAI_DEFAULT_PREFS).map(([key, value]) => [key,
  typeof value === "boolean" ? candidate => typeof candidate === "boolean" : name]));
validators.dock = enumValue(["top", "left", "right", "bottom"]);
validators.shape = enumValue(["notch", "pill"]);
validators.skin = enumValue(["classic", "cream", "glass_light", "glass", "fluid", "star_rain", "glass_lens", "deep_sea"]);
validators.pageOrder = value => Array.isArray(value) && value.length <= 32 && value.every(name) && new Set(value).size === value.length;
validators.islandBotIds = value => Array.isArray(value) && value.length <= 100 && value.every(candidate =>
  isSafeIdentifier(candidate) && !candidate.includes(",") && !candidate.includes("，")) && new Set(value).size === value.length;
const clone = value => ({ ...value, pageOrder: [...value.pageOrder], islandBotIds: [...value.islandBotIds] });

export function createDaozaiPrefs({ userData, store = jsonFile(path.join(userData, "daozai.json")), files = fs } = {}) {
  let saved = clone(DAOZAI_DEFAULT_PREFS);
  try {
    const raw = store.read();
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [key, valid] of Object.entries(validators)) if (valid(raw[key])) saved[key] = raw[key];
    }
  } catch {}
  return {
    get: () => clone(saved),
    set: patch => {
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, error: { code: "invalid_schema", message: "Invalid desktop preferences." } };
      const next = clone(saved);
      for (const [key, valid] of Object.entries(validators)) {
        if (!Object.hasOwn(patch, key)) continue;
        if (!valid(patch[key])) return { ok: false, error: { code: "invalid_schema", message: "Invalid desktop preferences." } };
        next[key] = patch[key];
      }
      try {
        if (userData) files.mkdirSync(userData, { recursive: true, mode: 0o700 });
        store.write(next);
        saved = clone(next);
        return { ok: true, prefs: clone(saved) };
      } catch { return { ok: false, error: { code: "desktop_unavailable", message: "Desktop preferences could not be saved." } }; }
    },
  };
}
