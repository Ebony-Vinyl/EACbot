import type { DaozaiDesktopBridge, DaozaiPrefs, DaozaiStatus } from "../../types/ogb";

export type { DaozaiPrefs, DaozaiStatus } from "../../types/ogb";
export type DaozaiDesktopResult<Value> = { supported: true; value: Value } | { supported: false };

export const DEFAULT_DAOZAI_PREFS: DaozaiPrefs = {
  enabled: false, startHidden: false, dock: "top", shape: "notch", skin: "classic",
  showWork: true, showNeedsYou: true, hideContent: true, reduceMotion: false,
  allowLocalTools: false, allowNotifications: false, allowFileHandoff: false,
  pageOrder: [], islandBotIds: [],
};

function bridge(): DaozaiDesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : window.ogb?.daozaiDesktop;
}

export function daozaiDesktopSupported(): boolean {
  return bridge() !== undefined;
}

export async function getPrefs(): Promise<DaozaiDesktopResult<DaozaiPrefs>> {
  const desktop = bridge();
  return desktop ? { supported: true, value: await desktop.getPrefs() } : { supported: false };
}

export async function setPrefs(patch: Partial<DaozaiPrefs>): Promise<DaozaiDesktopResult<Awaited<ReturnType<DaozaiDesktopBridge["setPrefs"]>>>> {
  const desktop = bridge();
  return desktop ? { supported: true, value: await desktop.setPrefs(patch) } : { supported: false };
}

export async function status(): Promise<DaozaiDesktopResult<DaozaiStatus>> {
  const desktop = bridge();
  return desktop ? { supported: true, value: await desktop.status() } : { supported: false };
}

export async function start(): Promise<DaozaiDesktopResult<Awaited<ReturnType<DaozaiDesktopBridge["start"]>>>> {
  const desktop = bridge();
  return desktop ? { supported: true, value: await desktop.start() } : { supported: false };
}

export async function stop(): Promise<DaozaiDesktopResult<Awaited<ReturnType<DaozaiDesktopBridge["stop"]>>>> {
  const desktop = bridge();
  return desktop ? { supported: true, value: await desktop.stop() } : { supported: false };
}

export function onStatus(listener: (status: DaozaiStatus) => void): () => void {
  return bridge()?.onStatus(listener) ?? (() => {});
}
