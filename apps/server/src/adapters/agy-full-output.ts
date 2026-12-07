import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import type { AgyFullField, OutputSourceRef } from "./conversation-types.ts";
import {
  DEFAULT_INCREMENTAL_READ_BYTES,
  scanWideLineForward,
  splitCompleteLinesFromBuffer,
} from "./jsonl-line-scanner.ts";
import type { FileSliceReaderPort } from "./local-file-slice-reader.ts";
import { scrubHomePaths } from "./path-scrubber.ts";

const AgyToolCallSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

export const AgyStepSchema = z.object({
  step_index: z.number().int().nonnegative().optional(),
  type: z.string().min(1),
  source: z.string().optional(),
  status: z.string().optional(),
  created_at: z.unknown().optional(),
  content: z.string().optional(),
  thinking: z.string().optional(),
  tool_calls: z.array(AgyToolCallSchema).optional(),
  truncated_fields: z.array(z.string()).optional(),
});

export type AgyStep = z.infer<typeof AgyStepSchema>;

const USER_REQUEST_TAG_RE = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/iu;
const STRIPPED_SYSTEM_TAGS_RE =
  /<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|EPHEMERAL_MESSAGE)[^>]*>[\s\S]*?<\/(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|EPHEMERAL_MESSAGE)>/giu;

export function stripAgyUserWrappers(rawContent: string): string {
  const match = USER_REQUEST_TAG_RE.exec(rawContent);
  if (match?.[1] !== undefined) {
    return match[1].trim();
  }
  return rawContent.replace(STRIPPED_SYSTEM_TAGS_RE, "").trim();
}

function extractAgyFullField(
  step: AgyStep,
  field: AgyFullField,
  toolCallIndex?: number,
): string | null {
  switch (field) {
    case "content":
      return step.type === "USER_INPUT"
        ? stripAgyUserWrappers(step.content ?? "")
        : (step.content ?? null);
    case "thinking":
      return step.thinking ?? null;
    case "tool_input": {
      const tc = step.tool_calls?.[toolCallIndex ?? 0];
      return tc !== undefined ? JSON.stringify(tc.args ?? tc.arguments ?? {}) : null;
    }
    case "diff_before":
    case "diff_after": {
      const tc = step.tool_calls?.[toolCallIndex ?? 0];
      if (tc === undefined) return null;
      const args = tc.args ?? tc.arguments ?? {};
      const val = args[field === "diff_before" ? "Target" : "Replacement"];
      return typeof val === "string" ? val : null;
    }
  }
}

function parseAgyStepQuietly(text: string): AgyStep | null {
  try {
    return parseJson(text, AgyStepSchema);
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

function findStepInLines(
  lines: readonly { readonly text: string; readonly oversized: boolean }[],
  targetStepIndex: number,
  field: AgyFullField,
  toolCallIndex: number | undefined,
): string | null {
  for (const line of lines) {
    if (line.oversized || line.text.trim().length === 0) continue;
    const parsed = parseAgyStepQuietly(line.text);
    if (parsed?.step_index === targetStepIndex) {
      return extractAgyFullField(parsed, field, toolCallIndex);
    }
  }
  return null;
}

export async function resolveAgyFullOutput(
  ref: Extract<OutputSourceRef, { readonly kind: "agy_full_line" }>,
  reader: FileSliceReaderPort,
  homeDir?: string,
): Promise<string | null> {
  const info = await reader.statFile(ref.fullFilePath);
  if (!info.exists || info.sizeBytes === 0) {
    return null;
  }
  const chunkSize = DEFAULT_INCREMENTAL_READ_BYTES;
  let offset = 0;
  while (offset < info.sizeBytes) {
    const slice = await reader.readRange(ref.fullFilePath, offset, chunkSize);
    if (!slice.exists || slice.bytes.length === 0) break;
    const split = splitCompleteLinesFromBuffer(slice.bytes, slice.offsetBytes);
    if (split.consumedBytes > 0) {
      const matched = findStepInLines(split.lines, ref.stepIndex, ref.field, ref.toolCallIndex);
      if (matched !== null) return scrubHomePaths(matched, homeDir);
      offset = slice.offsetBytes + split.consumedBytes;
      continue;
    }
    if (slice.offsetBytes + slice.bytes.length >= info.sizeBytes) break;
    const wide = await scanWideLineForward({
      reader, filePath: ref.fullFilePath, startOffset: slice.offsetBytes,
      initialBytes: slice.bytes, fileSizeBytes: info.sizeBytes, sliceBytes: chunkSize,
    });
    if (wide === null) break;
    const matched = findStepInLines([wide], ref.stepIndex, ref.field, ref.toolCallIndex);
    if (matched !== null) return scrubHomePaths(matched, homeDir);
    offset = wide.endOffset;
  }
  return null;
}
