export function usageLimit(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(usageLimit);
  if (value && typeof value === "object") {
    const detail = value as Record<string, unknown>;
    return [detail.code, detail.type, detail.codexErrorInfo, detail.message].some(usageLimit);
  }
  return typeof value === "string" && /usage[ _-]?limit|rate[ _-]?limit|quota[ _-]?exceeded|insufficient_quota|hit your limit/i.test(value);
}
