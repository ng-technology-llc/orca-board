import { captureReadOnlyGitText, formatGitFailure } from "./git-command.ts";
import type {
  ExtractedGitTag,
  GitRangeCtx,
  GitRangeExtractFailure,
  GitTagInput,
} from "./git-range-entries.ts";
import {
  formatRefToken,
  type ScanSourceLine,
  type ScanVirtualFile,
} from "../shared/types.ts";

const TAG_OBJECT_LINE_RE = /^object ([0-9a-f]{40}(?:[0-9a-f]{24})?)$/imu;

export function parseTagTargetSha(tagContent: string): string | null {
  const match = TAG_OBJECT_LINE_RE.exec(tagContent);
  return match?.[1] ?? null;
}

function appendRefNameVirtualFile(
  refNames: readonly string[],
  virtualFiles: ScanVirtualFile[],
): void {
  const seen = new Set<string>();
  const lines: ScanSourceLine[] = [];
  let idx = 0;
  for (const refName of refNames) {
    if (refName.length === 0 || seen.has(refName)) continue;
    seen.add(refName);
    idx += 1;
    lines.push({
      location: `ref #${String(idx)} (${formatRefToken(refName)}) name`,
      text: refName,
      isPath: true,
    });
  }
  if (lines.length > 0) {
    virtualFiles.push({
      locationPrefix: "ref names",
      safeLocationPrefix: "ref names",
      lines,
    });
  }
}

async function peelSingleTagChain(params: {
  readonly ctx: GitRangeCtx;
  readonly input: GitTagInput;
  readonly seenTagShas: Set<string>;
  readonly tags: ExtractedGitTag[];
  readonly virtualFiles: ScanVirtualFile[];
}): Promise<GitRangeExtractFailure | null> {
  const { ctx, input, seenTagShas, tags, virtualFiles } = params;
  const refToken = formatRefToken(input.refName);
  let currentSha = input.sha;
  let typeRes = await captureReadOnlyGitText(ctx.gitBin, ["cat-file", "-t", currentSha], ctx.cwd, ctx.env);
  if (typeRes.exitCode !== 0) {
    return {
      ok: false,
      code: "git_error",
      message: formatGitFailure("git cat-file -t", typeRes.exitCode, typeRes.stderr),
    };
  }

  while (typeRes.stdout.trim() === "tag") {
    const tagRes = await captureReadOnlyGitText(ctx.gitBin, ["cat-file", "tag", currentSha], ctx.cwd, ctx.env);
    if (tagRes.exitCode !== 0) {
      return {
        ok: false,
        code: "git_error",
        message: formatGitFailure("git cat-file tag", tagRes.exitCode, tagRes.stderr),
      };
    }
    if (!seenTagShas.has(currentSha)) {
      seenTagShas.add(currentSha);
      tags.push({ refName: input.refName, sha: currentSha, content: tagRes.stdout });
      const shortSha = currentSha.slice(0, 8);
      const prefix = `tag (${shortSha}, ${refToken})`;
      virtualFiles.push({
        locationPrefix: prefix,
        safeLocationPrefix: prefix,
        lines: tagRes.stdout.split("\n").map((text, idx) => ({
          location: `${prefix} line ${String(idx + 1)}`,
          text,
        })),
      });
    }
    const nextSha = parseTagTargetSha(tagRes.stdout);
    if (nextSha === null || nextSha === currentSha) break;
    currentSha = nextSha;
    typeRes = await captureReadOnlyGitText(ctx.gitBin, ["cat-file", "-t", currentSha], ctx.cwd, ctx.env);
    if (typeRes.exitCode !== 0) {
      return {
        ok: false,
        code: "git_error",
        message: formatGitFailure("git cat-file -t", typeRes.exitCode, typeRes.stderr),
      };
    }
  }
  return null;
}

export async function extractRequestedTagsAndRefs(
  ctx: GitRangeCtx,
  tagInputs: readonly GitTagInput[],
  extraRefNames: readonly string[],
  virtualFiles: ScanVirtualFile[],
): Promise<
  | { readonly ok: true; readonly tags: readonly ExtractedGitTag[] }
  | GitRangeExtractFailure
> {
  const allRefs = [...extraRefNames, ...tagInputs.map((t) => t.refName)];
  appendRefNameVirtualFile(allRefs, virtualFiles);

  const tags: ExtractedGitTag[] = [];
  const seenTagShas = new Set<string>();
  for (const input of tagInputs) {
    const err = await peelSingleTagChain({ ctx, input, seenTagShas, tags, virtualFiles });
    if (err !== null) return err;
  }
  return { ok: true, tags };
}
