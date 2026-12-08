import { expect, it } from "vitest";
import {
  computeEffectiveTokens,
  mergeRoleTokenBreakdown,
  scanIncrementalConversationTokens,
} from "./token-ledger.ts";

it("deduplicates Claude message.id across incremental slices and applies 5% cache-read discount", () => {
  const line1 = JSON.stringify({
    type: "assistant",
    message: { id: "msg_1", usage: { input_tokens: 1000, cache_read_input_tokens: 20000, output_tokens: 500 } },
  });
  const line1Dup = JSON.stringify({
    type: "assistant",
    message: { id: "msg_1", usage: { input_tokens: 1000, cache_read_input_tokens: 20000, output_tokens: 500 } },
  });
  const first = scanIncrementalConversationTokens({
    provider: "claude_code",
    rawText: `${line1}\n${line1Dup}\n`,
    cursor: null,
    cacheReadWeightBps: 500,
  });
  expect(first.delta.inputTokens).toBe(1000);
  expect(first.delta.cacheReadInputTokens).toBe(20000);
  expect(first.delta.outputTokens).toBe(500);
  expect(first.delta.effectiveTokens).toBe(2500);

  const line2 = JSON.stringify({
    type: "assistant",
    message: { id: "msg_2", usage: { input_tokens: 400, output_tokens: 100 } },
  });
  const second = scanIncrementalConversationTokens({
    provider: "claude_code",
    rawText: `${line1}\n${line1Dup}\n${line1Dup}\n${line2}\n`,
    cursor: {
      workGroupId: "m1:wg-1",
      agentId: "m2:a1",
      role: "verifier",
      byteOffset: first.nextByteOffset,
      seenMessageIds: first.nextSeenMessageIds,
      lastRawLength: first.nextRawLength,
      updatedAt: "2026-12-07T17:00:00Z",
    },
    cacheReadWeightBps: 500,
  });
  expect(second.delta.inputTokens).toBe(400);
  expect(second.delta.outputTokens).toBe(100);
  expect(second.delta.effectiveTokens).toBe(500);
});

it("estimates tokens from byte length when usage fields are absent and merges per-role breakdowns", () => {
  const scan = scanIncrementalConversationTokens({
    provider: "agy",
    rawText: JSON.stringify({ type: "PLANNER_RESPONSE", content: "hello world response text" }),
    cursor: null,
  });
  expect(scan.delta.estimatedTokens).toBeGreaterThan(0);
  expect(scan.delta.effectiveTokens).toBe(scan.delta.estimatedTokens);
  expect(
    computeEffectiveTokens({
      inputTokens: 100, cacheCreationInputTokens: 50, cacheReadInputTokens: 1000, outputTokens: 20, estimatedTokens: 0,
    }),
  ).toBe(220);

  const merged = mergeRoleTokenBreakdown([], "worker", scan.delta);
  const mergedAgain = mergeRoleTokenBreakdown(merged, "worker", scan.delta);
  expect(mergedAgain).toHaveLength(1);
  expect(mergedAgain[0]?.effectiveTokens).toBe(scan.delta.effectiveTokens * 2);
});
