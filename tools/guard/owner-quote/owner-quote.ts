import { resolve } from "node:path";
import {
  OwnerQuoteCacheError,
  checkTextAgainstOwnerQuoteCache,
  getErrorCode,
  resolveDefaultOwnerQuoteCacheDir,
  resolveDefaultOwnerQuoteRoots,
  updateOwnerQuoteCache,
} from "@orca-board/leak-scan";
import { readStreamToBuffer } from "../scan/types.ts";
import { runCliIfMain } from "../../quality/check-shared.ts";

type Subcommand = "update" | "check";

interface ParsedCliArgs {
  readonly subcommand: Subcommand;
  readonly roots: readonly string[];
  readonly cacheDir: string | undefined;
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

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const rawSub = argv[0];
  if (rawSub !== "update" && rawSub !== "check") {
    throw new CliUsageError("unknown_subcommand");
  }
  const roots: string[] = [];
  let cacheDir: string | undefined;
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
    throw new CliUsageError("unknown_option");
  }
  return { subcommand: rawSub, roots, cacheDir };
}

function sanitizeCodeToken(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const cleaned = raw.replace(/[^A-Za-z0-9_]/gu, "");
  return cleaned.length > 0 ? cleaned.slice(0, 40) : null;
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
    const detail = sanitizeCodeToken(err.fsCode ?? undefined);
    return detail !== null
      ? `owner-quote: ${err.code} (${detail})\n`
      : `owner-quote: ${err.code}\n`;
  }
  const fsCode = sanitizeCodeToken(getErrorCode(err));
  if (fsCode !== null) {
    return `owner-quote: io_error (${fsCode})\n`;
  }
  return "owner-quote: internal_error\n";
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
    const roots =
      parsed.roots.length > 0
        ? parsed.roots.map((dir) => resolve(cwd, dir))
        : resolveDefaultOwnerQuoteRoots(env);
    const cacheDir =
      parsed.cacheDir !== undefined
        ? resolve(cwd, parsed.cacheDir)
        : resolveDefaultOwnerQuoteCacheDir(env);

    if (parsed.subcommand === "update") {
      const result = updateOwnerQuoteCache({ roots, cacheDir });
      writeStdout(
        `${JSON.stringify({
          files: result.files,
          bytesRead: result.bytesRead,
          ms: result.ms,
        })}\n`,
      );
      return 0;
    }

    const text = (await readStdin()).toString("utf8");
    const result = checkTextAgainstOwnerQuoteCache({ roots, cacheDir, text });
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
