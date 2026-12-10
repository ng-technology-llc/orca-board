import { describe, expect, it } from "vitest";
import { extractOwnerMessagesFromConversation } from "./owner-quote-conversation.ts";

describe("extractOwnerMessagesFromConversation", () => {
  it("extracts owner messages from Claude Code transcripts and ignores non-owner entries", () => {
    const lines = [
      JSON.stringify({ type: "user", message: { role: "user", content: "  first prompt  " } }),
      "{broken json line",
      JSON.stringify({ type: "user", isMeta: true, message: { content: "meta ignored" } }),
      JSON.stringify({ type: "user", isSidechain: true, message: { content: "sidechain ignored" } }),
      JSON.stringify({ type: "user", isCompactSummary: true, message: { content: "summary ignored" } }),
      JSON.stringify({ type: "user", content: "top-level fallback content" }),
      JSON.stringify({
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "t1", content: "ignored tool output" },
            { type: "text", text: "<command-name>/status</command-name>" },
            { type: "text", text: "<system-reminder>ignored</system-reminder>part one" },
            { type: "text", text: "part two" },
          ],
        },
      }),
    ].join("\n");

    expect(extractOwnerMessagesFromConversation("claude_code", lines)).toEqual([
      "first prompt",
      "top-level fallback content",
      "part one\npart two",
    ]);
  });

  it("extracts owner messages from agy transcripts and skips invalid lines and non-user steps", () => {
    const lines = [
      JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>ship the fix</USER_REQUEST>" }),
      "not json",
      JSON.stringify({ type: "PLANNER_RESPONSE", content: "working on it" }),
      JSON.stringify({ type: "USER_INPUT", content: "<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>" }),
      JSON.stringify({ type: "USER_INPUT", content: "  plain follow-up  " }),
    ].join("\n");

    expect(extractOwnerMessagesFromConversation("agy", lines)).toEqual([
      "ship the fix",
      "plain follow-up",
    ]);
  });
});
