import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import {
  DEFAULT_INCREMENTAL_READ_BYTES,
  scanWideLineForward,
  splitCompleteLinesFromBuffer,
  type JsonlLineSlice,
} from "../jsonl-line-scanner.ts";
import type { FileSliceReaderPort } from "../local-file-slice-reader.ts";

export interface ReadTranscriptDeltaArgs {
  readonly workGroupId: string;
  readonly roleInstanceId: string;
  readonly filePath: string;
}

export interface ReadTranscriptDeltaResult {
  readonly byteOffset: number;
  readonly syncNeeded: boolean;
  readonly parseErrorCount: number;
  readonly usageIncomplete: boolean;
  readonly transcriptUnreadableCount: number;
}

export interface TaskAccountingInstanceSummary {
  readonly roleInstanceId: string;
  readonly byteOffset: number;
  readonly totalTokens: number;
}

export interface TaskAccountingSummary {
  readonly workGroupId: string;
  readonly totalTokens: number;
  readonly ownerInterventions: number;
  readonly elapsedMs: number;
  readonly reworkRounds: number;
  readonly postMergeIssues: number;
  readonly transcriptUnreadableCount: number;
  readonly usageIncomplete: boolean;
  readonly instances: readonly TaskAccountingInstanceSummary[];
}

export interface RecordTaskAccountingCountsDelta {
  readonly ownerInterventions?: number;
  readonly elapsedMs?: number;
  readonly reworkRounds?: number;
}

const TranscriptUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
  cache_creation_input_tokens: z.number().int().nonnegative().optional(),
  cache_read_input_tokens: z.number().int().nonnegative().optional(),
  cache_read_tokens: z.number().int().nonnegative().optional(),
});

const TranscriptLineSchema = z.object({
  type: z.string().optional(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
  cache_creation_input_tokens: z.number().int().nonnegative().optional(),
  cache_read_input_tokens: z.number().int().nonnegative().optional(),
  cache_read_tokens: z.number().int().nonnegative().optional(),
  message: z
    .object({
      id: z.string().min(1).optional(),
      usage: TranscriptUsageSchema.optional(),
    })
    .optional(),
});

export interface DeltaUsageTotals {
  readonly input: number;
  readonly output: number;
  readonly cacheCreation: number;
  readonly cacheRead: number;
  readonly total: number;
  readonly parseErrorCount: number;
}

export type FileDeltaReadOutcome =
  | { readonly unreadable: true }
  | {
      readonly unreadable: false;
      readonly nextOffset: number;
      readonly syncNeeded: boolean;
      readonly lines: readonly JsonlLineSlice[];
    };

interface ExtractedUsage {
  readonly messageId: string | null;
  readonly input: number;
  readonly output: number;
  readonly cacheCreation: number;
  readonly cacheRead: number;
}

function isUnreadableFileError(err: unknown): boolean {
  if (!(err instanceof Error) || !("code" in err)) {
    return false;
  }
  return (
    err.code === "ENOENT" ||
    err.code === "ENOTDIR" ||
    err.code === "EACCES" ||
    err.code === "EPERM" ||
    err.code === "EISDIR" ||
    err.code === "ELOOP"
  );
}

function parseTranscriptLine(trimmed: string): z.infer<typeof TranscriptLineSchema> | null {
  try {
    return parseJson(trimmed, TranscriptLineSchema);
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

function extractLineUsage(parsed: z.infer<typeof TranscriptLineSchema>): ExtractedUsage | null {
  if (parsed.isSidechain === true || parsed.isMeta === true) {
    return null;
  }
  const msgUsage = parsed.message?.usage;
  if (msgUsage !== undefined) {
    return {
      messageId: parsed.message?.id ?? null,
      input: msgUsage.input_tokens ?? 0,
      output: msgUsage.output_tokens ?? 0,
      cacheCreation: msgUsage.cache_creation_input_tokens ?? 0,
      cacheRead: msgUsage.cache_read_input_tokens ?? msgUsage.cache_read_tokens ?? 0,
    };
  }
  if (parsed.type === "PLANNER_RESPONSE") {
    return {
      messageId: null,
      input: parsed.input_tokens ?? 0,
      output: parsed.output_tokens ?? 0,
      cacheCreation: parsed.cache_creation_input_tokens ?? 0,
      cacheRead: parsed.cache_read_tokens ?? parsed.cache_read_input_tokens ?? 0,
    };
  }
  return null;
}

export function accumulateLinesUsage(
  lines: readonly JsonlLineSlice[],
  seenIds: Set<string>,
): DeltaUsageTotals {
  let input = 0;
  let output = 0;
  let cacheCreation = 0;
  let cacheRead = 0;
  let parseErrorCount = 0;

  for (const slice of lines) {
    if (slice.oversized) {
      parseErrorCount += 1;
      continue;
    }
    const trimmed = slice.text.trim();
    if (trimmed.length === 0) continue;
    const parsed = parseTranscriptLine(trimmed);
    if (parsed === null) {
      parseErrorCount += 1;
      continue;
    }
    const usage = extractLineUsage(parsed);
    if (usage === null) continue;
    if (usage.messageId !== null) {
      if (seenIds.has(usage.messageId)) continue;
      seenIds.add(usage.messageId);
    }
    input += usage.input;
    output += usage.output;
    cacheCreation += usage.cacheCreation;
    cacheRead += usage.cacheRead;
  }

  return {
    input,
    output,
    cacheCreation,
    cacheRead,
    total: input + output + cacheCreation + cacheRead,
    parseErrorCount,
  };
}

export async function readFileDeltaSlice(
  reader: FileSliceReaderPort,
  filePath: string,
  startOffset: number,
): Promise<FileDeltaReadOutcome> {
  if (filePath.trim().length === 0) {
    return { unreadable: true };
  }
  try {
    const info = await reader.statFile(filePath);
    if (!info.exists) return { unreadable: true };
    if (startOffset >= info.sizeBytes) {
      return { unreadable: false, nextOffset: startOffset, syncNeeded: false, lines: [] };
    }
    const range = await reader.readRange(filePath, startOffset, DEFAULT_INCREMENTAL_READ_BYTES);
    if (!range.exists) return { unreadable: true };
    const split = splitCompleteLinesFromBuffer(range.bytes, range.offsetBytes);
    if (split.consumedBytes === 0 && range.offsetBytes + range.bytes.length < range.sizeBytes) {
      const wide = await scanWideLineForward({
        reader,
        filePath,
        startOffset: range.offsetBytes,
        initialBytes: range.bytes,
        fileSizeBytes: range.sizeBytes,
        sliceBytes: DEFAULT_INCREMENTAL_READ_BYTES,
      });
      if (wide === null) {
        return { unreadable: false, nextOffset: range.offsetBytes, syncNeeded: false, lines: [] };
      }
      return {
        unreadable: false,
        nextOffset: wide.endOffset,
        syncNeeded: wide.endOffset < range.sizeBytes,
        lines: [wide],
      };
    }
    return {
      unreadable: false,
      nextOffset: range.offsetBytes + split.consumedBytes,
      syncNeeded: range.offsetBytes + range.bytes.length < range.sizeBytes,
      lines: split.lines,
    };
  } catch (err: unknown) {
    if (isUnreadableFileError(err)) return { unreadable: true };
    throw err;
  }
}
