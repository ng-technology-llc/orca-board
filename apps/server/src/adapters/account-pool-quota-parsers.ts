import {
  IsoTimestampSchema,
  ProviderQuotaPoolSchema,
  parseJson,
  type AccountQuotaSummary,
  type AccountUsageStatus,
  type PoolLimitNotice,
  type PoolLimitReason,
  type ProviderQuotaPool,
  type QuotaPoolKind,
  type QuotaProbeErrorCode,
  type QuotaProvider,
  type QuotaWindowUsage,
} from "@orca-board/contract";
import { z } from "zod";

const CswapWindowSchema = z.object({
  pct: z.number().min(0).max(100).nullable().optional(),
  resetsAt: z.string().nullable().optional(),
});

const CswapAccountRowSchema = z.object({
  number: z.number().int().min(1).max(10000),
  active: z.boolean().optional(),
  disabled: z.boolean().optional(),
  usageStatus: z.string().optional(),
  usage: z
    .object({
      fiveHour: CswapWindowSchema.nullable().optional(),
      sevenDay: CswapWindowSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  usableAt: z.string().nullable().optional(),
  usageAgeSeconds: z.number().int().nonnegative().nullable().optional(),
});

const CswapListJsonSchema = z.object({
  schemaVersion: z.literal(1),
  activeAccountNumber: z.number().int().min(1).max(10000).nullable().optional(),
  accounts: z.array(CswapAccountRowSchema),
});

const AgySwapWindowSchema = z.object({
  usedPct: z.number().min(0).max(100).nullable().optional(),
  resetsAt: z.string().nullable().optional(),
});

const AgySwapLimitSchema = z.object({
  until: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  firm: z.boolean().optional(),
});

const AgySwapAccountRowSchema = z.object({
  number: z.number().int().min(1).max(10000),
  active: z.boolean().optional(),
  disabled: z.boolean().optional(),
  quarantined: z.boolean().optional(),
  usageStatus: z.string().optional(),
  usage: z
    .object({
      "gemini-5h": AgySwapWindowSchema.nullable().optional(),
      "gemini-weekly": AgySwapWindowSchema.nullable().optional(),
      "3p-5h": AgySwapWindowSchema.nullable().optional(),
      "3p-weekly": AgySwapWindowSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  limitedPools: z
    .object({
      gemini: AgySwapLimitSchema.nullable().optional(),
      "3p": AgySwapLimitSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  usableAt: z.string().nullable().optional(),
  usageAgeSeconds: z.number().int().nonnegative().nullable().optional(),
});

const AgySwapListJsonSchema = z.object({
  schemaVersion: z.literal(1),
  activeAccountNumber: z.number().int().min(1).max(10000).nullable().optional(),
  accounts: z.array(AgySwapAccountRowSchema),
});

function sanitizeIso(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null || raw.trim().length === 0) return null;
  const parsed = IsoTimestampSchema.safeParse(raw.trim());
  return parsed.success ? parsed.data : null;
}

function normalizeUsageStatus(raw: string | undefined): AccountUsageStatus {
  const lower = (raw ?? "").trim().toLowerCase();
  if (lower === "ok" || lower === "ready" || lower === "available") return "ok";
  if (lower === "limited" || lower === "rate_limited" || lower === "cooldown") return "limited";
  if (lower === "exhausted" || lower === "depleted") return "exhausted";
  if (lower === "error" || lower === "failed") return "error";
  return "unavailable";
}

function normalizePoolLimitReason(raw: string | null | undefined): PoolLimitReason | null {
  if (raw === undefined || raw === null || raw.trim().length === 0) return null;
  const lower = raw.trim().toLowerCase();
  if (lower.includes("exhaust") || lower.includes("quota")) return "quota_exhausted";
  if (lower.includes("rate") || lower.includes("429")) return "rate_limited";
  if (lower.includes("cool")) return "cooldown_active";
  if (lower.includes("disabl")) return "account_disabled";
  if (lower.includes("quarantin")) return "account_quarantined";
  if (lower.includes("fallback") || lower.includes("blacklist")) return "model_fallback_blacklisted";
  return "unknown";
}

function clampPercent(raw: number | null | undefined): number | null {
  if (raw === undefined || raw === null || !Number.isFinite(raw)) return null;
  return Math.max(0, Math.min(100, raw));
}

function normalizeCswapAccount(
  row: z.infer<typeof CswapAccountRowSchema>,
  blacklistedSlots: ReadonlySet<number>,
): AccountQuotaSummary {
  const windows: QuotaWindowUsage[] = [];
  if (row.usage?.fiveHour !== undefined && row.usage.fiveHour !== null) {
    windows.push({
      pool: "claude_default",
      window: "five_hour",
      usedPercent: clampPercent(row.usage.fiveHour.pct),
      resetsAt: sanitizeIso(row.usage.fiveHour.resetsAt),
    });
  }
  if (row.usage?.sevenDay !== undefined && row.usage.sevenDay !== null) {
    windows.push({
      pool: "claude_default",
      window: "seven_day",
      usedPercent: clampPercent(row.usage.sevenDay.pct),
      resetsAt: sanitizeIso(row.usage.sevenDay.resetsAt),
    });
  }
  return {
    provider: "claude_code",
    accountSlot: row.number,
    active: row.active === true,
    disabled: row.disabled === true,
    quarantined: false,
    blacklistedForFallback: blacklistedSlots.has(row.number),
    usageStatus: normalizeUsageStatus(row.usageStatus),
    windows,
    limitedPools: [],
    usableAt: sanitizeIso(row.usableAt),
    usageAgeSeconds: row.usageAgeSeconds ?? null,
  };
}

function collectAgyWindows(
  usage: z.infer<typeof AgySwapAccountRowSchema>["usage"],
): QuotaWindowUsage[] {
  if (usage === undefined || usage === null) return [];
  const pairs: readonly [QuotaPoolKind, "five_hour" | "seven_day", z.infer<typeof AgySwapWindowSchema> | null | undefined][] = [
    ["agy_gemini", "five_hour", usage["gemini-5h"]],
    ["agy_gemini", "seven_day", usage["gemini-weekly"]],
    ["agy_third_party", "five_hour", usage["3p-5h"]],
    ["agy_third_party", "seven_day", usage["3p-weekly"]],
  ];
  const out: QuotaWindowUsage[] = [];
  for (const [pool, window, entry] of pairs) {
    if (entry !== undefined && entry !== null) {
      out.push({
        pool,
        window,
        usedPercent: clampPercent(entry.usedPct),
        resetsAt: sanitizeIso(entry.resetsAt),
      });
    }
  }
  return out;
}

function collectAgyLimitedPools(
  limited: z.infer<typeof AgySwapAccountRowSchema>["limitedPools"],
): PoolLimitNotice[] {
  if (limited === undefined || limited === null) return [];
  const out: PoolLimitNotice[] = [];
  if (limited.gemini !== undefined && limited.gemini !== null) {
    out.push({
      pool: "agy_gemini",
      limitedUntil: sanitizeIso(limited.gemini.until),
      reason: normalizePoolLimitReason(limited.gemini.reason),
      firm: limited.gemini.firm === true,
    });
  }
  if (limited["3p"] !== undefined && limited["3p"] !== null) {
    out.push({
      pool: "agy_third_party",
      limitedUntil: sanitizeIso(limited["3p"].until),
      reason: normalizePoolLimitReason(limited["3p"].reason),
      firm: limited["3p"].firm === true,
    });
  }
  return out;
}

function normalizeAgySwapAccount(
  row: z.infer<typeof AgySwapAccountRowSchema>,
  blacklistedSlots: ReadonlySet<number>,
): AccountQuotaSummary {
  return {
    provider: "agy",
    accountSlot: row.number,
    active: row.active === true,
    disabled: row.disabled === true,
    quarantined: row.quarantined === true,
    blacklistedForFallback: blacklistedSlots.has(row.number),
    usageStatus: normalizeUsageStatus(row.usageStatus),
    windows: collectAgyWindows(row.usage),
    limitedPools: collectAgyLimitedPools(row.limitedPools),
    usableAt: sanitizeIso(row.usableAt),
    usageAgeSeconds: row.usageAgeSeconds ?? null,
  };
}

export function buildQuotaProbeFailurePool(
  provider: QuotaProvider,
  configured: boolean,
  checkedAt: string | null,
  probeError: QuotaProbeErrorCode | null,
): ProviderQuotaPool {
  return ProviderQuotaPoolSchema.parse({
    provider,
    configured,
    activeAccountSlot: null,
    checkedAt,
    accounts: [],
    probeError,
  });
}

function resolveActiveSlot(
  explicitActive: number | null | undefined,
  accounts: readonly AccountQuotaSummary[],
): number | null {
  if (explicitActive !== undefined && explicitActive !== null) {
    return accounts.some((a) => a.accountSlot === explicitActive) ? explicitActive : null;
  }
  return accounts.find((a) => a.active)?.accountSlot ?? null;
}

function buildNormalizedPool(
  provider: QuotaProvider,
  explicitActive: number | null | undefined,
  accounts: readonly AccountQuotaSummary[],
  checkedAtIso: string,
): ProviderQuotaPool {
  return ProviderQuotaPoolSchema.parse({
    provider,
    configured: true,
    activeAccountSlot: resolveActiveSlot(explicitActive, accounts),
    checkedAt: checkedAtIso,
    accounts,
    probeError: null,
  });
}

export function parseProviderQuotaJson(params: {
  readonly provider: QuotaProvider;
  readonly rawStdout: string;
  readonly checkedAtIso: string;
  readonly blacklistedSlots: ReadonlySet<number>;
}): ProviderQuotaPool {
  const trimmed = params.rawStdout.trim();
  if (trimmed.length === 0) {
    return buildQuotaProbeFailurePool(params.provider, true, params.checkedAtIso, "invalid_json");
  }
  let rawObj: unknown;
  try {
    rawObj = parseJson(trimmed, z.unknown());
  } catch (err: unknown) {
    if (err instanceof Error) {
      return buildQuotaProbeFailurePool(params.provider, true, params.checkedAtIso, "invalid_json");
    }
    throw err;
  }
  if (params.provider === "claude_code") {
    const parsed = CswapListJsonSchema.safeParse(rawObj);
    if (!parsed.success) {
      return buildQuotaProbeFailurePool(params.provider, true, params.checkedAtIso, "schema_mismatch");
    }
    const accounts = parsed.data.accounts.map((row) =>
      normalizeCswapAccount(row, params.blacklistedSlots),
    );
    return buildNormalizedPool(params.provider, parsed.data.activeAccountNumber, accounts, params.checkedAtIso);
  }
  if (params.provider === "agy") {
    const parsed = AgySwapListJsonSchema.safeParse(rawObj);
    if (!parsed.success) {
      return buildQuotaProbeFailurePool(params.provider, true, params.checkedAtIso, "schema_mismatch");
    }
    const accounts = parsed.data.accounts.map((row) =>
      normalizeAgySwapAccount(row, params.blacklistedSlots),
    );
    return buildNormalizedPool(params.provider, parsed.data.activeAccountNumber, accounts, params.checkedAtIso);
  }
  return buildQuotaProbeFailurePool(params.provider, true, params.checkedAtIso, "usage_unavailable");
}
