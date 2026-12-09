import {
  captureReadOnlyGitText,
  formatGitFailure,
  verifyGitBinary,
} from "./git-command.ts";
import { extractGitRangeContent } from "./git-range-extract.ts";
import { extractSingleChangedEntry, parseRawDiffTreeZ } from "./git-range-entries.ts";
import type { ScanVirtualFile } from "../shared/types.ts";

export interface GitExecContext {
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export type ExtractFilesOutcome =
  | { readonly ok: true; readonly files: readonly ScanVirtualFile[] }
  | { readonly ok: false; readonly message: string };

export async function runGitTextOrError(
  ctx: GitExecContext,
  args: readonly string[],
  label: string,
): Promise<{ readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly message: string }> {
  const res = await captureReadOnlyGitText(ctx.gitBin, args, ctx.cwd, ctx.env);
  if (res.exitCode !== 0) {
    return { ok: false, message: formatGitFailure(label, res.exitCode, res.stderr) };
  }
  return { ok: true, stdout: res.stdout };
}

/**
 * Extracts full new file contents and changed/renamed paths from the git index
 * using the same full-blob extraction path as extractGitRangeContent.
 */
export async function extractGitStagedFiles(
  params: GitExecContext,
): Promise<ExtractFilesOutcome> {
  const gitErr = await verifyGitBinary(params.gitBin, params.cwd, params.env);
  if (gitErr !== null) return { ok: false, message: gitErr };

  const rawRes = await runGitTextOrError(
    params,
    ["diff", "--cached", "--raw", "-z", "-M", "--no-abbrev"],
    "git diff --cached --raw",
  );
  if (!rawRes.ok) return rawRes;

  const files: ScanVirtualFile[] = [];
  const totalBytesRef = { value: 0 };
  const blobCache = new Map<string, Buffer>();
  let fileIndex = 0;

  for (const entry of parseRawDiffTreeZ(rawRes.stdout)) {
    fileIndex += 1;
    const res = await extractSingleChangedEntry({
      ctx: params,
      scopePrefix: "staged",
      fileIndex,
      entry,
      limits: {},
      totalBytesRef,
      virtualFiles: files,
      blobCache,
    });
    if (!res.ok) return { ok: false, message: res.message };
  }
  return { ok: true, files };
}

/**
 * Extracts all commits in the specified revision range using full new blobs,
 * commit metadata, and changed/renamed paths.
 */
export async function extractGitCommitFiles(
  params: GitExecContext & { readonly revArgs: readonly string[] },
): Promise<ExtractFilesOutcome> {
  const res = await extractGitRangeContent({
    gitBin: params.gitBin,
    cwd: params.cwd,
    env: params.env,
    revArgs: params.revArgs,
  });
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, files: res.virtualFiles };
}
