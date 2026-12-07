import { execFile } from "node:child_process";
import { verify } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  RELEASE_TARGETS,
  buildReleaseSigningPayload,
  formatReleaseArchiveFilename,
  resolveReleaseTarget,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { packageReleaseTargets, readRepoNodeVersion } from "./bundle.ts";
import { parseEd25519SpkiPublicKey } from "./crypto-helpers.ts";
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

it("packages 4 release archives with board dist + prod deps, smoke-tests bin/orca, and signs manifest end-to-end", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "orca-release-e2e-"));
  tempDirs.push(workDir);
  const privPath = join(workDir, "owner-keys", "release-signing.key.pem");
  const pubPath = join(workDir, "release-signing.pub.pem");
  const outDir = join(workDir, "dist-release");
  const pass = "ephemeral-e2e-passphrase-2026";
  await runReleaseKeygen({
    repoRoot: REPO_ROOT,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    env: {},
    promptPassphrase: () => Promise.resolve(pass),
  });
  const packed = await packageReleaseTargets({
    repoRoot: REPO_ROOT,
    version: "0.1.0",
    releaseSeq: 1,
    tag: "v0.1.0",
    commitSha: "a".repeat(40),
    nodeVersion: await readRepoNodeVersion(REPO_ROOT),
    outDir,
    publicKeyPath: pubPath,
    localNodeBin: await createExecutableNodeShim(workDir),
  });
  expect(packed.archivePaths).toHaveLength(RELEASE_TARGETS.length);

  const signed = await runReleaseSignDirectory({
    repoRoot: REPO_ROOT,
    artifactsDir: outDir,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    minPreviousSeq: 0,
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

  const hostTarget = resolveReleaseTarget(process.platform, process.arch);
  expect(hostTarget).not.toBeNull();
  const hostArchive = join(
    outDir,
    formatReleaseArchiveFilename("0.1.0", hostTarget ?? "linux-x64"),
  );
  const { stdout: tarList } = await execFileAsync("tar", ["-tzf", hostArchive]);
  expect(tarList).toContain("./bin/node");
  expect(tarList).toContain("./bin/orca");
  expect(tarList).toContain("./app/apps/board/dist/index.html");
  expect(tarList).toContain("./app/apps/cli/src/release/release-signing.pub.pem");
  expect(tarList).toContain("./release-metadata.json");
});
