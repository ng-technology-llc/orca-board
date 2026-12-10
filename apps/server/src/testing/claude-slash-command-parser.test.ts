import { ConversationSessionIdSchema, OutputRefIdSchema } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { createClaudeConversationReader } from "../adapters/claude-reader.ts";
import { applyJsonlLinesToState, createBlockStreamState } from "../service/conversation-parser.ts";
import { ConversationOutputStore } from "../service/conversation-output-store.ts";

const SESSION_ID = ConversationSessionIdSchema.parse("sess-slash-unit");
const AGENT_ID = "m1:t1";

function userLine(content: unknown, extra?: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ type: "user", timestamp: "2026-12-10T08:00:01.000Z", ...extra, message: { role: "user", content } });
}

function assistantToolUseLine(id: string, skill: string): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-10T08:00:03.000Z",
    message: { role: "assistant", content: [{ type: "tool_use", id, name: "Skill", input: { skill } }] },
  });
}

function toSlices(lines: readonly string[], startOffset = 0) {
  let offset = startOffset;
  return lines.map((text) => {
    const start = offset;
    const end = start + Buffer.byteLength(`${text}\n`, "utf8");
    offset = end;
    return { text, startOffset: start, endOffset: end, oversized: false };
  });
}

describe("Claude slash command and skill-load parsing", () => {
  it("attaches loadedSkill only when skill-load isMeta immediately follows a slash command", () => {
    const reader = createClaudeConversationReader();
    const state = createBlockStreamState();
    const outputStore = new ConversationOutputStore();

    const slices1 = toSlices([userLine("<command-message>grilling</command-message>\n<command-name>/grilling</command-name>")]);
    const res1 = applyJsonlLinesToState({
      lines: slices1, state, reader, agentId: AGENT_ID, sessionId: SESSION_ID,
      filePath: "/tmp/s.jsonl", fullFilePath: null, outputStore, deliveryMatcher: null, nowMs: 1000,
    });
    expect(res1.appended).toHaveLength(1);
    expect(res1.appended[0]).toMatchObject({ kind: "owner_message", text: "/grilling" });

    const nextLines = [
      userLine([{ type: "text", text: "Base directory for this skill: /home/example/.claude/skills/grilling\n\nSECRET_BODY" }], { isMeta: true }),
      assistantToolUseLine("tu_1", "other"),
      userLine([{ type: "tool_result", tool_use_id: "tu_1", content: "Launching skill: other" }]),
      userLine("Base directory for this skill: /home/example/.claude/skills/other\n\nSECRET_OTHER", { isMeta: true }),
      userLine("plain message"),
      userLine("Base directory for this skill: /home/example/.claude/skills/orphan\n\nSECRET_ORPHAN", { isMeta: true }),
    ];
    const res2 = applyJsonlLinesToState({
      lines: toSlices(nextLines, slices1[0]?.endOffset ?? 0),
      state, reader, agentId: AGENT_ID, sessionId: SESSION_ID,
      filePath: "/tmp/s.jsonl", fullFilePath: null, outputStore, deliveryMatcher: null, nowMs: 2000,
    });
    expect(res2.updated).toHaveLength(1);
    expect(res2.updated[0]).toMatchObject({ kind: "owner_message", text: "/grilling", loadedSkill: "grilling" });
    expect(state.blocks.filter((b) => b.kind === "owner_message")).toEqual([
      expect.objectContaining({ text: "/grilling", loadedSkill: "grilling" }),
      expect.objectContaining({ text: "plain message" }),
    ]);
    expect(state.blocks[2]).not.toHaveProperty("loadedSkill");
  });

  it("ignores sidechain isMeta skill-load records", () => {
    const reader = createClaudeConversationReader();
    const res = reader.parseLine(
      userLine("Base directory for this skill: /home/example/.claude/skills/grilling", { isMeta: true, isSidechain: true }),
      { sessionId: SESSION_ID, byteOffset: 0, filePath: "/tmp/s.jsonl", fullFilePath: null, registerOutput: () => OutputRefIdSchema.parse("out-1") },
    );
    expect(res).toEqual([{ kind: "ignore" }]);
  });
});
