import { resolve } from "node:path";
import {
  DEFAULT_OWNER_QUOTE_DAYS,
  OwnerQuoteCacheError,
  checkTextAgainstOwnerQuoteCache,
  getErrorCode,
  resolveDefaultOwnerQuoteCacheDir,
  resolveDefaultOwnerQuoteExcludeFile,
  resolveDefaultOwnerQuoteRoots,
  updateOwnerQuoteCache,
} from "@orca-board/leak-scan";
import { readStreamToBuffer } from "../scan/types.ts";
import { runCliIfMain } from "../../quality/check-shared.ts";
import { sanitizeOwnerQuoteCodeToken } from "./owner-quote-pass.ts";

type Subcommand = "update" | "check";

const ISO_8601_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/iu;
const POSITIVE_INT_RE = /^[1-9][0-9]*$/u;
const DAY_MS = 86_400_000;

interface ParsedCliArgs {
  readonly subcommand: Subcommand;
  readonly roots: readonly string[];
  readonly cacheDir: string | undefined;
  readonly days: number;
  readonly nowMs: number | undefined;
  readonly excludeFile: string | undefined;
}

class CliUsageError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "CliUsageError";
    this.reason = reason;
  }
}

function readNextFlagValue(
  argv: readonly string[],
  index: number,
  reason: string,
): string {
  const value = argv[index + 1];
  if (value === undefined || value.length === 0) {
    throw new CliUsageError(reason);
  }
  return value;
}

function readOptionValue(
  argv: readonly string[],
  index: number,
  flag: string,
  reason: string,
): { readonly value: string; readonly consumed: number } | null {
  const arg = argv[index] ?? "";
  if (arg === flag) {
    return { value: readNextFlagValue(argv, index, reason), consumed: 2 };
  }
  const prefix = `${flag}=`;
  if (arg.startsWith(prefix)) {
    const value = arg.slice(prefix.length);
    if (value.length === 0) throw new CliUsageError(reason);
    return { value, consumed: 1 };
  }
  return null;
}

function parsePositiveDays(raw: string): number {
  if (!POSITIVE_INT_RE.test(raw)) {
    throw new CliUsageError("invalid_days");
  }
  const days = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(days) || days < 1 || !Number.isSafeInteger(days * DAY_MS)) {
    throw new CliUsageError("invalid_days");
  }
  return days;
}

function parseIsoNowMs(raw: string): number {
  const trimmed = raw.trim();
  if (!ISO_8601_RE.test(trimmed)) {
    throw new CliUsageError("invalid_now");
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new CliUsageError("invalid_now");
  }
  return parsed;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const rawSub = argv[0];
  if (rawSub !== "update" && rawSub !== "check") {
    throw new CliUsageError("unknown_subcommand");
  }
  const roots: string[] = [];
  let cacheDir: string | undefined;
  let days = DEFAULT_OWNER_QUOTE_DAYS;
  let nowMs: number | undefined;
  let excludeFile: string | undefined;
  let i = 1;
  while (i < argv.length) {
    const rootOpt = readOptionValue(argv, i, "--roots", "missing_roots_value");
    if (rootOpt !== null) {
      roots.push(rootOpt.value);
      i += rootOpt.consumed;
      continue;
    }
    const cacheOpt = readOptionValue(argv, i, "--cache-dir", "missing_cache_dir_value");
    if (cacheOpt !== null) {
      cacheDir = cacheOpt.value;
      i += cacheOpt.consumed;
      continue;
    }
    const daysOpt = readOptionValue(argv, i, "--days", "missing_days_value");
    if (daysOpt !== null) {
      days = parsePositiveDays(daysOpt.value);
      i += daysOpt.consumed;
      continue;
    }
    const nowOpt = readOptionValue(argv, i, "--now", "missing_now_value");
    if (nowOpt !== null) {
      nowMs = parseIsoNowMs(nowOpt.value);
      i += nowOpt.consumed;
      continue;
    }
    const excludeOpt = readOptionValue(argv, i, "--exclude-file", "missing_exclude_file_value");
    if (excludeOpt !== null) {
      excludeFile = excludeOpt.value;
      i += excludeOpt.consumed;
      continue;
    }
    throw new CliUsageError("unknown_option");
  }
  return { subcommand: rawSub, roots, cacheDir, days, nowMs, excludeFile };
}

/**
 * Formats an error into a fixed, path-free and quote-free diagnostic line
 * suitable for stderr (acceptance criterion 6).
 */
function formatSafeErrorLine(err: unknown): string {
  if (err instanceof CliUsageError) {
    return `owner-quote: ${err.reason}\n`;
  }
  if (err instanceof OwnerQuoteCacheError) {
    const detail = sanitizeOwnerQuoteCodeToken(err.fsCode ?? undefined);
    return detail !== null
      ? `owner-quote: ${err.code} (${detail})\n`
      : `owner-quote: ${err.code}\n`;
  }
  const fsCode = sanitizeOwnerQuoteCodeToken(getErrorCode(err));
  if (fsCode !== null) {
    return `owner-quote: io_error (${fsCode})\n`;
  }
  return "owner-quote: internal_error\n";
}

function resolveCliLocations(
  parsed: ParsedCliArgs,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): { readonly roots: readonly string[]; readonly cacheDir: string; readonly excludeFile: string } {
  return {
    roots: parsed.roots.length > 0 ? parsed.roots.map((dir) => resolve(cwd, dir)) : resolveDefaultOwnerQuoteRoots(env),
    cacheDir: parsed.cacheDir !== undefined ? resolve(cwd, parsed.cacheDir) : resolveDefaultOwnerQuoteCacheDir(env),
    excludeFile: parsed.excludeFile !== undefined ? resolve(cwd, parsed.excludeFile) : resolveDefaultOwnerQuoteExcludeFile(env),
  };
}

export async function runOwnerQuoteCli(params: {
  readonly argv: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly readStdin?: () => Promise<Buffer>;
  readonly writeStdout?: (text: string) => void;
  readonly writeStderr?: (text: string) => void;
}): Promise<number> {
  const cwd = params.cwd ?? process.cwd();
  const env = params.env ?? process.env;
  const writeStdout = params.writeStdout ?? ((t: string) => process.stdout.write(t));
  const writeStderr = params.writeStderr ?? ((t: string) => process.stderr.write(t));
  const readStdin = params.readStdin ?? (() => readStreamToBuffer(process.stdin));

  try {
    const parsed = parseCliArgs(params.argv);
    const { roots, cacheDir, excludeFile } = resolveCliLocations(parsed, cwd, env);
    if (parsed.subcommand === "update") {
      const result = updateOwnerQuoteCache({ roots, cacheDir, excludeFile });
      writeStdout(`${JSON.stringify({ files: result.files, bytesRead: result.bytesRead, ms: result.ms })}\n`);
      return 0;
    }

    const text = (await readStdin()).toString("utf8");
    const result = checkTextAgainstOwnerQuoteCache({
      roots,
      cacheDir,
      excludeFile,
      days: parsed.days,
      ...(parsed.nowMs !== undefined ? { nowMs: parsed.nowMs } : {}),
      text,
    });
    writeStdout(
      `${JSON.stringify({
        matched: result.matched,
        mode: result.mode,
        scoreUnits: result.scoreUnits,
        ms: result.ms,
      })}\n`,
    );
    return result.matched ? 1 : 0;
  } catch (err: unknown) {
    writeStderr(formatSafeErrorLine(err));
    return 2;
  }
}

runCliIfMain(import.meta.url, "owner-quote", async () => {
  process.exitCode = await runOwnerQuoteCli({ argv: process.argv.slice(2) });
});
