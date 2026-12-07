import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  RELEASE_REPOSITORY,
  parseReleaseTagToVersion,
} from "@orca-board/contract";
import { assertNotInAiTerminal } from "./crypto-helpers.ts";
import {
  findHighestPublishedReleaseSeq,
  resolveGitCommitSha,
  verifyCommitOnMainBranch,
} from "./github-release.ts";
import { runReleaseSignDirectory, type RunSignResult } from "./sign-ops.ts";
import type { PassphrasePromptFn } from "./tty-prompt.ts";

const execFileAsync = promisify(execFile);

export interface RunSignGitHubTagOptions {
  readonly repoRoot: string;
  readonly tag: string;
  readonly repo?: string;
  readonly privateKeyPath?: string;
  readonly publicKeyPath?: string;
  readonly seqOverride?: number;
  readonly publish?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly promptPassphrase?: PassphrasePromptFn;
}

async function validateReleaseTagOnMain(
  repoRoot: string,
  tag: string,
): Promise<string> {
  if (parseReleaseTagToVersion(tag) === null) {
    throw new Error(`非法发版标签 "${tag}"，必须是 vX.Y.Z 格式。`);
  }
  const commitSha = await resolveGitCommitSha(repoRoot, `refs/tags/${tag}`);
  const mainCheck = await verifyCommitOnMainBranch({ cwd: repoRoot, commitSha });
  if (!mainCheck.ok) {
    throw new Error(mainCheck.reason);
  }
  return commitSha;
}

async function uploadAndMaybePublish(params: {
  readonly repo: string;
  readonly tag: string;
  readonly signed: RunSignResult;
  readonly publish: boolean;
}): Promise<void> {
  await execFileAsync("gh", [
    "release",
    "upload",
    params.tag,
    params.signed.manifestPath,
    params.signed.signaturePath,
    "--repo",
    params.repo,
    "--clobber",
  ]);
  if (params.publish) {
    await execFileAsync("gh", [
      "release",
      "edit",
      params.tag,
      "--repo",
      params.repo,
      "--draft=false",
    ]);
  }
}

export async function runReleaseSignGitHubTag(
  options: RunSignGitHubTagOptions,
): Promise<RunSignResult> {
  const env = options.env ?? process.env;
  assertNotInAiTerminal("release:sign", env);
  const commitSha = await validateReleaseTagOnMain(options.repoRoot, options.tag);
  const repo = options.repo ?? RELEASE_REPOSITORY;
  const { stdout: ghTokenOut } = await execFileAsync("gh", ["auth", "token"]);
  const highestSeq = await findHighestPublishedReleaseSeq({
    repo,
    token: ghTokenOut.trim(),
  });
  const workDir = await mkdtemp(join(tmpdir(), "orca-release-sign-"));
  try {
    await execFileAsync("gh", [
      "release",
      "download",
      options.tag,
      "--repo",
      repo,
      "--dir",
      workDir,
    ]);
    const signed = await runReleaseSignDirectory({
      repoRoot: options.repoRoot,
      artifactsDir: workDir,
      minPreviousSeq: highestSeq,
      ...(options.privateKeyPath !== undefined
        ? { privateKeyPath: options.privateKeyPath }
        : {}),
      ...(options.publicKeyPath !== undefined
        ? { publicKeyPath: options.publicKeyPath }
        : {}),
      ...(options.seqOverride !== undefined
        ? { seqOverride: options.seqOverride }
        : {}),
      env,
      ...(options.promptPassphrase !== undefined
        ? { promptPassphrase: options.promptPassphrase }
        : {}),
    });
    if (
      signed.manifest.tag !== options.tag ||
      signed.manifest.commitSha !== commitSha
    ) {
      throw new Error(
        `草稿清单中的标签/提交号与本地主干标签 ${options.tag}（${commitSha}）不一致，已拒绝上传。`,
      );
    }
    await uploadAndMaybePublish({
      repo,
      tag: options.tag,
      signed,
      publish: options.publish !== false,
    });
    return signed;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
