import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  RELEASE_CHECKSUMS_FILENAME,
  RELEASE_MANIFEST_FILENAME,
  RELEASE_METADATA_FILENAME,
  RELEASE_TARGETS,
  buildReleaseSigningPayload,
  formatReleaseArchiveFilename,
  formatReleaseChecksums,
  serializeReleaseManifest,
  type ReleaseManifest,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { runReleasePreflight } from "../release-preflight.ts";
import { parseEd25519SpkiPublicKey } from "./crypto-helpers.ts";
import { runReleaseKeygen, runReleaseSignDirectory } from "./sign-ops.ts";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createFakeReleaseArtifactsDir(
  dir: string,
  version: string,
  releaseSeq: number,
  embeddedSeqOverride?: number,
): Promise<ReleaseManifest> {
  const artifacts = [];
  const stagingRoot = await makeTempDir("orca-fake-tar-");
  for (const target of RELEASE_TARGETS) {
    const filename = formatReleaseArchiveFilename(version, target);
    const targetDir = join(stagingRoot, target);
    await mkdir(targetDir, { recursive: true });
    await writeFile(
      join(targetDir, RELEASE_METADATA_FILENAME),
      JSON.stringify({
        schemaVersion: 1,
        version,
        releaseSeq: embeddedSeqOverride ?? releaseSeq,
        tag: `v${version}`,
        commitSha: "c".repeat(40),
        target,
        nodeVersion: "26.13.1",
        builtAt: "2026-12-07T09:00:00.000Z",
      }),
      "utf8",
    );
    const archivePath = join(dir, filename);
    await execFileAsync("tar", ["-czf", archivePath, "-C", targetDir, "."]);
    const bytes = await readFile(archivePath);
    artifacts.push({
      target,
      filename,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.length,
      nodeVersion: "26.13.1",
    });
  }
  const manifest: ReleaseManifest = {
    schemaVersion: 1,
    version,
    releaseSeq,
    tag: `v${version}`,
    commitSha: "c".repeat(40),
    publishedAt: "2026-12-07T09:00:00.000Z",
    nodeVersion: "26.13.1",
    artifacts,
  };
  await writeFile(
    join(dir, RELEASE_MANIFEST_FILENAME),
    serializeReleaseManifest(manifest),
    "utf8",
  );
  await writeFile(
    join(dir, RELEASE_CHECKSUMS_FILENAME),
    formatReleaseChecksums(manifest),
    "utf8",
  );
  return manifest;
}

it("enforces keygen security boundaries (AI terminal, outside repo, 0600 permissions, no overwrite)", async () => {
  const repoDir = await makeTempDir("orca-keygen-repo-");
  const keyBase = await makeTempDir("orca-keygen-home-");
  const privPath = join(keyBase, "release-keys", "release-signing.key.pem");
  const pubPath = join(repoDir, "apps", "cli", "src", "release", "release-signing.pub.pem");
  const passPrompt = () => Promise.resolve("owner-secret-passphrase-2026");

  await expect(
    runReleaseKeygen({
      repoRoot: repoDir,
      privateKeyPath: privPath,
      publicKeyPath: pubPath,
      env: { HC_TERMINAL_ID: "t1" },
      promptPassphrase: passPrompt,
    }),
  ).rejects.toThrow("AI 终端");

  await expect(
    runReleaseKeygen({
      repoRoot: repoDir,
      privateKeyPath: join(repoDir, "leak.key.pem"),
      publicKeyPath: pubPath,
      env: {},
      promptPassphrase: passPrompt,
    }),
  ).rejects.toThrow("仓库目录内");

  const generated = await runReleaseKeygen({
    repoRoot: repoDir,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    env: {},
    promptPassphrase: passPrompt,
  });
  expect((await stat(privPath)).mode & 0o777).toBe(0o600);
  expect((await stat(join(keyBase, "release-keys"))).mode & 0o777).toBe(0o700);
  expect(generated.fingerprintHex).toMatch(/^[0-9a-f]{64}$/u);

  await expect(
    runReleaseKeygen({
      repoRoot: repoDir,
      privateKeyPath: privPath,
      publicKeyPath: pubPath,
      env: {},
      promptPassphrase: passPrompt,
    }),
  ).rejects.toThrow("已存在");
});

async function setupSignTestFixture(pass: string) {
  const repoDir = await makeTempDir("orca-sign-repo-");
  const keyBase = await makeTempDir("orca-sign-home-");
  const artifactsDir = await makeTempDir("orca-sign-dist-");
  const privPath = join(keyBase, "release-signing.key.pem");
  const pubPath = join(repoDir, "apps", "cli", "src", "release", "release-signing.pub.pem");
  await runReleaseKeygen({
    repoRoot: repoDir,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    env: {},
    promptPassphrase: () => Promise.resolve(pass),
  });
  await createFakeReleaseArtifactsDir(artifactsDir, "0.1.0", 2);
  return { repoDir, artifactsDir, privPath, pubPath };
}

it("rejects weak key permissions, sequence rollback, and tampered archives when signing", async () => {
  const pass = "owner-secret-passphrase-2026";
  const { repoDir, artifactsDir, privPath, pubPath } = await setupSignTestFixture(pass);
  const base = {
    repoRoot: repoDir,
    artifactsDir,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    env: {},
    promptPassphrase: () => Promise.resolve(pass),
  };

  await chmod(privPath, 0o644);
  await expect(runReleaseSignDirectory(base)).rejects.toThrow("0600");
  await chmod(privPath, 0o600);

  await expect(
    runReleaseSignDirectory({ ...base, minPreviousSeq: 2 }),
  ).rejects.toThrow("严格大于");

  const mismatchDir = await makeTempDir("orca-sign-mismatch-");
  await createFakeReleaseArtifactsDir(mismatchDir, "0.1.0", 2, 99);
  await expect(
    runReleaseSignDirectory({ ...base, artifactsDir: mismatchDir }),
  ).rejects.toThrow("release-metadata.json");

  await writeFile(
    join(artifactsDir, formatReleaseArchiveFilename("0.1.0", "linux-x64")),
    Buffer.from("tampered-bytes", "utf8"),
  );
  await expect(runReleaseSignDirectory(base)).rejects.toThrow("大小不一致");
});

it("signs a valid release directory and verifies signature with the pinned Ed25519 public key", async () => {
  const pass = "owner-secret-passphrase-2026";
  const { repoDir, artifactsDir, privPath, pubPath } = await setupSignTestFixture(pass);
  const signed = await runReleaseSignDirectory({
    repoRoot: repoDir,
    artifactsDir,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    minPreviousSeq: 1,
    env: {},
    promptPassphrase: () => Promise.resolve(pass),
  });
  const pubKey = parseEd25519SpkiPublicKey(await readFile(pubPath, "utf8"));
  const manifestText = await readFile(signed.manifestPath, "utf8");
  const ok = verify(
    null,
    Buffer.from(buildReleaseSigningPayload(manifestText), "utf8"),
    pubKey.keyObject,
    Buffer.from(signed.signature.signatureBase64, "base64"),
  );
  expect(ok).toBe(true);
});

async function initTempGitRepoWithBranches(): Promise<{
  readonly repoDir: string;
  readonly mainCommit: string;
  readonly sideCommit: string;
  readonly pubPath: string;
}> {
  const repoDir = await makeTempDir("orca-preflight-git-");
  const git = (args: readonly string[]) =>
    execFileAsync("git", [...args], {
      cwd: repoDir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
      },
    });
  await git(["init", "-b", "main"]);
  await writeFile(join(repoDir, ".node-version"), "26.13.1\n", "utf8");
  await git(["add", ".node-version"]);
  await git(["commit", "-m", "init"]);
  const mainCommit = (await git(["rev-parse", "HEAD"])).stdout.trim();
  await git(["tag", "v0.1.0", mainCommit]);

  await git(["checkout", "-b", "side"]);
  await writeFile(join(repoDir, "side.txt"), "side\n", "utf8");
  await git(["add", "side.txt"]);
  await git(["commit", "-m", "side"]);
  const sideCommit = (await git(["rev-parse", "HEAD"])).stdout.trim();
  await git(["tag", "v0.2.0", sideCommit]);

  const kp = generateKeyPairSync("ed25519");
  const pubPath = join(repoDir, "apps", "cli", "src", "release", "release-signing.pub.pem");
  await mkdir(join(repoDir, "apps", "cli", "src", "release"), { recursive: true });
  await writeFile(pubPath, kp.publicKey.export({ type: "spki", format: "pem" }), "utf8");
  return { repoDir, mainCommit, sideCommit, pubPath };
}

it("preflight rejects missing public key and tags not on main, and accepts valid main tags", async () => {
  const { repoDir, mainCommit, pubPath } = await initTempGitRepoWithBranches();

  await expect(
    runReleasePreflight({
      repoRoot: repoDir,
      tag: "v0.1.0",
      dryRun: false,
      verifyMain: true,
      skipRemoteSeqLookup: true,
      publicKeyPath: join(repoDir, "does-not-exist.pub.pem"),
    }),
  ).rejects.toThrow("缺少发版验签公钥");

  await expect(
    runReleasePreflight({
      repoRoot: repoDir,
      tag: "v0.2.0",
      dryRun: false,
      verifyMain: true,
      mainRef: "refs/heads/main",
      skipRemoteSeqLookup: true,
      publicKeyPath: pubPath,
    }),
  ).rejects.toThrow("不在主干");

  const ok = await runReleasePreflight({
    repoRoot: repoDir,
    tag: "v0.1.0",
    dryRun: false,
    verifyMain: true,
    mainRef: "refs/heads/main",
    skipRemoteSeqLookup: true,
    publicKeyPath: pubPath,
  });
  expect(ok).toMatchObject({
    version: "0.1.0",
    tag: "v0.1.0",
    commitSha: mainCommit,
    releaseSeq: 1,
    nodeVersion: "26.13.1",
  });
});
