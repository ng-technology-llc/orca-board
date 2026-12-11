import { describe, expect, it } from "vitest";
import {
  extractConversationLineDetails,
  extractOwnerMessagesFromConversation,
  isRoleMarkerOwnerMessage,
} from "./owner-quote-conversation.ts";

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

describe("paired <hc> wrapper handling in owner-quote-conversation", () => {
  it("strips paired <hc ...>...</hc> wrappers while keeping outside text and unclosed <hc> tags", () => {
    const claudeLines = [
      JSON.stringify({ type: "user", message: { role: "user", content: '<hc from="t3 lead">relayed only</hc>' } }),
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: 'before<hc from="t7" reach="a > b">inner <hc from="t8">nested</hc> tail</hc>after',
        },
      }),
      JSON.stringify({ type: "user", message: { role: "user", content: '<hc from="t9">unclosed relayed' } }),
      JSON.stringify({ type: "user", message: { role: "user", content: "<hcx>not hc</hcx> and </hc> stray" } }),
      JSON.stringify({
        type: "user",
        message: { role: "user", content: '<hc from="t10">outer unclosed <hc from="t11">paired inner</hc> kept tail' },
      }),
    ].join("\n");

    expect(extractOwnerMessagesFromConversation("claude_code", claudeLines)).toEqual([
      "before after",
      '<hc from="t9">unclosed relayed',
      "<hcx>not hc</hcx> and </hc> stray",
      '<hc from="t10">outer unclosed  kept tail',
    ]);

    const agyLines = [
      JSON.stringify({
        type: "USER_INPUT",
        content: '<USER_REQUEST>\n<hc from="t3 lead">\nrelayed agy\n</hc>\n</USER_REQUEST>',
      }),
      JSON.stringify({
        type: "USER_INPUT",
        content: '<USER_REQUEST>owner before\n<hc from="t4">hidden</hc>\nowner after</USER_REQUEST>',
      }),
    ].join("\n");

    expect(extractOwnerMessagesFromConversation("agy", agyLines)).toEqual([
      "owner before\n\nowner after",
    ]);
  });

  it("preserves rawOwnerMessage for role-marker detection even when paired <hc> strips the entire text", () => {
    const line = JSON.stringify({
      type: "user",
      message: { role: "user", content: '<hc from="t1" reach="a > b">[orca-board:role] worker\ntask body\n</hc>' },
    });
    const details = extractConversationLineDetails("claude_code", line);
    expect(details?.ownerMessage).toBeNull();
    expect(details?.rawOwnerMessage).not.toBeNull();
    expect(isRoleMarkerOwnerMessage(details?.rawOwnerMessage ?? "")).toBe(true);
    expect(isRoleMarkerOwnerMessage('plain prefix <hc from="t1">[orca-board:role] worker</hc>')).toBe(false);
  });
});
