import { parseJson, type AgentProvider, type RoleKind, type RoleTokenUsageBreakdown } from "@orca-board/contract";
import { z } from "zod";
import { inspectRoleTranscriptText } from "../../../adapters/role-transcript-inspector.ts";
import type { StoredTokenCursor } from "../../../adapters/sqlite-task-accounting.ts";

const DEFAULT_CACHE_READ_WEIGHT_BPS = 500;
const MAX_STORED_SEEN_IDS = 4096;

const ClaudeIncrementalLineSchema = z.object({
  type: z.string(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  message: z.object({
    id: z.string().min(1).optional(),
    usage: z.object({
      input_tokens: z.number().int().nonnegative().optional(),
      cache_creation_input_tokens: z.number().int().nonnegative().optional(),
      cache_read_input_tokens: z.number().int().nonnegative().optional(),
      output_tokens: z.number().int().nonnegative().optional(),
    }).optional(),
  }).optional(),
});

export interface TokenUsageDelta {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
  readonly effectiveTokens: number;
  readonly estimatedTokens: number;
}

export interface IncrementalTokenScanResult {
  readonly delta: TokenUsageDelta;
  readonly nextByteOffset: number;
  readonly nextSeenMessageIds: readonly string[];
  readonly nextRawLength: number;
}

export function computeEffectiveTokens(params: {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
  readonly estimatedTokens: number;
  readonly cacheReadWeightBps?: number;
}): number {
  const weightBps = params.cacheReadWeightBps ?? DEFAULT_CACHE_READ_WEIGHT_BPS;
  const discountedCacheRead = Math.round((params.cacheReadInputTokens * weightBps) / 10_000);
  return (
    params.inputTokens +
    params.cacheCreationInputTokens +
    discountedCacheRead +
    params.outputTokens +
    params.estimatedTokens
  );
}

function parseLineQuietly<T>(line: string, schema: z.ZodType<T>): T | null {
  try {
    return parseJson(line, schema);
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

function scanClaudeNewSegment(
  segment: string,
  prevSeenIds: readonly string[],
): {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
  readonly nextSeenIds: readonly string[];
} {
  const seen = new Set(prevSeenIds);
  const newBuckets = new Map<
    string,
    { readonly input: number; readonly cacheCreate: number; readonly cacheRead: number; readonly output: number }
  >();
  let anonIdx = 0;

  for (const rawLine of segment.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const parsed = parseLineQuietly(trimmed, ClaudeIncrementalLineSchema);
    if (parsed === null || parsed.isSidechain === true || parsed.isMeta === true) continue;
    if (parsed.type !== "assistant" || parsed.message?.usage === undefined) continue;
    const msgId = parsed.message.id;
    if (msgId !== undefined && seen.has(msgId)) continue;
    const key = msgId ?? `anon:${String((anonIdx += 1))}`;
    newBuckets.set(key, {
      input: parsed.message.usage.input_tokens ?? 0,
      cacheCreate: parsed.message.usage.cache_creation_input_tokens ?? 0,
      cacheRead: parsed.message.usage.cache_read_input_tokens ?? 0,
      output: parsed.message.usage.output_tokens ?? 0,
    });
  }

  let inputTokens = 0;
  let cacheCreationInputTokens = 0;
  let cacheReadInputTokens = 0;
  let outputTokens = 0;
  for (const [key, b] of newBuckets) {
    if (!key.startsWith("anon:")) seen.add(key);
    inputTokens += b.input;
    cacheCreationInputTokens += b.cacheCreate;
    cacheReadInputTokens += b.cacheRead;
    outputTokens += b.output;
  }
  const allSeen = [...seen];
  return {
    inputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    outputTokens,
    nextSeenIds: allSeen.length > MAX_STORED_SEEN_IDS ? allSeen.slice(-MAX_STORED_SEEN_IDS) : allSeen,
  };
}

function extractSegmentUsage(
  provider: AgentProvider,
  segment: string,
  prevSeen: readonly string[],
): {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
  readonly nextSeenMessageIds: readonly string[];
} {
  if (provider === "claude_code") {
    const claude = scanClaudeNewSegment(segment, prevSeen);
    return {
      inputTokens: claude.inputTokens,
      cacheCreationInputTokens: claude.cacheCreationInputTokens,
      cacheReadInputTokens: claude.cacheReadInputTokens,
      outputTokens: claude.outputTokens,
      nextSeenMessageIds: claude.nextSeenIds,
    };
  }
  const inspected = inspectRoleTranscriptText(provider, segment);
  return {
    inputTokens: inspected.usage.inputTokens,
    cacheCreationInputTokens: inspected.usage.cacheCreationInputTokens,
    cacheReadInputTokens: inspected.usage.cacheReadInputTokens,
    outputTokens: inspected.usage.outputTokens,
    nextSeenMessageIds: prevSeen,
  };
}

/**
 * Reads only newly appended bytes from a conversation file snapshot using the
 * persisted cursor, deduplicating Claude message IDs and estimating fallback
 * tokens when usage fields are absent (ADR 0020 & spike #108).
 */
export function scanIncrementalConversationTokens(params: {
  readonly provider: AgentProvider;
  readonly rawText: string;
  readonly cursor: StoredTokenCursor | null;
  readonly cacheReadWeightBps?: number;
}): IncrementalTokenScanResult {
  const prevOffset = params.cursor?.byteOffset ?? 0;
  const prevSeen = params.cursor?.seenMessageIds ?? [];
  const totalLen = params.rawText.length;
  const segment = params.rawText.slice(totalLen < prevOffset ? 0 : prevOffset);
  if (segment.trim().length === 0) {
    return {
      delta: {
        inputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0,
        outputTokens: 0, effectiveTokens: 0, estimatedTokens: 0,
      },
      nextByteOffset: totalLen,
      nextSeenMessageIds: prevSeen,
      nextRawLength: totalLen,
    };
  }

  const raw = extractSegmentUsage(params.provider, segment, prevSeen);
  const hasStructured =
    raw.inputTokens + raw.cacheCreationInputTokens + raw.cacheReadInputTokens + raw.outputTokens > 0;
  const estimatedTokens = hasStructured ? 0 : Math.ceil(Buffer.byteLength(segment, "utf8") / 4);
  const effectiveTokens = computeEffectiveTokens({
    inputTokens: raw.inputTokens,
    cacheCreationInputTokens: raw.cacheCreationInputTokens,
    cacheReadInputTokens: raw.cacheReadInputTokens,
    outputTokens: raw.outputTokens,
    estimatedTokens,
    ...(params.cacheReadWeightBps !== undefined ? { cacheReadWeightBps: params.cacheReadWeightBps } : {}),
  });
  return {
    delta: {
      inputTokens: raw.inputTokens,
      cacheCreationInputTokens: raw.cacheCreationInputTokens,
      cacheReadInputTokens: raw.cacheReadInputTokens,
      outputTokens: raw.outputTokens,
      effectiveTokens,
      estimatedTokens,
    },
    nextByteOffset: totalLen,
    nextSeenMessageIds: raw.nextSeenMessageIds,
    nextRawLength: totalLen,
  };
}

export function mergeRoleTokenBreakdown(
  existing: readonly RoleTokenUsageBreakdown[],
  role: RoleKind,
  delta: TokenUsageDelta,
): readonly RoleTokenUsageBreakdown[] {
  const byRole = new Map<RoleKind, RoleTokenUsageBreakdown>();
  for (const item of existing) byRole.set(item.role, item);
  const prev = byRole.get(role) ?? {
    role, inputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0,
    outputTokens: 0, effectiveTokens: 0, estimatedTokens: 0,
  };
  byRole.set(role, {
    role,
    inputTokens: prev.inputTokens + delta.inputTokens,
    cacheCreationInputTokens: prev.cacheCreationInputTokens + delta.cacheCreationInputTokens,
    cacheReadInputTokens: prev.cacheReadInputTokens + delta.cacheReadInputTokens,
    outputTokens: prev.outputTokens + delta.outputTokens,
    effectiveTokens: prev.effectiveTokens + delta.effectiveTokens,
    estimatedTokens: prev.estimatedTokens + delta.estimatedTokens,
  });
  return [...byRole.values()].sort((a, b) => a.role.localeCompare(b.role));
}
