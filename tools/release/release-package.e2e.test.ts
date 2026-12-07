import { execFile } from "node:child_process";
import { createHash, verify } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  RELEASE_CHECKSUMS_FILENAME,
  RELEASE_MANIFEST_FILENAME,
  RELEASE_TARGETS,
  buildReleaseSigningPayload,
  formatReleaseArchiveFilename,
  formatReleaseChecksums,
  parseJson,
  ReleaseManifestSchema,
  resolveReleaseTarget,
  serializeReleaseManifest,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { packageReleaseTargets, readRepoNodeVersion } from "./bundle.ts";
import { parseEd25519SpkiPublicKey } from "./crypto-helpers.ts";
import { resolveGitCommitSha } from "./git-ops.ts";
import { runReleaseKeygen, runReleaseSignDirectory } from "./sign-ops.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, "../..");
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function createExecutableNodeShim(workDir: string): Promise<string> {
  const nodeShimPath = join(workDir, "node-shim");
  await writeFile(
    nodeShimPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    { encoding: "utf8", mode: 0o755 },
  );
  await chmod(nodeShimPath, 0o755);
  return nodeShimPath;
}

async function injectBackdoorIntoArchive(params: {
  readonly outDir: string;
  readonly filename: string;
  readonly workDir: string;
}): Promise<void> {
  const extractDir = join(params.workDir, "tamper");
  await mkdir(extractDir, { recursive: true });
  const archivePath = join(params.outDir, params.filename);
  await execFileAsync("tar", ["-xzf", archivePath, "-C", extractDir]);
  await writeFile(join(extractDir, "app", "BACKDOOR.js"), "evil();\n", "utf8");
  await execFileAsync("tar", ["-czf", archivePath, "-C", extractDir, "."]);
  const bytes = await readFile(archivePath);
  const manifestPath = join(params.outDir, RELEASE_MANIFEST_FILENAME);
  const manifest = parseJson(await readFile(manifestPath, "utf8"), ReleaseManifestSchema);
  const updated = {
    ...manifest,
    artifacts: manifest.artifacts.map((a) =>
      a.filename === params.filename
        ? { ...a, sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length }
        : a,
    ),
  };
  await writeFile(manifestPath, serializeReleaseManifest(updated), "utf8");
  await writeFile(
    join(params.outDir, RELEASE_CHECKSUMS_FILENAME),
    formatReleaseChecksums(updated),
    "utf8",
  );
}

async function packTestRelease(workDir: string, pass: string) {
  const privPath = join(workDir, "owner-keys", "release-signing.key.pem");
  const pubPath = join(workDir, "release-signing.pub.pem");
  const outDir = join(workDir, "dist-release");
  await runReleaseKeygen({
    repoRoot: REPO_ROOT,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    env: {},
    promptPassphrase: () => Promise.resolve(pass),
  });
  const nodeShim = await createExecutableNodeShim(workDir);
  const headSha = await resolveGitCommitSha(REPO_ROOT, "HEAD");
  const packed = await packageReleaseTargets({
    repoRoot: REPO_ROOT,
    version: "0.1.0",
    releaseSeq: 1,
    tag: "v0.1.0",
    commitSha: headSha,
    nodeVersion: await readRepoNodeVersion(REPO_ROOT),
    outDir,
    publicKeyPath: pubPath,
    localNodeBin: nodeShim,
  });
  return { privPath, pubPath, outDir, nodeShim, packed };
}

it("packages 4 reproducible archives from clean git commit and verifies 1-to-1 rebuild before signing", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "orca-release-e2e-ok-"));
  tempDirs.push(workDir);
  const pass = "ephemeral-e2e-passphrase-2026";
  const { privPath, pubPath, outDir, nodeShim, packed } = await packTestRelease(
    workDir,
    pass,
  );
  expect(packed.archivePaths).toHaveLength(RELEASE_TARGETS.length);

  const signed = await runReleaseSignDirectory({
    repoRoot: REPO_ROOT,
    artifactsDir: outDir,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    minPreviousSeq: 0,
    localNodeBin: nodeShim,
    env: {},
    promptPassphrase: () => Promise.resolve(pass),
  });
  const pubKey = parseEd25519SpkiPublicKey(await readFile(pubPath, "utf8"));
  const manifestText = await readFile(signed.manifestPath, "utf8");
  expect(
    verify(
      null,
      Buffer.from(buildReleaseSigningPayload(manifestText), "utf8"),
      pubKey.keyObject,
      Buffer.from(signed.signature.signatureBase64, "base64"),
    ),
  ).toBe(true);
});

it("rejects backdoored archives whose manifest/checksums were forged, before prompting passphrase", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "orca-release-e2e-tamper-"));
  tempDirs.push(workDir);
  const pass = "ephemeral-e2e-passphrase-2026";
  const { privPath, pubPath, outDir, nodeShim } = await packTestRelease(
    workDir,
    pass,
  );
  const hostTarget = resolveReleaseTarget(process.platform, process.arch) ?? "linux-x64";
  const hostFilename = formatReleaseArchiveFilename("0.1.0", hostTarget);
  await injectBackdoorIntoArchive({ outDir, filename: hostFilename, workDir });
  let promptedAfterTamper = false;
  await expect(
    runReleaseSignDirectory({
      repoRoot: REPO_ROOT,
      artifactsDir: outDir,
      privateKeyPath: privPath,
      publicKeyPath: pubPath,
      minPreviousSeq: 0,
      localNodeBin: nodeShim,
      env: {},
      promptPassphrase: () => {
        promptedAfterTamper = true;
        return Promise.resolve(pass);
      },
    }),
  ).rejects.toThrow("BACKDOOR.js");
  expect(promptedAfterTamper).toBe(false);
});
