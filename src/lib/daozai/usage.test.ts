import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/state/api";
import { daozaiUsageItemSchema } from "../../../shared/daozai";
import type { UsageAggregate } from "../../../shared/plugins/usage";
import { loadUsageProjection, loadUsageSources, projectCloudUsage, projectMeteringUsage, projectPlanUsage } from "./usage";

const fixture = vi.hoisted(() => ({ api: vi.fn(), hidden: false }));
vi.mock("@/state/api", async (original) => ({ ...await original<typeof import("@/state/api")>(), api: fixture.api }));
vi.mock("@/lib/cloud-power", () => ({ pageHidden: () => fixture.hidden }));
const at = "2026-12-11T00:00:00Z";
const group = (patch: Partial<UsageAggregate> = {}): UsageAggregate => ({ key: "model", entries: 1, quantities: { tokens: 120, requests: 2 }, actual: { USD: 1, CNY: 7 }, estimated: { USD: 0.2 }, free: 0, unknown: 0, ...patch });

beforeEach(() => { fixture.api.mockReset(); fixture.hidden = false; vi.stubGlobal("window", {}); });
afterEach(() => vi.unstubAllGlobals());

describe("desktop usage sources", () => {
  it("keeps quantities, currencies and actual/estimated charges separate", () => {
    const result = projectMeteringUsage([group()], at);
    expect(result.domain.items.map((item) => [item.used, item.unit, item.currency])).toEqual([
      [120, "tokens", undefined], [2, "requests", undefined], [1, "currency", "USD"], [7, "currency", "CNY"], [0.2, "currency", "USD"],
    ]);
    for (const item of result.domain.items) expect(daozaiUsageItemSchema.safeParse(item).success).toBe(true);
    expect(result.domain.items.every((item) => item.observedAt === at)).toBe(true);
  });

  it("does not replace unknown costs or unsupported units with zero", () => {
    const result = projectMeteringUsage([group({ quantities: { characters: 300 }, actual: {}, estimated: {}, unknown: 1 })], at);
    expect(result.domain).toMatchObject({ state: "unsupported", items: [] });
    expect(result.gaps).toHaveLength(2);
    expect(projectCloudUsage(null, at).domain).toEqual({ state: "unsupported", items: [] });
  });

  it("projects only real plan spend, preserving the provider observation time and currency exponent", () => {
    const result = projectPlanUsage({ fetchedAt: at, providers: [{ name: "Provider", ok: true, extra: [
      { label: "Balance", spend: { usedMinor: 1234, limitMinor: 50000, currency: "USD", exponent: 2 } },
    ] }] });
    expect(result.domain.items[0]).toMatchObject({ used: 12.34, limit: 500, currency: "USD", unit: "currency", observedAt: at });
    expect(projectPlanUsage({ fetchedAt: at, providers: [{ name: "Provider", ok: true, extra: [] }] }).domain.state).toBe("unsupported");
  });

  it("converts cloud computer hours to seconds without adding plan or ledger charges", () => {
    const result = projectCloudUsage({ tier: "pro", resetsAt: 10000, upgrades: [], meters: [{ kind: "computerHours", used: 1.5, max: 12 }, { kind: "storage", used: 10, max: 100 }] }, at);
    expect(result.domain.items).toEqual([{ source: "usage", label: "Cloud computer", used: 5400, limit: 43200, unit: "seconds", observedAt: at }]);
  });

  it("sends no requests while the page is hidden", async () => {
    fixture.hidden = true;
    expect(await loadUsageProjection()).toEqual({ state: "loading", items: [] });
    expect(fixture.api).not.toHaveBeenCalled();
  });

  it("loads authorized sources on demand with background and abort semantics", async () => {
    const controller = new AbortController();
    fixture.api.mockImplementation((path: string) => path.startsWith("/api/usage/metering") ? Promise.resolve({ groups: [group()] }) : Promise.reject(new ApiError("forbidden", 403)));
    const sources = await loadUsageSources(controller.signal);
    expect(sources.find((source) => source.id === "plan")?.domain.state).toBe("forbidden");
    expect(fixture.api).toHaveBeenCalledTimes(2);
    for (const [, init] of fixture.api.mock.calls) expect(init).toEqual({ background: true, signal: controller.signal });
    const combined = await loadUsageProjection();
    expect(combined.state).toBe("stale");
    expect(combined.items).toHaveLength(5);
    controller.abort();
    await expect(loadUsageProjection(controller.signal)).rejects.toThrow();
  });
});
