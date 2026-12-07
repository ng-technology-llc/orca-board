import { expect, it } from "vitest";
import { parseStopFailureStdin } from "./role-stop-failure-hook.ts";
import {
  buildRoleHandoffSummary,
  detectAgyLogQuotaExhausted,
  inspectRoleTranscriptText,
} from "./role-transcript-inspector.ts";

it("deduplicates Claude Code assistant usage rows by message.id and detects wake IDs", () => {
  const jsonl = [
    JSON.stringify({ type: "user", message: { content: "Start work [wake:wake:abc12345]" } }),
    JSON.stringify({
      type: "assistant",
      message: {
        id: "msg_01", model: "claude-opus-5-5", content: [{ type: "thinking", thinking: "plan" }],
        usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 200, output_tokens: 30 },
      },
    }),
    JSON.stringify({
      type: "assistant",
      message: {
        id: "msg_01", model: "claude-opus-5-5", content: [{ type: "text", text: "Done first step." }],
        usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 200, output_tokens: 30 },
      },
    }),
    JSON.stringify({
      type: "assistant",
      message: {
        id: "msg_02", model: "claude-opus-5-5", content: [{ type: "text", text: "Second turn." }],
        usage: { input_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 100, output_tokens: 20 },
      },
    }),
  ].join("\n");

  const inspected = inspectRoleTranscriptText("claude_code", jsonl);
  expect(inspected.observedModel).toBe("claude-opus-5-5");
  expect(inspected.usage).toEqual({
    inputTokens: 140, cacheCreationInputTokens: 50, cacheReadInputTokens: 300,
    outputTokens: 50, assistantTurnCount: 2,
  });
  expect(inspected.seenWakeIds).toContain("wake:abc12345");
});

it("extracts actual agy model slug and token counts from PLANNER_RESPONSE rows", () => {
  const jsonl = [
    JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>run wake:def67890</USER_REQUEST>" }),
    JSON.stringify({
      type: "PLANNER_RESPONSE", model: "gemini-4-neon-high", content: "Implemented module",
      input_tokens: 300, cache_read_tokens: 500, output_tokens: 572,
    }),
  ].join("\n");

  const inspected = inspectRoleTranscriptText("agy", jsonl);
  expect(inspected.observedModel).toBe("gemini-4-neon-high");
  expect(inspected.usage).toEqual({
    inputTokens: 300, cacheCreationInputTokens: 0, cacheReadInputTokens: 500,
    outputTokens: 572, assistantTurnCount: 1,
  });
  expect(inspected.seenWakeIds).toContain("wake:def67890");
});

it("detects terminal agy log quota exhaustion while ignoring transient retry lines", () => {
  const retryOnly = [
    "WARN attempt 1 failed: RESOURCE_EXHAUSTED, retrying in 2s",
    "WARN attempt 2 failed: Individual quota reached, retrying in 4s",
  ].join("\n");
  expect(detectAgyLogQuotaExhausted(retryOnly)).toBe(false);

  const terminal = [
    retryOnly,
    "ERROR agent executor error: Individual quota reached for model. Resets in 2h15m",
  ].join("\n");
  expect(detectAgyLogQuotaExhausted(terminal)).toBe(true);
});

it("parses Claude StopFailure stdin for rate_limit vs non-quota errors", async () => {
  const rateLimited = await parseStopFailureStdin(
    JSON.stringify({ error: "rate_limit", error_details: "429 Too Many Requests" }),
    "2026-12-07T15:00:00.000Z",
  );
  expect(rateLimited?.isQuotaExhausted).toBe(true);

  const serverErr = await parseStopFailureStdin(
    JSON.stringify({ error: "server_error" }),
    "2026-12-07T15:00:00.000Z",
  );
  expect(serverErr?.isQuotaExhausted).toBe(false);
});

it("builds scrubbed handoff summaries from issue context and recent conversation turns", () => {
  const transcript = [
    JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>Work on /home/alice/repo/src/a.ts</USER_REQUEST>" }),
    JSON.stringify({ type: "PLANNER_RESPONSE", model: "gemini-4-neon-high", content: "Updated file and passed 12 tests." }),
  ].join("\n");
  const summary = buildRoleHandoffSummary({
    role: "worker", reason: "quota_failover", issueNumber: 110,
    planSummary: "Implement role runtime under /home/alice/repo",
    progressNote: "Completed adapter layer",
    previousProvider: "agy", previousTranscriptText: transcript, homeDir: "/home/alice",
  });
  expect(summary).toContain("[ORCA HANDOFF] role=worker reason=quota_failover issue=#110");
  expect(summary).toContain("Completed adapter layer");
  expect(summary).toContain("Updated file and passed 12 tests.");
  expect(summary).not.toContain("/home/alice");
});
