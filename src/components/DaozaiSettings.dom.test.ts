// @vitest-environment happy-dom
import { StrictMode, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { DEFAULT_DAOZAI_PREFS, getPrefs, onStatus, setPrefs, start, status, stop } from "@/lib/daozai/prefs";
import type { DaozaiDesktopBridge, DaozaiPrefs, DaozaiStatus } from "@/types/ogb";
import { DaozaiSettings } from "./DaozaiSettings";

const initialStatus: DaozaiStatus = { state: "stopped", ready: false, restartAttempts: 0, pendingFrames: 0, pendingBytes: 0, stderrBytes: 0, capabilities: [] };
const fixture = { prefs: { ...DEFAULT_DAOZAI_PREFS, pageOrder: [] } as DaozaiPrefs, fail: false, listeners: new Set<(status: DaozaiStatus) => void>(), unsubscribe: vi.fn(), save: vi.fn() };
let host: HTMLDivElement;
let root: Root;
const settle = async () => { for (let iteration = 0; iteration < 4; iteration += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
const mount = async (strict = false) => {
  flushSync(() => root.render(strict ? createElement(StrictMode, null, createElement(DaozaiSettings)) : createElement(DaozaiSettings)));
  await settle();
};
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === label)!;
const toggle = async (label: string) => { flushSync(() => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click()); await settle(); };

beforeEach(() => {
  fixture.prefs = { ...DEFAULT_DAOZAI_PREFS, pageOrder: [] };
  fixture.fail = false;
  fixture.listeners.clear();
  fixture.unsubscribe.mockReset();
  fixture.save.mockReset();
  const bridge: DaozaiDesktopBridge = {
    getPrefs: async () => fixture.prefs,
    status: async () => initialStatus,
    setPrefs: async (patch) => {
      fixture.save(patch);
      if (fixture.fail) return { ok: false, error: { code: "desktop_unavailable", message: "synthetic save failure" } };
      fixture.prefs = { ...fixture.prefs, ...patch };
      return { ok: true, prefs: fixture.prefs };
    },
    start: async () => ({ ...initialStatus, state: "starting" }), stop: async () => initialStatus,
    onStatus: (listener) => { fixture.listeners.add(listener); return () => { fixture.unsubscribe(); fixture.listeners.delete(listener); }; },
  };
  Object.defineProperty(window, "ogb", { configurable: true, value: { daozaiDesktop: bridge } });
  setLocale("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { flushSync(() => root.unmount()); host.remove(); Object.defineProperty(window, "ogb", { configurable: true, value: undefined }); setLocale("en"); });

describe("desktop island settings", () => {
  it("defaults sensitive capabilities off and keeps EACbot quit semantics visible", async () => {
    await mount();
    for (const label of ["Enable desktop island", "Allow local tools", "Allow island notifications", "Allow file handoff"]) {
      expect(host.querySelector(`[aria-label="${label}"]`)?.getAttribute("aria-checked")).toBe("false");
    }
    expect(host.querySelector('[aria-label="Hide content"]')?.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("Closing the island keeps EACbot running");
    expect(fixture.save).not.toHaveBeenCalled();
  });

  it("preserves unsaved changes and reports a refused save without claiming success", async () => {
    await mount();
    await toggle("Enable desktop island");
    fixture.fail = true;
    flushSync(() => button("Save").click());
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not be saved");
    expect(fixture.prefs.enabled).toBe(false);
    expect(host.querySelector('[aria-label="Enable desktop island"]')?.getAttribute("aria-checked")).toBe("true");
    fixture.fail = false;
    flushSync(() => button("Save").click());
    await settle();
    expect(fixture.prefs.enabled).toBe(true);
    expect(button("Save").disabled).toBe(true);
  });

  it("saves page order by stable IDs and cleans up StrictMode subscriptions", async () => {
    await mount(true);
    expect(fixture.listeners.size).toBe(1);
    expect(fixture.unsubscribe).toHaveBeenCalledTimes(1);
    await toggle("Move Work down");
    flushSync(() => button("Save").click());
    await settle();
    expect(fixture.prefs.pageOrder.slice(0, 2)).toEqual(["needs-you", "work"]);
    flushSync(() => root.render(null));
    expect(fixture.listeners.size).toBe(0);
  });

  it("follows the active Chinese locale", async () => {
    setLocale("zh-cn");
    await mount();
    expect(host.textContent).toContain("灵动岛");
    expect(host.querySelector('[aria-label="启用灵动岛"]')).not.toBeNull();
  });

  it("returns unsupported from every narrow wrapper in a browser", async () => {
    Object.defineProperty(window, "ogb", { configurable: true, value: undefined });
    for (const read of [getPrefs, status, start, stop]) expect(await read()).toEqual({ supported: false });
    expect(await setPrefs({ enabled: true })).toEqual({ supported: false });
    expect(onStatus(() => {})()).toBeUndefined();
    await mount();
    expect(host.textContent).toContain("available in the desktop app");
    expect(host.querySelector('[role="switch"]')).toBeNull();
  });
});
