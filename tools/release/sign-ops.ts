import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  InstalledReleaseMetadataSchema,
  RELEASE_CHECKSUMS_FILENAME,
  RELEASE_MANIFEST_FILENAME,
  RELEASE_METADATA_FILENAME,
  RELEASE_PUBLIC_KEY_REPO_PATH,
  RELEASE_SIGNATURE_FILENAME,
  ReleaseManifestSchema,
  formatReleaseChecksums,
  parseJson,
  serializeReleaseManifest,
  type ReleaseArtifactEntry,
  type ReleaseManifest,
  type ReleaseSignatureFile,
} from "@orca-board/contract";
import {
  assertEncryptedPrivateKeyPem,
  assertNotInAiTerminal,
  assertPrivateKeyFileModeSafe,
  assertPrivateKeyOutsideRepo,
  computeFileSha256AndSize,
  generateEncryptedEd25519KeyPair,
  readAndValidatePinnedPublicKey,
  signCanonicalManifestWithEncryptedKey,
  validatePassphraseStrength,
} from "./crypto-helpers.ts";
import { promptHiddenPassphrase, type PassphrasePromptFn } from "./tty-prompt.ts";

const execFileAsync = promisify(execFile);

function resolveDefaultPrivateKeyPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  const xdgConfig = env["XDG_CONFIG_HOME"]?.trim();
  const base =
    xdgConfig !== undefined && xdgConfig.length > 0
      ? xdgConfig
      : join(home, ".config");
  return join(base, "orca-board", "release-keys", "release-signing.key.pem");
}

async function pathLstatOrNull(filePath: string) {
  try {
    return await lstat(filePath);
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export interface RunKeygenOptions {
  readonly repoRoot: string;
  readonly privateKeyPath?: string;
  readonly publicKeyPath?: string;
  readonly force?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly promptPassphrase?: PassphrasePromptFn;
}

export interface RunKeygenResult {
  readonly privateKeyPath: string;
  readonly publicKeyPath: string;
  readonly fingerprintHex: string;
}

export async function runReleaseKeygen(
  options: RunKeygenOptions,
): Promise<RunKeygenResult> {
  const env = options.env ?? process.env;
  assertNotInAiTerminal("release:keygen", env);
  const privateKeyPath = resolve(
    options.privateKeyPath ?? resolveDefaultPrivateKeyPath(env),
  );
  const publicKeyPath = resolve(
    options.publicKeyPath ?? join(options.repoRoot, RELEASE_PUBLIC_KEY_REPO_PATH),
  );
  await assertPrivateKeyOutsideRepo(privateKeyPath, options.repoRoot);
  const existing = await pathLstatOrNull(privateKeyPath);
  if (existing !== null && existing.isSymbolicLink()) {
    throw new Error(`发版私钥路径不得是符号链接：${privateKeyPath}`);
  }
  if (options.force !== true && existing !== null) {
    throw new Error(
      `发版私钥文件已存在：${privateKeyPath}。为防止覆盖现有钥匙导致已经装了的人无法验签，默认拒绝覆盖；确需轮换新钥匙请显式传 --force 并先备份旧钥匙。`,
    );
  }
  const prompt = options.promptPassphrase ?? promptHiddenPassphrase;
  const pass1 = await prompt("请输入新的发版私钥密码（至少 12 位，不回显）：");
  validatePassphraseStrength(pass1);
  const pass2 = await prompt("请再次输入密码确认：");
  if (pass1 !== pass2) {
    throw new Error("两次输入的密码不一致，已取消生成钥匙。");
  }
  const generated = generateEncryptedEd25519KeyPair(pass1);
  const keyDir = dirname(privateKeyPath);
  await mkdir(keyDir, { recursive: true, mode: 0o700 });
  await chmod(keyDir, 0o700);
  await writeFile(privateKeyPath, generated.encryptedPrivateKeyPem, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(privateKeyPath, 0o600);
  await mkdir(dirname(publicKeyPath), { recursive: true });
  await writeFile(publicKeyPath, generated.publicKeyPem, "utf8");
  return {
    privateKeyPath,
    publicKeyPath,
    fingerprintHex: generated.fingerprintHex,
  };
}

async function readMetadataFromArchive(archivePath: string): Promise<string> {
  for (const entryName of [
    `./${RELEASE_METADATA_FILENAME}`,
    RELEASE_METADATA_FILENAME,
  ]) {
    try {
      const { stdout } = await execFileAsync(
        "tar",
        ["-xOzf", archivePath, entryName],
        { maxBuffer: 1024 * 1024 },
      );
      if (stdout.trim().length > 0) {
        return stdout;
      }
    } catch (err: unknown) {
      if (!(err instanceof Error)) throw err;
    }
  }
  throw new Error(
    `压缩包 ${archivePath} 中缺少合法的 ${RELEASE_METADATA_FILENAME}，已拒绝盖章。`,
  );
}

async function verifySingleArchiveEntry(
  artifactsDir: string,
  manifest: ReleaseManifest,
  artifact: ReleaseArtifactEntry,
): Promise<void> {
  const archivePath = join(artifactsDir, artifact.filename);
  const actual = await computeFileSha256AndSize(archivePath);
  if (actual.sizeBytes !== artifact.sizeBytes) {
    throw new Error(
      `${artifact.filename} 大小不一致（清单=${String(artifact.sizeBytes)} 实际=${String(actual.sizeBytes)}）。`,
    );
  }
  if (actual.sha256 !== artifact.sha256) {
    throw new Error(
      `${artifact.filename} SHA-256 不一致（清单=${artifact.sha256} 实际=${actual.sha256}）。`,
    );
  }
  const rawMeta = await readMetadataFromArchive(archivePath);
  const meta = parseJson(rawMeta, InstalledReleaseMetadataSchema);
  if (
    meta.version !== manifest.version ||
    meta.releaseSeq !== manifest.releaseSeq ||
    meta.tag !== manifest.tag ||
    meta.commitSha !== manifest.commitSha ||
    meta.target !== artifact.target ||
    meta.nodeVersion !== manifest.nodeVersion
  ) {
    throw new Error(
      `${artifact.filename} 内嵌 ${RELEASE_METADATA_FILENAME} 与清单不一致（含 releaseSeq/version/tag/commitSha/target/nodeVersion），已拒绝盖章。`,
    );
  }
}

async function verifyLocalArchivesAgainstManifest(
  artifactsDir: string,
  manifest: ReleaseManifest,
): Promise<void> {
  const checksumsPath = join(artifactsDir, RELEASE_CHECKSUMS_FILENAME);
  const rawChecksums = await readFile(checksumsPath, "utf8");
  const expectedChecksums = formatReleaseChecksums(manifest);
  if (rawChecksums !== expectedChecksums) {
    throw new Error(
      `${RELEASE_CHECKSUMS_FILENAME} 与 ${RELEASE_MANIFEST_FILENAME} 不一致，已拒绝盖章。`,
    );
  }
  for (const artifact of manifest.artifacts) {
    await verifySingleArchiveEntry(artifactsDir, manifest, artifact);
  }
}

export interface RunSignDirOptions {
  readonly repoRoot: string;
  readonly artifactsDir: string;
  readonly privateKeyPath?: string;
  readonly publicKeyPath?: string;
  readonly minPreviousSeq?: number;
  readonly signedAt?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly promptPassphrase?: PassphrasePromptFn;
}

export interface RunSignResult {
  readonly manifest: ReleaseManifest;
  readonly signature: ReleaseSignatureFile;
  readonly manifestPath: string;
  readonly signaturePath: string;
  readonly fingerprintHex: string;
}

export async function runReleaseSignDirectory(
  options: RunSignDirOptions,
): Promise<RunSignResult> {
  const env = options.env ?? process.env;
  assertNotInAiTerminal("release:sign", env);
  const pinnedPub = await readAndValidatePinnedPublicKey(
    options.repoRoot,
    options.publicKeyPath,
  );
  const privateKeyPath = resolve(
    options.privateKeyPath ?? resolveDefaultPrivateKeyPath(env),
  );
  await assertPrivateKeyOutsideRepo(privateKeyPath, options.repoRoot);
  await assertPrivateKeyFileModeSafe(privateKeyPath);
  const encryptedPrivateKeyPem = await readFile(privateKeyPath, "utf8");
  assertEncryptedPrivateKeyPem(encryptedPrivateKeyPem);

  const manifestPath = join(options.artifactsDir, RELEASE_MANIFEST_FILENAME);
  const rawManifestText = await readFile(manifestPath, "utf8");
  const manifest = parseJson(rawManifestText, ReleaseManifestSchema);
  if (rawManifestText !== serializeReleaseManifest(manifest)) {
    throw new Error(
      `${RELEASE_MANIFEST_FILENAME} 不是规范序列化格式，已拒绝盖章。`,
    );
  }
  if (
    options.minPreviousSeq !== undefined &&
    manifest.releaseSeq <= options.minPreviousSeq
  ) {
    throw new Error(
      `发版序号 ${String(manifest.releaseSeq)} 必须严格大于已发布的最高序号 ${String(options.minPreviousSeq)}。`,
    );
  }
  await verifyLocalArchivesAgainstManifest(options.artifactsDir, manifest);

  const prompt = options.promptPassphrase ?? promptHiddenPassphrase;
  const passphrase = await prompt(
    `请输入发版私钥密码以对 ${manifest.tag}（序号 ${String(manifest.releaseSeq)}）盖章（不回显）：`,
  );
  const signed = signCanonicalManifestWithEncryptedKey({
    manifestText: rawManifestText,
    encryptedPrivateKeyPem,
    passphrase,
    expectedPublicKeyPem: pinnedPub.pem,
    ...(options.signedAt !== undefined ? { signedAt: options.signedAt } : {}),
  });
  const signaturePath = join(options.artifactsDir, RELEASE_SIGNATURE_FILENAME);
  await writeFile(signaturePath, signed.signatureText, "utf8");
  return {
    manifest,
    signature: signed.signature,
    manifestPath,
    signaturePath,
    fingerprintHex: pinnedPub.fingerprintHex,
  };
}
