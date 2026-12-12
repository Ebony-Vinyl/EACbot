import { api } from "@/state/api";
import { pageHidden } from "@/lib/cloud-power";
import type { CloudUsage } from "../../../electron/cloud-home.mjs";
import { boundedList, daozaiUsageItemSchema, truncateText, type DaozaiSnapshot } from "../../../shared/daozai";
import type { UsageAggregate } from "../../../shared/plugins/usage";
import type { PlanSpend } from "@/lib/plan-spend";

export type DaozaiUsageItem = DaozaiSnapshot["usage"]["items"][number];
export type UsageDomain = DaozaiSnapshot["usage"];
export type UsageSourceProjection = { id: "ledger" | "plan" | "cloud"; domain: UsageDomain; gaps: string[] };
type PlanWindow = { label: string; spend?: PlanSpend };
export type PlanUsageInput = { fetchedAt: string; providers: Array<{ name: string; ok: boolean; extra: PlanWindow[]; models?: Array<{ name: string; windows: PlanWindow[] }> }> };

function domain(items: DaozaiUsageItem[]): UsageDomain {
  return items.length ? { state: "ready", ...boundedList(items) } : { state: "empty", items: [] };
}

function item(input: DaozaiUsageItem): DaozaiUsageItem[] {
  const parsed = daozaiUsageItemSchema.safeParse(input);
  return parsed.success ? [parsed.data] : [];
}

export function projectMeteringUsage(groups: readonly UsageAggregate[], observedAt: string): UsageSourceProjection {
  const items: DaozaiUsageItem[] = [];
  const gaps: string[] = [];
  for (const group of groups) {
    const label = truncateText(`EACbot ledger · ${group.key}`, 120);
    for (const [unit, used] of Object.entries(group.quantities)) {
      if (unit === "tokens" || unit === "requests" || unit === "seconds") {
        const projected = item({ source: "usage", label: `${label} · ${unit}`, used, unit, observedAt });
        items.push(...projected);
        if (!projected.length) gaps.push("A ledger quantity is unavailable.");
      } else gaps.push(`Ledger unit ${unit} is not supported by the desktop protocol.`);
    }
    for (const cost of ["actual", "estimated"] as const) {
      for (const [currency, used] of Object.entries(group[cost])) {
        const projected = item({ source: "usage", label: `${label} · ${cost} ${currency}`, used, unit: "currency", currency, observedAt });
        items.push(...projected);
        if (!projected.length) gaps.push("A ledger charge is unavailable.");
      }
    }
    if (group.unknown > 0) gaps.push("Some ledger costs are unknown.");
  }
  const projected = domain(items);
  return { id: "ledger", domain: gaps.length && !items.length ? { state: "unsupported", items: [], message: "Ledger units or costs are unavailable." } : projected, gaps };
}

export function projectPlanUsage(report: PlanUsageInput): UsageSourceProjection {
  const items: DaozaiUsageItem[] = [];
  const gaps: string[] = [];
  for (const provider of report.providers) {
    if (!provider.ok) { gaps.push("A plan provider is unavailable."); continue; }
    const windows = [
      ...provider.extra.map((window) => ({ ...window, name: provider.name })),
      ...(provider.models ?? []).flatMap((model) => model.windows.map((window) => ({ ...window, name: `${provider.name} · ${model.name}` }))),
    ];
    for (const window of windows) {
      const spend = window.spend;
      if (!spend || !Number.isSafeInteger(spend.exponent) || spend.exponent < 0 || spend.exponent > 6) continue;
      items.push(...item({ source: "usage", label: truncateText(`Plan · ${window.name} · ${window.label}`, 160),
        used: spend.usedMinor / 10 ** spend.exponent, limit: spend.limitMinor / 10 ** spend.exponent,
        unit: "currency", currency: spend.currency, observedAt: report.fetchedAt }));
    }
    gaps.push("Percentage-only plan windows have no protocol unit and cannot be projected as requests or tokens.");
  }
  return { id: "plan", domain: items.length ? domain(items) : { state: "unsupported", items: [], message: "No plan allowance with a supported unit is available." }, gaps };
}

export function projectCloudUsage(usage: CloudUsage | null, observedAt: string): UsageSourceProjection {
  if (!usage) return { id: "cloud", domain: { state: "unsupported", items: [] }, gaps: ["Cloud usage is unavailable."] };
  const items: DaozaiUsageItem[] = [];
  for (const meter of usage.meters) {
    if (meter.kind !== "computerHours") continue;
    items.push(...item({ source: "usage", label: "Cloud computer", used: meter.used * 3600,
      limit: meter.max * 3600, unit: "seconds", observedAt }));
  }
  return { id: "cloud", domain: items.length ? domain(items) : { state: "unsupported", items: [] }, gaps: [] };
}

function failed(id: UsageSourceProjection["id"], error: unknown): UsageSourceProjection {
  const status = typeof error === "object" && error !== null && typeof (error as { status?: unknown }).status === "number"
    ? (error as { status: number }).status
    : undefined;
  if ([401, 403].includes(status ?? 0)) return { id, domain: { state: "forbidden", items: [] }, gaps: [] };
  if (status === 404) return { id, domain: { state: "unsupported", items: [] }, gaps: [] };
  return { id, domain: { state: "error", items: [], error: { code: "desktop_unavailable", message: "Usage could not be loaded." } }, gaps: [] };
}

export async function loadUsageSources(signal?: AbortSignal): Promise<UsageSourceProjection[]> {
  signal?.throwIfAborted();
  if (pageHidden()) return ["ledger", "plan", "cloud"].map((id) => ({ id: id as UsageSourceProjection["id"], domain: { state: "loading", items: [] }, gaps: [] }));
  const observedAt = new Date().toISOString();
  const to = observedAt.slice(0, 10);
  const from = new Date(Date.parse(observedAt) - 29 * 86400000).toISOString().slice(0, 10);
  const bridge = typeof window === "undefined" || window.ogb?.remoteClient?.active === true ? undefined : window.ogb?.cloudPlan;
  const sources = await Promise.all([
    api<{ groups: UsageAggregate[] }>(`/api/usage/metering?from=${from}&to=${to}&groupBy=kind`, { background: true, signal })
      .then((report) => projectMeteringUsage(report.groups, observedAt)).catch((error: unknown) => failed("ledger", error)),
    api<PlanUsageInput>("/api/plan-usage", { background: true, signal })
      .then(projectPlanUsage).catch((error: unknown) => failed("plan", error)),
    bridge ? bridge.state().then((snapshot) => projectCloudUsage(snapshot.status === "paid" ? snapshot.usage ?? null : null, observedAt)).catch((error: unknown) => failed("cloud", error))
      : Promise.resolve(projectCloudUsage(null, observedAt)),
  ]);
  signal?.throwIfAborted();
  return sources;
}

export async function loadUsageProjection(signal?: AbortSignal): Promise<UsageDomain> {
  const sources = await loadUsageSources(signal);
  const items = sources.flatMap((source) => source.domain.items);
  if (items.length) {
    const incomplete = sources.some((source) => !["ready", "empty"].includes(source.domain.state) || source.gaps.length > 0);
    return incomplete ? { state: "stale", ...boundedList(items), message: "Some usage sources or units are unavailable." } : domain(items);
  }
  return sources.find((source) => source.domain.state === "error")?.domain
    ?? sources.find((source) => source.domain.state === "forbidden")?.domain
    ?? sources.find((source) => source.domain.state === "loading")?.domain
    ?? sources.find((source) => source.domain.state === "unsupported")?.domain
    ?? { state: "empty", items: [] };
}
