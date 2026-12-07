import { lstat, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { ConversationBlockSchema, parseJson } from "@orca-board/contract";
import { z } from "zod";
import {
  makeBlockId,
  normalizeIsoTimestamp,
  truncateConversationText,
} from "./block-sanitizer.ts";
import {
  extractTextFromClaudeContent,
  parseClaudeAssistantArray,
  parseClaudeUserArray,
  parseClaudeUserString,
} from "./claude-reader-blocks.ts";
import type {
  OutputSourceRef,
  ParseLineContext,
  ParsedLineEffect,
  ProviderConversationReader,
} from "./conversation-types.ts";
import type { FileSliceReaderPort } from "./local-file-slice-reader.ts";
import { scrubHomePaths } from "./path-scrubber.ts";

const IGNORED_CLAUDE_TYPES: ReadonlySet<string> = new Set([
  "attachment",
  "mode",
  "permission-mode",
  "session-owner",
  "last-prompt",
  "agent-name",
  "pr-link",
  "tools-used",
  "cost-state",
  "queue-operation",
  "file-history-snapshot",
  "file-history-delta",
  "derived-from",
  "continued-in",
  "bridge-session",
  "api-request",
  "api-request-blob",
  "api-request-shape",
  "data-flow-records",
  "progress",
  "summary",
]);

const LooseRecordSchema = z.object({
  type: z.string().min(1),
  subtype: z.string().optional(),
  timestamp: z.unknown().optional(),
  isMeta: z.boolean().optional(),
  isSidechain: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  isApiErrorMessage: z.boolean().optional(),
  title: z.string().optional(),
  content: z.unknown().optional(),
  summary: z.string().optional(),
  message: z.record(z.string(), z.unknown()).optional(),
});

type ClaudeLooseRecord = z.infer<typeof LooseRecordSchema>;

function parseClaudeSystemRecord(
  rec: ClaudeLooseRecord,
  timestamp: string | null,
  ctx: ParseLineContext,
): readonly ParsedLineEffect[] {
  if (rec.subtype !== "compact_boundary") {
    return [{ kind: "ignore" }];
  }
  const summaryRaw =
    typeof rec.content === "string" ? rec.content : (rec.summary ?? null);
  const summary =
    summaryRaw !== null
      ? scrubHomePaths(summaryRaw, ctx.homeDir).slice(0, 4000)
      : null;
  return [{
    kind: "append",
    block: ConversationBlockSchema.parse({
      kind: "divider",
      id: makeBlockId("cl_div", ctx.byteOffset, 0),
      sessionId: ctx.sessionId,
      timestamp,
      reason: "compacted",
      summary,
      previousSessionId: null,
    }),
  }];
}

function parseClaudeUserRecord(
  rec: ClaudeLooseRecord,
  timestamp: string | null,
  ctx: ParseLineContext,
): readonly ParsedLineEffect[] {
  const content = rec.message?.["content"] ?? rec.content;
  if (rec.isCompactSummary === true) {
    const text = extractTextFromClaudeContent(content);
    return [{
      kind: "append",
      block: ConversationBlockSchema.parse({
        kind: "divider",
        id: makeBlockId("cl_cmp", ctx.byteOffset, 0),
        sessionId: ctx.sessionId,
        timestamp,
        reason: "compacted",
        summary: text.length > 0 ? scrubHomePaths(text, ctx.homeDir).slice(0, 4000) : null,
        previousSessionId: null,
      }),
    }];
  }
  if (typeof content === "string") {
    return parseClaudeUserString(content, timestamp, ctx);
  }
  if (Array.isArray(content)) {
    return parseClaudeUserArray(content, timestamp, ctx);
  }
  return [{ kind: "unreadable" }];
}

function parseClaudeAssistantRecord(
  rec: ClaudeLooseRecord,
  timestamp: string | null,
  ctx: ParseLineContext,
): readonly ParsedLineEffect[] {
  const content = rec.message?.["content"];
  if (Array.isArray(content)) {
    return parseClaudeAssistantArray(content, rec.isApiErrorMessage === true, timestamp, ctx);
  }
  if (typeof content === "string" && content.length > 0) {
    const truncated = truncateConversationText(content, ctx);
    return [{
      kind: "append",
      block: ConversationBlockSchema.parse({
        kind: "assistant_reply",
        id: makeBlockId("cl_a", ctx.byteOffset, 0),
        sessionId: ctx.sessionId,
        timestamp,
        text: truncated.preview,
        isError: rec.isApiErrorMessage === true,
        truncated: truncated.truncated,
        outputId: truncated.outputId,
      }),
    }];
  }
  return [{ kind: "unreadable" }];
}

function parseClaudeRecord(
  rec: ClaudeLooseRecord,
  ctx: ParseLineContext,
): readonly ParsedLineEffect[] {
  if (rec.isMeta === true || rec.isSidechain === true || IGNORED_CLAUDE_TYPES.has(rec.type)) {
    return [{ kind: "ignore" }];
  }
  if (rec.type === "ai-title" && rec.title !== undefined && rec.title.trim().length > 0) {
    return [{ kind: "title", title: scrubHomePaths(rec.title.trim(), ctx.homeDir).slice(0, 200) }];
  }
  const timestamp = normalizeIsoTimestamp(rec.timestamp);
  if (rec.type === "system") return parseClaudeSystemRecord(rec, timestamp, ctx);
  if (rec.type === "user") return parseClaudeUserRecord(rec, timestamp, ctx);
  if (rec.type === "assistant") return parseClaudeAssistantRecord(rec, timestamp, ctx);
  return [{ kind: "unreadable" }];
}

async function resolveClaudeToolResultFile(
  ref: Extract<OutputSourceRef, { readonly kind: "claude_tool_result_file" }>,
  reader: FileSliceReaderPort,
  homeDir?: string,
): Promise<string | null> {
  try {
    const linkInfo = await lstat(ref.filePath);
    if (linkInfo.isSymbolicLink()) return null;
    const [realRoot, realFile] = await Promise.all([
      realpath(ref.allowedRootDir),
      realpath(ref.filePath),
    ]);
    const rel = relative(resolve(realRoot), resolve(realFile));
    if (rel.startsWith("..") || rel.includes("..")) return null;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
      return null;
    }
    throw err;
  }
  const slice = await reader.readRange(ref.filePath, 0, 2 * 1024 * 1024);
  return slice.exists ? scrubHomePaths(slice.bytes.toString("utf8"), homeDir) : null;
}

export function createClaudeConversationReader(): ProviderConversationReader {
  return {
    provider: "claude_code",
    parseLine(line: string, ctx: ParseLineContext): readonly ParsedLineEffect[] {
      const trimmed = line.trim();
      if (trimmed.length === 0) return [{ kind: "ignore" }];
      let parsed: ClaudeLooseRecord;
      try {
        parsed = parseJson(trimmed, LooseRecordSchema);
      } catch (err: unknown) {
        if (err instanceof Error) return [{ kind: "unreadable" }];
        throw err;
      }
      return parseClaudeRecord(parsed, ctx);
    },
    resolveFullOutput(
      ref: OutputSourceRef,
      reader: FileSliceReaderPort,
      homeDir?: string,
    ): Promise<string | null> {
      return ref.kind === "claude_tool_result_file"
        ? resolveClaudeToolResultFile(ref, reader, homeDir)
        : Promise.resolve(null);
    },
  };
}
