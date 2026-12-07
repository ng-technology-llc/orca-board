import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { createGunzip } from "node:zlib";
import {
  RELEASE_PUBLIC_KEY_REPO_PATH,
  RELEASE_TARGETS,
  createTarEntryInspector,
  type ReleaseArtifactEntry,
  type ReleaseManifest,
  type ReleaseTarget,
} from "@orca-board/contract";
import { assembleTargetBundleDir } from "./bundle.ts";
import {
  computeFileSha256AndSize,
  parseEd25519SpkiPublicKey,
  type ParsedEd25519PublicKey,
} from "./crypto-helpers.ts";
import { readGitFileAtCommit } from "./git-ops.ts";
import {
  resolveOfficialNodeBinaries,
  type ResolvedNodeBinary,
} from "./node-dist.ts";
import { exportCleanCommitAndStageApp } from "./staging.ts";

const execFileAsync = promisify(execFile);
const MAX_REPORTED_DIFFS = 10;

async function inspectTarGzOrThrow(archivePath: string): Promise<void> {
  const inspector = createTarEntryInspector();
  const stream = createReadStream(archivePath).pipe(createGunzip());
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(String(chunk), "utf8");
    inspector.push(bytes);
  }
  const result = inspector.finish();
  if (!result.ok) {
    throw new Error(
      `归档 ${archivePath} 未通过 tar 条目安全扫描（${result.code}）：${result.message}`,
    );
  }
}

async function describeFsEntry(fullPath: string, rel: string): Promise<string> {
  const st = await lstat(fullPath);
  if (st.isSymbolicLink()) return `L:${await readlink(fullPath)}`;
  if (st.isDirectory()) return "D";
  if (st.isFile()) {
    const execBit = (st.mode & 0o111) !== 0 ? "x" : "-";
    const { sha256 } = await computeFileSha256AndSize(fullPath);
    return `F:${execBit}:${sha256}`;
  }
  throw new Error(`目录树包含非法文件类型：${rel}`);
}

async function snapshotDirectoryTree(
  rootDir: string,
): Promise<ReadonlyMap<string, string>> {
  const snapshot = new Map<string, string>();
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(current, entry.name);
      const rel = relative(rootDir, fullPath).replaceAll("\\", "/");
      const descriptor = await describeFsEntry(fullPath, rel);
      snapshot.set(rel, descriptor);
      if (descriptor === "D") stack.push(fullPath);
    }
  }
  return snapshot;
}

function collectTreeDiffs(
  expected: ReadonlyMap<string, string>,
  actual: ReadonlyMap<string, string>,
): readonly string[] {
  const diffs: string[] = [];
  for (const [rel, expectedVal] of expected) {
    if (diffs.length >= MAX_REPORTED_DIFFS) return diffs;
    const actualVal = actual.get(rel);
    if (actualVal === undefined) {
      diffs.push(`缺少条目 ${rel}`);
    } else if (actualVal !== expectedVal) {
      diffs.push(`条目不一致 ${rel}（期望 ${expectedVal}，实际 ${actualVal}）`);
    }
  }
  for (const rel of actual.keys()) {
    if (diffs.length >= MAX_REPORTED_DIFFS) return diffs;
    if (!expected.has(rel)) {
      diffs.push(`多出未知条目 ${rel}`);
    }
  }
  return diffs;
}

async function compareDirectoryTreesOrThrow(
  expectedDir: string,
  actualDir: string,
  label: string,
): Promise<void> {
  const [expected, actual] = await Promise.all([
    snapshotDirectoryTree(expectedDir),
    snapshotDirectoryTree(actualDir),
  ]);
  const diffs = collectTreeDiffs(expected, actual);
  if (diffs.length > 0) {
    throw new Error(
      `${label} 解压内容与本机干净重建的提交产物不一致，已拒绝盲签：\n  - ${diffs.join("\n  - ")}`,
    );
  }
}

async function verifyCommitFilesMatchManifest(params: {
  readonly repoRoot: string;
  readonly manifest: ReleaseManifest;
  readonly pinnedPublicKey: ParsedEd25519PublicKey;
  readonly hasExplicitPublicKeyOverride: boolean;
}): Promise<{ readonly licenseText: string }> {
  const commitNodeVersion = await readGitFileAtCommit(
    params.repoRoot,
    params.manifest.commitSha,
    ".node-version",
  );
  if (
    commitNodeVersion === null ||
    commitNodeVersion.trim() !== params.manifest.nodeVersion
  ) {
    throw new Error(
      `目标提交 ${params.manifest.commitSha} 的 .node-version（${commitNodeVersion?.trim() ?? "缺失"}）与清单 nodeVersion（${params.manifest.nodeVersion}）不一致。`,
    );
  }
  const licenseText = await readGitFileAtCommit(
    params.repoRoot,
    params.manifest.commitSha,
    "LICENSE",
  );
  if (licenseText === null) {
    throw new Error(`目标提交 ${params.manifest.commitSha} 缺少 LICENSE 文件。`);
  }
  if (!params.hasExplicitPublicKeyOverride) {
    const commitPubPem = await readGitFileAtCommit(
      params.repoRoot,
      params.manifest.commitSha,
      RELEASE_PUBLIC_KEY_REPO_PATH,
    );
    if (commitPubPem === null) {
      throw new Error(
        `目标提交 ${params.manifest.commitSha} 缺少 ${RELEASE_PUBLIC_KEY_REPO_PATH}，已拒绝盖章。`,
      );
    }
    const commitPub = parseEd25519SpkiPublicKey(commitPubPem);
    if (commitPub.fingerprintHex !== params.pinnedPublicKey.fingerprintHex) {
      throw new Error(
        `目标提交 ${params.manifest.commitSha} 中的公钥指纹与当前主干固定公钥不一致，已拒绝盖章。`,
      );
    }
  }
  return { licenseText };
}

async function verifySingleTargetArchiveTree(params: {
  readonly workDir: string;
  readonly artifactsDir: string;
  readonly manifest: ReleaseManifest;
  readonly artifact: ReleaseArtifactEntry;
  readonly nodeBin: ResolvedNodeBinary;
  readonly repoLicensePath: string;
  readonly stagingAppDir: string;
}): Promise<void> {
  const refDir = join(params.workDir, "ref", params.artifact.target);
  const extractedDir = join(params.workDir, "extracted", params.artifact.target);
  await mkdir(extractedDir, { recursive: true });
  await assembleTargetBundleDir({
    targetDir: refDir,
    nodeBinPath: params.nodeBin.nodeBinPath,
    nodeLicensePath: params.nodeBin.licensePath,
    repoLicensePath: params.repoLicensePath,
    stagingAppDir: params.stagingAppDir,
    metadata: {
      schemaVersion: 1,
      version: params.manifest.version,
      releaseSeq: params.manifest.releaseSeq,
      tag: params.manifest.tag,
      commitSha: params.manifest.commitSha,
      target: params.artifact.target,
      nodeVersion: params.manifest.nodeVersion,
      builtAt: params.manifest.publishedAt,
    },
  });
  await execFileAsync("tar", [
    "-xzf",
    join(params.artifactsDir, params.artifact.filename),
    "-C",
    extractedDir,
  ]);
  await compareDirectoryTreesOrThrow(
    refDir,
    extractedDir,
    params.artifact.filename,
  );
}

export async function verifyArtifactsMatchCleanCommitBuild(params: {
  readonly repoRoot: string;
  readonly artifactsDir: string;
  readonly manifest: ReleaseManifest;
  readonly pinnedPublicKey: ParsedEd25519PublicKey & { readonly filePath: string };
  readonly hasExplicitPublicKeyOverride: boolean;
  readonly localNodeBin?: string;
  readonly cacheDir?: string;
}): Promise<void> {
  for (const artifact of params.manifest.artifacts) {
    await inspectTarGzOrThrow(join(params.artifactsDir, artifact.filename));
  }
  const { licenseText } = await verifyCommitFilesMatchManifest({
    repoRoot: params.repoRoot,
    manifest: params.manifest,
    pinnedPublicKey: params.pinnedPublicKey,
    hasExplicitPublicKeyOverride: params.hasExplicitPublicKeyOverride,
  });

  const workDir = await mkdtemp(join(tmpdir(), "orca-sign-repro-"));
  try {
    const stagingAppDir = join(workDir, "ref-app");
    const repoLicensePath = join(workDir, "LICENSE");
    await writeFile(repoLicensePath, licenseText, "utf8");
    await exportCleanCommitAndStageApp({
      repoRoot: params.repoRoot,
      commitSha: params.manifest.commitSha,
      stagingAppDir,
      publicKeyPath: params.pinnedPublicKey.filePath,
    });
    const nodeBinaries: ReadonlyMap<ReleaseTarget, ResolvedNodeBinary> =
      await resolveOfficialNodeBinaries({
        nodeVersion: params.manifest.nodeVersion,
        targets: RELEASE_TARGETS,
        cacheDir: params.cacheDir ?? join(workDir, "node-cache"),
        ...(params.localNodeBin !== undefined
          ? { localNodeBin: params.localNodeBin, localLicensePath: repoLicensePath }
          : {}),
      });

    await Promise.all(
      params.manifest.artifacts.map(async (artifact) => {
        const nodeBin = nodeBinaries.get(artifact.target);
        if (nodeBin === undefined) {
          throw new Error(`缺少目标 ${artifact.target} 的本地核验 Node 二进制。`);
        }
        await verifySingleTargetArchiveTree({
          workDir,
          artifactsDir: params.artifactsDir,
          manifest: params.manifest,
          artifact,
          nodeBin,
          repoLicensePath,
          stagingAppDir,
        });
      }),
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
