import { z } from "zod";
import { IsoTimestampSchema } from "../shared/identifiers.ts";
import { AccountSlotSchema } from "../shared/collaboration-identifiers.ts";

export const QUOTA_PROVIDERS = ["claude_code", "agy", "codex"] as const;
export const QuotaProviderSchema = z.enum(QUOTA_PROVIDERS);
export type QuotaProvider = z.infer<typeof QuotaProviderSchema>;

export const QUOTA_POOL_KINDS = [
  "claude_default",
  "agy_gemini",
  "agy_third_party",
] as const;
export const QuotaPoolKindSchema = z.enum(QUOTA_POOL_KINDS);
export type QuotaPoolKind = z.infer<typeof QuotaPoolKindSchema>;

export const QUOTA_WINDOW_KINDS = ["five_hour", "seven_day"] as const;
export const QuotaWindowKindSchema = z.enum(QUOTA_WINDOW_KINDS);
export type QuotaWindowKind = z.infer<typeof QuotaWindowKindSchema>;

export const ACCOUNT_USAGE_STATUSES = [
  "ok",
  "limited",
  "exhausted",
  "unavailable",
  "error",
] as const;
export const AccountUsageStatusSchema = z.enum(ACCOUNT_USAGE_STATUSES);
export type AccountUsageStatus = z.infer<typeof AccountUsageStatusSchema>;

/**
 * Controlled reason codes for limited quota pools (ADR 0012 & ADR 0018):
 * never carries raw CLI stderr, emails, tokens, or filesystem paths.
 */
export const POOL_LIMIT_REASONS = [
  "quota_exhausted",
  "rate_limited",
  "cooldown_active",
  "account_disabled",
  "account_quarantined",
  "model_fallback_blacklisted",
  "unknown",
] as const;
export const PoolLimitReasonSchema = z.enum(POOL_LIMIT_REASONS);
export type PoolLimitReason = z.infer<typeof PoolLimitReasonSchema>;

/**
 * Controlled probe failure codes for external quota commands (ADR 0012 & ADR 0018):
 * rendered via bilingual dictionary; never exposes raw CLI stderr or credentials.
 */
export const QUOTA_PROBE_ERROR_CODES = [
  "command_not_found",
  "command_failed",
  "timeout",
  "invalid_json",
  "schema_mismatch",
  "auth_expired",
  "usage_unavailable",
] as const;
export const QuotaProbeErrorCodeSchema = z.enum(QUOTA_PROBE_ERROR_CODES);
export type QuotaProbeErrorCode = z.infer<typeof QuotaProbeErrorCodeSchema>;

export const QuotaWindowUsageSchema = z.strictObject({
  pool: QuotaPoolKindSchema,
  window: QuotaWindowKindSchema,
  usedPercent: z.number().min(0).max(100).nullable(),
  resetsAt: IsoTimestampSchema.nullable(),
});
export type QuotaWindowUsage = z.infer<typeof QuotaWindowUsageSchema>;

export const PoolLimitNoticeSchema = z.strictObject({
  pool: QuotaPoolKindSchema,
  limitedUntil: IsoTimestampSchema.nullable(),
  reason: PoolLimitReasonSchema.nullable(),
  firm: z.boolean(),
});
export type PoolLimitNotice = z.infer<typeof PoolLimitNoticeSchema>;

export const AccountQuotaSummarySchema = z
  .strictObject({
    provider: QuotaProviderSchema,
    accountSlot: AccountSlotSchema,
    active: z.boolean(),
    disabled: z.boolean(),
    quarantined: z.boolean(),
    blacklistedForFallback: z.boolean(),
    usageStatus: AccountUsageStatusSchema,
    windows: z.array(QuotaWindowUsageSchema).max(12),
    limitedPools: z.array(PoolLimitNoticeSchema).max(6),
    usableAt: IsoTimestampSchema.nullable(),
    usageAgeSeconds: z.number().int().nonnegative().nullable(),
  })
  .superRefine((account, ctx) => {
    const seenWindowKeys = new Set<string>();
    for (let i = 0; i < account.windows.length; i += 1) {
      const win = account.windows[i];
      if (win === undefined) {
        continue;
      }
      const key = `${win.pool}:${win.window}`;
      if (seenWindowKeys.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["windows", i],
          message: "duplicate (pool, window) entry in account quota windows",
        });
      }
      seenWindowKeys.add(key);
    }
  });
export type AccountQuotaSummary = z.infer<typeof AccountQuotaSummarySchema>;

export const ProviderQuotaPoolSchema = z
  .strictObject({
    provider: QuotaProviderSchema,
    configured: z.boolean(),
    activeAccountSlot: AccountSlotSchema.nullable(),
    checkedAt: IsoTimestampSchema.nullable(),
    accounts: z.array(AccountQuotaSummarySchema).max(200),
    probeError: QuotaProbeErrorCodeSchema.nullable(),
  })
  .superRefine((pool, ctx) => {
    const seenSlots = new Set<number>();
    for (let i = 0; i < pool.accounts.length; i += 1) {
      const acc = pool.accounts[i];
      if (acc === undefined) {
        continue;
      }
      if (acc.provider !== pool.provider) {
        ctx.addIssue({
          code: "custom",
          path: ["accounts", i, "provider"],
          message: "account provider must match enclosing provider pool",
        });
      }
      if (seenSlots.has(acc.accountSlot)) {
        ctx.addIssue({
          code: "custom",
          path: ["accounts", i, "accountSlot"],
          message: "duplicate accountSlot within provider pool",
        });
      }
      seenSlots.add(acc.accountSlot);
    }
    if (
      pool.activeAccountSlot !== null &&
      pool.accounts.length > 0 &&
      !seenSlots.has(pool.activeAccountSlot)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["activeAccountSlot"],
        message: "activeAccountSlot must exist in accounts when accounts are listed",
      });
    }
  });
export type ProviderQuotaPool = z.infer<typeof ProviderQuotaPoolSchema>;

export const ListQuotaInputSchema = z.strictObject({
  provider: QuotaProviderSchema.optional(),
  refresh: z.boolean().optional(),
});
export type ListQuotaInput = z.infer<typeof ListQuotaInputSchema>;

export const ListQuotaOutputSchema = z
  .strictObject({
    serverTime: IsoTimestampSchema,
    providers: z.array(ProviderQuotaPoolSchema).max(10),
  })
  .superRefine((output, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < output.providers.length; i += 1) {
      const item = output.providers[i];
      if (item === undefined) {
        continue;
      }
      if (seen.has(item.provider)) {
        ctx.addIssue({
          code: "custom",
          path: ["providers", i, "provider"],
          message: "duplicate provider entry in quota list",
        });
      }
      seen.add(item.provider);
    }
  });
export type ListQuotaOutput = z.infer<typeof ListQuotaOutputSchema>;
