export function usageLimit(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(usageLimit);
  if (value && typeof value === "object") {
    const detail = value as Record<string, unknown>;
    return [detail.code, detail.type, detail.codexErrorInfo, detail.message].some(usageLimit);
  }
  return typeof value === "string" && /usage[ _-]?limit|rate[ _-]?limit|quota[ _-]?exceeded|insufficient_quota|hit your limit/i.test(value);
}

/** Only absolute provider deadlines count. Never derive a retry time from assistant text. */
export function quotaDeadline(value: unknown): number | undefined {
  if (!value || typeof value !== "object") return;
  const detail = value as Record<string, unknown>;
  for (const key of ["resetsAt", "resetAt", "resets_at", "reset_at"]) {
    const raw = detail[key];
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(raw) ? Date.parse(raw) : NaN;
    const at = n < 1e12 ? n * 1000 : n;
    if (Number.isSafeInteger(at) && at > 0 && at < 8640000000000000 - 60000) return at;
  }
  return quotaDeadline(detail.error) ?? quotaDeadline(detail.codexErrorInfo) ?? quotaDeadline(detail.rate_limit_info);
}
