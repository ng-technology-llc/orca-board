import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  MAX_RELEASE_SEQ,
  RELEASE_PUBLIC_KEY_REPO_PATH,
  RELEASE_REPOSITORY,
  ReleaseVersionSchema,
  parseReleaseTagToVersion,
} from "@orca-board/contract";
import { formatUnknownError, runCliIfMain } from "../quality/check-shared.ts";
import { readRepoNodeVersion } from "./packaging/bundle.ts";
import {
  parseEd25519SpkiPublicKey,
  readAndValidatePinnedPublicKey,
  type ParsedEd25519PublicKey,
} from "./signing/crypto.ts";
import {
  findHighestPublishedReleaseSeq,
  readGitFileAtCommit,
  resolveGitCommitSha,
  verifyCommitOnMainBranch,
} from "./signing/github-release.ts";

const DEFAULT_REPO_ROOT = resolve(import.meta.dirname, "../..");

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
  const value = Number.parseInt(raw, 10);
  if (value > MAX_RELEASE_SEQ) {
    throw new Error(`${flagName} 不能超过上限 ${String(MAX_RELEASE_SEQ)}。`);
  }
  return value;
}

function resolveTagAndVersion(options: PreflightOptions): {
  readonly tag: string;
  readonly version: string;
  readonly hasExplicitTarget: boolean;
} {
  const rawTag = options.tag?.trim() ?? "";
  const hasExplicitTag = rawTag.length > 0;
  const effectiveTag = hasExplicitTag ? rawTag : options.dryRun ? "v0.0.0" : "";
  const version = parseReleaseTagToVersion(effectiveTag);
  if (version === null) {
    throw new Error(
      `发版标签 "${effectiveTag}" 不符合规范；必须是 vMAJOR.MINOR.PATCH（例如 v0.1.0）。`,
    );
  }
  const hasExplicitCommit = (options.commitSha?.trim().length ?? 0) > 0;
  return {
    tag: effectiveTag,
    version,
    hasExplicitTarget: hasExplicitTag || hasExplicitCommit || !options.dryRun,
  };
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

async function resolveCommitPublicKeyAndNodeVersion(params: {
  readonly options: PreflightOptions;
  readonly commitSha: string;
  readonly readFromCommit: boolean;
}): Promise<{ readonly pinnedKey: ParsedEd25519PublicKey; readonly nodeVersion: string }> {
  const { options, commitSha, readFromCommit } = params;
  if (!readFromCommit) {
    const pinnedKey = await readAndValidatePinnedPublicKey(
      options.repoRoot,
      options.publicKeyPath,
    );
    const nodeVersion = ReleaseVersionSchema.parse(
      await readRepoNodeVersion(options.repoRoot),
    );
    return { pinnedKey, nodeVersion };
  }
  const pinnedKey =
    options.publicKeyPath !== undefined
      ? await readAndValidatePinnedPublicKey(options.repoRoot, options.publicKeyPath)
      : await readPinnedPublicKeyFromCommit(options.repoRoot, commitSha);
  const rawNodeVersion = await readGitFileAtCommit(
    options.repoRoot,
    commitSha,
    ".node-version",
  );
  if (rawNodeVersion === null) {
    throw new Error(`目标提交 ${commitSha} 缺少 .node-version 文件。`);
  }
  return {
    pinnedKey,
    nodeVersion: ReleaseVersionSchema.parse(rawNodeVersion.trim()),
  };
}

async function readPinnedPublicKeyFromCommit(
  repoRoot: string,
  commitSha: string,
): Promise<ParsedEd25519PublicKey> {
  const rawPem = await readGitFileAtCommit(
    repoRoot,
    commitSha,
    RELEASE_PUBLIC_KEY_REPO_PATH,
  );
  if (rawPem === null) {
    throw new Error(
      `目标提交 ${commitSha} 缺少发版验签公钥（${RELEASE_PUBLIC_KEY_REPO_PATH}），已拒绝继续。请交办人先在自己的普通终端执行 "pnpm run release:keygen" 生成钥匙并提交公钥到主干。`,
    );
  }
  return parseEd25519SpkiPublicKey(rawPem);
}

async function resolveNextReleaseSeq(
  options: PreflightOptions,
  pinnedKey: ParsedEd25519PublicKey,
): Promise<number> {
  const highestPublishedSeq =
    options.skipRemoteSeqLookup === true
      ? 0
      : await findHighestPublishedReleaseSeq({
          repo: options.repo ?? RELEASE_REPOSITORY,
          pinnedPublicKey: pinnedKey,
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
  if (releaseSeq > MAX_RELEASE_SEQ) {
    throw new Error(
      `发版序号 ${String(releaseSeq)} 超过安全上限 ${String(MAX_RELEASE_SEQ)}。`,
    );
  }
  return releaseSeq;
}

export async function runReleasePreflight(
  options: PreflightOptions,
): Promise<PreflightResult> {
  const { tag, version, hasExplicitTarget } = resolveTagAndVersion(options);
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
  const { pinnedKey, nodeVersion } = await resolveCommitPublicKeyAndNodeVersion({
    options,
    commitSha,
    readFromCommit: hasExplicitTarget,
  });
  const releaseSeq = await resolveNextReleaseSeq(options, pinnedKey);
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
    repoRoot: DEFAULT_REPO_ROOT,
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
