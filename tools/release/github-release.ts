import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  GitCommitShaSchema,
  RELEASE_MANIFEST_FILENAME,
  ReleaseManifestSchema,
  parseJson,
} from "@orca-board/contract";
import { z } from "zod";

const execFileAsync = promisify(execFile);

const GitHubReleaseAssetSchema = z.object({
  name: z.string(),
  browser_download_url: z.url(),
});

const GitHubReleaseSummarySchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(GitHubReleaseAssetSchema),
});

const GitHubReleasesListSchema = z.array(GitHubReleaseSummarySchema);

export async function resolveGitCommitSha(
  cwd: string,
  refSpec: string,
): Promise<string> {
  const { stdout } = await execFileAsync(
    "git",
    ["rev-parse", "--verify", `${refSpec}^{commit}`],
    { cwd },
  );
  return GitCommitShaSchema.parse(stdout.trim());
}

export async function verifyCommitOnMainBranch(params: {
  readonly cwd: string;
  readonly commitSha: string;
  readonly mainRef?: string;
}): Promise<
  | { readonly ok: true; readonly mainRef: string }
  | { readonly ok: false; readonly reason: string }
> {
  const validSha = GitCommitShaSchema.parse(params.commitSha);
  const candidates =
    params.mainRef !== undefined
      ? [params.mainRef]
      : ["refs/remotes/origin/main", "refs/heads/main"];

  let resolvedMainRef: string | null = null;
  for (const candidate of candidates) {
    try {
      await execFileAsync("git", ["rev-parse", "--verify", candidate], {
        cwd: params.cwd,
      });
      resolvedMainRef = candidate;
      break;
    } catch (err: unknown) {
      if (!(err instanceof Error)) throw err;
    }
  }
  if (resolvedMainRef === null) {
    return {
      ok: false,
      reason: `未找到主干引用（尝试过：${candidates.join("、")}），请使用 fetch-depth: 0 检出主干。`,
    };
  }
  try {
    await execFileAsync(
      "git",
      ["merge-base", "--is-ancestor", validSha, resolvedMainRef],
      { cwd: params.cwd },
    );
    return { ok: true, mainRef: resolvedMainRef };
  } catch (err: unknown) {
    if (err instanceof Error) {
      return {
        ok: false,
        reason: `提交 ${validSha} 不在主干 ${resolvedMainRef} 历史中（拒绝悬空提交或非主干分支上的标签）。`,
      };
    }
    throw err;
  }
}

export interface FindHighestSeqOptions {
  readonly repo: string;
  readonly token?: string;
  readonly fetchImpl?: typeof fetch;
}

function buildGitHubHeaders(token?: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "orca-board-release-tool",
    ...(token !== undefined && token.length > 0
      ? { Authorization: `Bearer ${token}` }
      : {}),
  };
}

export async function findHighestPublishedReleaseSeq(
  options: FindHighestSeqOptions,
): Promise<number> {
  const fetchFn = options.fetchImpl ?? fetch;
  const headers = buildGitHubHeaders(options.token);
  const url = `https://api.github.com/repos/${options.repo}/releases?per_page=100`;
  const resp = await fetchFn(url, { headers });
  if (!resp.ok) {
    throw new Error(
      `查询 GitHub Releases 列表失败（HTTP ${String(resp.status)} ${resp.statusText}）。`,
    );
  }
  const releases = parseJson(await resp.text(), GitHubReleasesListSchema);
  let highestSeq = 0;
  for (const release of releases) {
    if (release.draft) continue;
    const manifestAsset = release.assets.find(
      (asset) => asset.name === RELEASE_MANIFEST_FILENAME,
    );
    if (manifestAsset === undefined) continue;
    const manifestResp = await fetchFn(manifestAsset.browser_download_url, {
      headers: { "User-Agent": "orca-board-release-tool" },
    });
    if (!manifestResp.ok) {
      throw new Error(
        `读取已发布版本 ${release.tag_name} 的 ${RELEASE_MANIFEST_FILENAME} 失败（HTTP ${String(manifestResp.status)}）。`,
      );
    }
    const manifest = parseJson(await manifestResp.text(), ReleaseManifestSchema);
    if (manifest.releaseSeq > highestSeq) {
      highestSeq = manifest.releaseSeq;
    }
  }
  return highestSeq;
}
