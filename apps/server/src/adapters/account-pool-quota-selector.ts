import type {
  AccountQuotaSummary,
  ProviderQuotaPool,
  QuotaPoolKind,
  QuotaProvider,
} from "@orca-board/contract";

export function resolveQuotaPoolKindForModel(
  provider: QuotaProvider,
  model: string,
): QuotaPoolKind {
  if (provider === "claude_code") return "claude_default";
  const lower = model.trim().toLowerCase();
  if (lower.includes("gemini")) return "agy_gemini";
  return "agy_third_party";
}

function isAccountBlockedForPool(
  account: AccountQuotaSummary,
  targetPool: QuotaPoolKind,
  nowMs: number,
): boolean {
  if (account.disabled || account.quarantined || account.blacklistedForFallback) {
    return true;
  }
  if (account.usageStatus === "exhausted" || account.usageStatus === "error") {
    return true;
  }
  if (account.usableAt !== null && Date.parse(account.usableAt) > nowMs) {
    return true;
  }
  for (const notice of account.limitedPools) {
    if (notice.pool !== targetPool) continue;
    if (notice.limitedUntil === null || Date.parse(notice.limitedUntil) > nowMs) {
      return true;
    }
  }
  return false;
}

function computeRemainingQuotaScore(
  account: AccountQuotaSummary,
  targetPool: QuotaPoolKind,
): number {
  const relevant = account.windows.filter(
    (w) => w.pool === targetPool && w.usedPercent !== null,
  );
  if (relevant.length === 0) {
    return account.usageStatus === "ok" ? 50 : 10;
  }
  let minRemaining = 100;
  for (const win of relevant) {
    if (win.usedPercent !== null) {
      const remaining = 100 - win.usedPercent;
      if (remaining < minRemaining) minRemaining = remaining;
    }
  }
  return minRemaining;
}

export function selectBestAccountSlot(params: {
  readonly pool: ProviderQuotaPool;
  readonly model: string;
  readonly blacklistedSlots?: ReadonlySet<number>;
  readonly excludedSlots?: ReadonlySet<number>;
  readonly nowMs: number;
}): number | null {
  const targetPool = resolveQuotaPoolKindForModel(params.pool.provider, params.model);
  const candidates: { readonly slot: number; readonly score: number }[] = [];
  for (const account of params.pool.accounts) {
    if (params.blacklistedSlots?.has(account.accountSlot) === true) continue;
    if (params.excludedSlots?.has(account.accountSlot) === true) continue;
    if (isAccountBlockedForPool(account, targetPool, params.nowMs)) continue;
    const score = computeRemainingQuotaScore(account, targetPool);
    if (score <= 0) continue;
    candidates.push({ slot: account.accountSlot, score });
  }
  candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.slot - b.slot));
  return candidates[0]?.slot ?? null;
}

export function expandLaunchCommandTemplate(
  template: readonly string[],
  accountSlot: number | null,
  extraArgs: readonly string[],
): readonly string[] {
  const slotText = accountSlot !== null ? String(accountSlot) : null;
  const expanded: string[] = [];
  for (const token of template) {
    if (token.includes("{slot}")) {
      if (slotText !== null) {
        expanded.push(token.replaceAll("{slot}", slotText));
      }
      continue;
    }
    expanded.push(token);
  }
  return [...expanded, ...extraArgs];
}
