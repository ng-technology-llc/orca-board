import { appendFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  RELEASE_REPOSITORY,
  ReleaseVersionSchema,
  parseReleaseTagToVersion,
} from "@orca-board/contract";
import { formatUnknownError, runCliIfMain } from "./check-shared.ts";
import { readRepoNodeVersion } from "./release/bundle.ts";
import { readAndValidatePinnedPublicKey } from "./release/crypto-helpers.ts";
import {
  findHighestPublishedReleaseSeq,
  resolveGitCommitSha,
  verifyCommitOnMainBranch,
} from "./release/github-release.ts";

export interface PreflightOptions {
  readonly repoRoot: string;
  readonly tag?: string;
  readonly commitSha?: string;
  readonly dryRun: boolean;
  readonly verifyMain: boolean;
  readonly seqOverride?: number;
  readonly repo?: string;
  readonly githubToken?: string;
  readonly skipRemoteSeqLookup?: boolean;
  readonly publicKeyPath?: string;
  readonly mainRef?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface PreflightResult {
  readonly version: string;
  readonly tag: string;
  readonly commitSha: string;
  readonly releaseSeq: number;
  readonly nodeVersion: string;
  readonly publicKeyFingerprint: string;
  readonly dryRun: boolean;
}

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^[1-9][0-9]*$/u.test(raw)) {
    throw new Error(`${flagName} 必须是正整数（收到 "${raw}"）。`);
  }
  return Number.parseInt(raw, 10);
}

function resolveTagAndVersion(options: PreflightOptions): {
  readonly tag: string;
  readonly version: string;
} {
  const rawTag = options.tag?.trim() ?? "";
  const effectiveTag = rawTag.length > 0 ? rawTag : options.dryRun ? "v0.0.0" : "";
  const version = parseReleaseTagToVersion(effectiveTag);
  if (version === null) {
    throw new Error(
      `发版标签 "${effectiveTag}" 不符合规范；必须是 vMAJOR.MINOR.PATCH（例如 v0.1.0）。`,
    );
  }
  return { tag: effectiveTag, version };
}

async function resolveTargetCommitSha(
  options: PreflightOptions,
  effectiveTag: string,
): Promise<string> {
  const explicit = options.commitSha?.trim() ?? "";
  if (explicit.length > 0) return explicit;
  const refSpec =
    options.dryRun && (options.tag?.trim().length ?? 0) === 0
      ? "HEAD"
      : `refs/tags/${effectiveTag}`;
  return resolveGitCommitSha(options.repoRoot, refSpec);
}

async function resolveNextReleaseSeq(options: PreflightOptions): Promise<number> {
  const highestPublishedSeq =
    options.skipRemoteSeqLookup === true
      ? 0
      : await findHighestPublishedReleaseSeq({
          repo: options.repo ?? RELEASE_REPOSITORY,
          ...(options.githubToken !== undefined
            ? { token: options.githubToken }
            : {}),
          ...(options.fetchImpl !== undefined
            ? { fetchImpl: options.fetchImpl }
            : {}),
        });
  const releaseSeq = options.seqOverride ?? highestPublishedSeq + 1;
  if (releaseSeq <= highestPublishedSeq) {
    throw new Error(
      `发版序号 ${String(releaseSeq)} 必须严格大于已发布的最高序号 ${String(highestPublishedSeq)}。`,
    );
  }
  return releaseSeq;
}

export async function runReleasePreflight(
  options: PreflightOptions,
): Promise<PreflightResult> {
  const pinnedKey = await readAndValidatePinnedPublicKey(
    options.repoRoot,
    options.publicKeyPath,
  );
  const { tag, version } = resolveTagAndVersion(options);
  const commitSha = await resolveTargetCommitSha(options, tag);
  if (options.verifyMain) {
    const mainCheck = await verifyCommitOnMainBranch({
      cwd: options.repoRoot,
      commitSha,
      ...(options.mainRef !== undefined ? { mainRef: options.mainRef } : {}),
    });
    if (!mainCheck.ok) {
      throw new Error(mainCheck.reason);
    }
  }
  const releaseSeq = await resolveNextReleaseSeq(options);
  const nodeVersion = ReleaseVersionSchema.parse(
    await readRepoNodeVersion(options.repoRoot),
  );
  return {
    version,
    tag,
    commitSha,
    releaseSeq,
    nodeVersion,
    publicKeyFingerprint: pinnedKey.fingerprintHex,
    dryRun: options.dryRun,
  };
}

async function writeGitHubOutputs(
  outputPath: string,
  result: PreflightResult,
): Promise<void> {
  const lines = [
    `version=${result.version}`,
    `tag=${result.tag}`,
    `commit_sha=${result.commitSha}`,
    `release_seq=${String(result.releaseSeq)}`,
    `node_version=${result.nodeVersion}`,
    `public_key_fingerprint=${result.publicKeyFingerprint}`,
    `dry_run=${result.dryRun ? "true" : "false"}`,
  ];
  await appendFile(outputPath, `${lines.join("\n")}\n`, "utf8");
}

async function runCli(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const parsed = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    options: {
      tag: { type: "string" },
      commit: { type: "string" },
      seq: { type: "string" },
      repo: { type: "string" },
      "main-ref": { type: "string" },
      "public-key": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "verify-main": { type: "boolean", default: true },
      "skip-remote-seq": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
    allowNegative: true,
  });
  const rawSeq = parsed.values["seq"]?.trim() ?? "";
  const result = await runReleasePreflight({
    repoRoot: process.cwd(),
    ...(parsed.values["tag"] !== undefined ? { tag: parsed.values["tag"] } : {}),
    ...(parsed.values["commit"] !== undefined
      ? { commitSha: parsed.values["commit"] }
      : {}),
    dryRun: parsed.values["dry-run"],
    verifyMain: parsed.values["verify-main"],
    ...(rawSeq.length > 0
      ? { seqOverride: parsePositiveInt(rawSeq, "--seq") }
      : {}),
    ...(parsed.values["repo"] !== undefined ? { repo: parsed.values["repo"] } : {}),
    ...(process.env["GITHUB_TOKEN"] !== undefined
      ? { githubToken: process.env["GITHUB_TOKEN"] }
      : {}),
    skipRemoteSeqLookup: parsed.values["skip-remote-seq"],
    ...(parsed.values["public-key"] !== undefined
      ? { publicKeyPath: parsed.values["public-key"] }
      : {}),
    ...(parsed.values["main-ref"] !== undefined
      ? { mainRef: parsed.values["main-ref"] }
      : {}),
  });
  const githubOutput = process.env["GITHUB_OUTPUT"];
  if (githubOutput !== undefined && githubOutput.length > 0) {
    await writeGitHubOutputs(githubOutput, result);
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

runCliIfMain(import.meta.url, "发版前置检查", () =>
  runCli().catch((err: unknown) => {
    process.stderr.write(`发版前置检查未通过：${formatUnknownError(err)}\n`);
    process.exitCode = 1;
  }),
);
