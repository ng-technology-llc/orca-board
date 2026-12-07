import { parseJson, type AgentProvider } from "@orca-board/contract";
import { z } from "zod";
import { buildRoleHandoffSummary } from "./role-handoff-summary.ts";

export { buildRoleHandoffSummary };

interface RoleTokenUsageSummary {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
  readonly assistantTurnCount: number;
}

export interface RoleTranscriptInspection {
  readonly observedModel: string | null;
  readonly usage: RoleTokenUsageSummary;
  readonly seenWakeIds: readonly string[];
  readonly quotaExhaustedSignal: boolean;
}

const ClaudeUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative().optional(),
  cache_creation_input_tokens: z.number().int().nonnegative().optional(),
  cache_read_input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
});

const ClaudeLineSchema = z.object({
  type: z.string(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  content: z.unknown().optional(),
  message: z
    .object({
      id: z.string().min(1).optional(),
      model: z.string().min(1).optional(),
      usage: ClaudeUsageSchema.optional(),
      content: z.unknown().optional(),
    })
    .optional(),
});

const AgyLineSchema = z.object({
  type: z.string(),
  model: z.string().min(1).optional(),
  content: z.string().optional(),
  input_tokens: z.number().int().nonnegative().optional(),
  cache_read_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
});

const TextBlockSchema = z.object({ text: z.string() });

const WAKE_MARKER_RE = /(?:^|[^A-Za-z0-9_-])(wake:(?!wake:)[A-Za-z0-9_-]{4,64})/gu;
const AGY_RETRY_LINE_RE = /attempt\s+\d+\s+failed.*retrying/iu;
const AGY_QUOTA_TERMINAL_RE =
  /(?:agent executor error:.*Individual quota reached|RESOURCE_EXHAUSTED.*Resets in|Individual quota reached.*Resets in)/iu;

function extractTextFromUnknownContent(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (!Array.isArray(raw)) return "";
  const parts: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      parts.push(item);
      continue;
    }
    const parsed = TextBlockSchema.safeParse(item);
    if (parsed.success) {
      parts.push(parsed.data.text);
    }
  }
  return parts.join("\n");
}

function collectWakeIds(text: string, target: Set<string>): void {
  for (const match of text.matchAll(WAKE_MARKER_RE)) {
    const token = match[1];
    if (token !== undefined && token.length > 0) target.add(token);
  }
}

function parseLineQuietly<T>(trimmed: string, schema: z.ZodType<T>): T | null {
  try {
    return parseJson(trimmed, schema);
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

interface UsageBucket {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
}

interface ClaudeScanState {
  observedModel: string | null;
  fallbackCounter: number;
  readonly usageByMessageId: Map<string, UsageBucket>;
  readonly seenWakeIds: Set<string>;
}

function applyClaudeRecord(
  parsed: z.infer<typeof ClaudeLineSchema>,
  state: ClaudeScanState,
): void {
  if (parsed.isSidechain === true || parsed.isMeta === true) return;
  if (parsed.type === "user") {
    collectWakeIds(
      extractTextFromUnknownContent(parsed.message?.content ?? parsed.content),
      state.seenWakeIds,
    );
    return;
  }
  if (parsed.type !== "assistant" || parsed.message === undefined) return;
  if (state.observedModel === null && parsed.message.model !== undefined) {
    state.observedModel = parsed.message.model;
  }
  if (parsed.message.usage === undefined) return;
  // Spike #108: deduplicate Claude assistant rows by message.id to avoid 2-4x overcounting.
  const dedupKey = parsed.message.id ?? `anon-${String((state.fallbackCounter += 1))}`;
  state.usageByMessageId.set(dedupKey, {
    inputTokens: parsed.message.usage.input_tokens ?? 0,
    cacheCreationInputTokens: parsed.message.usage.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: parsed.message.usage.cache_read_input_tokens ?? 0,
    outputTokens: parsed.message.usage.output_tokens ?? 0,
  });
}

function sumUsageBuckets(buckets: Iterable<UsageBucket>, count: number): RoleTokenUsageSummary {
  let inputTokens = 0;
  let cacheCreationInputTokens = 0;
  let cacheReadInputTokens = 0;
  let outputTokens = 0;
  for (const bucket of buckets) {
    inputTokens += bucket.inputTokens;
    cacheCreationInputTokens += bucket.cacheCreationInputTokens;
    cacheReadInputTokens += bucket.cacheReadInputTokens;
    outputTokens += bucket.outputTokens;
  }
  return {
    inputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    outputTokens,
    assistantTurnCount: count,
  };
}

function inspectClaudeLines(rawText: string): RoleTranscriptInspection {
  const state: ClaudeScanState = {
    observedModel: null,
    fallbackCounter: 0,
    usageByMessageId: new Map(),
    seenWakeIds: new Set(),
  };
  for (const rawLine of rawText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const parsed = parseLineQuietly(trimmed, ClaudeLineSchema);
    if (parsed !== null) applyClaudeRecord(parsed, state);
  }
  return {
    observedModel: state.observedModel,
    usage: sumUsageBuckets(state.usageByMessageId.values(), state.usageByMessageId.size),
    seenWakeIds: [...state.seenWakeIds],
    quotaExhaustedSignal: false,
  };
}

interface AgyScanState {
  observedModel: string | null;
  inputTokens: number;
  cacheReadInputTokens: number;
  outputTokens: number;
  assistantTurnCount: number;
  quotaExhaustedSignal: boolean;
  readonly seenWakeIds: Set<string>;
}

function applyAgyRecord(
  parsed: z.infer<typeof AgyLineSchema>,
  state: AgyScanState,
): void {
  if (parsed.type === "USER_INPUT" && parsed.content !== undefined) {
    collectWakeIds(parsed.content, state.seenWakeIds);
    return;
  }
  if (parsed.type === "ERROR_MESSAGE" && parsed.content !== undefined) {
    if (AGY_QUOTA_TERMINAL_RE.test(parsed.content)) state.quotaExhaustedSignal = true;
    return;
  }
  if (parsed.type !== "PLANNER_RESPONSE") return;
  state.assistantTurnCount += 1;
  if (state.observedModel === null && parsed.model !== undefined) {
    state.observedModel = parsed.model;
  }
  state.inputTokens += parsed.input_tokens ?? 0;
  state.cacheReadInputTokens += parsed.cache_read_tokens ?? 0;
  state.outputTokens += parsed.output_tokens ?? 0;
}

function inspectAgyLines(rawText: string): RoleTranscriptInspection {
  const state: AgyScanState = {
    observedModel: null,
    inputTokens: 0,
    cacheReadInputTokens: 0,
    outputTokens: 0,
    assistantTurnCount: 0,
    quotaExhaustedSignal: false,
    seenWakeIds: new Set(),
  };
  for (const rawLine of rawText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const parsed = parseLineQuietly(trimmed, AgyLineSchema);
    if (parsed !== null) applyAgyRecord(parsed, state);
  }
  return {
    observedModel: state.observedModel,
    usage: {
      inputTokens: state.inputTokens,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: state.cacheReadInputTokens,
      outputTokens: state.outputTokens,
      assistantTurnCount: state.assistantTurnCount,
    },
    seenWakeIds: [...state.seenWakeIds],
    quotaExhaustedSignal: state.quotaExhaustedSignal,
  };
}

export function inspectRoleTranscriptText(
  provider: AgentProvider,
  rawText: string,
): RoleTranscriptInspection {
  if (provider === "claude_code") return inspectClaudeLines(rawText);
  if (provider === "agy") return inspectAgyLines(rawText);
  return {
    observedModel: null,
    usage: {
      inputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 0,
      assistantTurnCount: 0,
    },
    seenWakeIds: [],
    quotaExhaustedSignal: false,
  };
}

/**
 * Spike #108: match terminal agy quota errors while ignoring transient retry
 * lines ("attempt N failed ... retrying").
 */
export function detectAgyLogQuotaExhausted(logText: string): boolean {
  for (const line of logText.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || AGY_RETRY_LINE_RE.test(trimmed)) continue;
    if (AGY_QUOTA_TERMINAL_RE.test(trimmed)) return true;
  }
  return false;
}
