import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build as viteBuild } from "vite";
import { isEnoentError } from "../../quality/check-shared.ts";
import {
  resolveAllInstallPaths,
  type InstallShimsParams,
  type ResolvedInstallPaths,
} from "./shim-installer-paths.ts";
import {
  renderGhLauncherScript,
  renderGitLauncherScript,
  rewriteScriptShebang,
} from "./shim-installer-render.ts";
import {
  computeSnapshotDigest,
  lockSnapshotReadonly,
  unlockTreeWritable,
  verifySnapshotReadonlyPermissions,
} from "./shim-integrity.ts";
import {
  migrateLegacyShimsIfNeeded,
  type LegacyMigrationOutcome,
} from "./shim-location-migration.ts";
import { captureCommand } from "../scan/types.ts";

const MAX_KEPT_RELEASES = 5;

export type { InstallShimsParams };

export interface InstallShimsResult {
  readonly version: string;
  readonly digest: string;
  readonly sourceCommit: string | null;
  readonly installDir: string;
  readonly releaseDir: string;
  readonly currentLinkPath: string;
  readonly gitShimPath: string;
  readonly ghShimPath: string;
  readonly legacyMigration: LegacyMigrationOutcome;
  readonly resolvedPaths: {
    readonly bashBin: string;
    readonly nodeBin: string;
    readonly realGit: string;
    readonly realGh: string;
    readonly gitleaksBin: string;
    readonly privateConfig: string;
  };
}

async function bundleGuardEntries(sourceRoot: string, stagingDir: string): Promise<void> {
  await viteBuild({
    root: sourceRoot,
    configFile: false,
    logLevel: "silent",
    resolve: { conditions: ["node", "import", "default"] },
    build: {
      outDir: stagingDir,
      emptyOutDir: true,
      target: "node22",
      ssr: true,
      minify: false,
      rolldownOptions: {
        input: {
          "check-git-push": join(sourceRoot, "tools", "check-git-push.ts"),
          "check-outbound-github": join(sourceRoot, "tools", "check-outbound-github.ts"),
          "owner-quote": join(sourceRoot, "tools", "guard", "owner-quote", "owner-quote.ts"),
        },
        external: [/^node:/u],
        output: {
          format: "es",
          entryFileNames: "[name].mjs",
          chunkFileNames: "chunks/[name]-[hash].mjs",
        },
      },
    },
    ssr: { noExternal: true },
  });
}

async function writeAtomicFile(targetPath: string, content: string, mode: number): Promise<void> {
  const suffix = `${String(process.pid)}-${randomBytes(4).toString("hex")}`;
  const tempPath = `${targetPath}.orca-tmp-${suffix}`;
  await writeFile(tempPath, content, { encoding: "utf8", mode });
  await chmod(tempPath, mode);
  await rename(tempPath, targetPath);
}

async function writeAtomicSymlink(linkPath: string, target: string): Promise<void> {
  const suffix = `${String(process.pid)}-${randomBytes(4).toString("hex")}`;
  const tempLink = `${linkPath}.orca-tmp-${suffix}`;
  await symlink(target, tempLink);
  await rename(tempLink, linkPath);
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch (err: unknown) {
    if (isEnoentError(err)) return false;
    throw err;
  }
}

async function removeTreeSafely(targetDir: string): Promise<void> {
  await unlockTreeWritable(targetDir);
  await rm(targetDir, { recursive: true, force: true });
}

async function swapDamagedReleaseAtomically(
  stagingDir: string,
  releaseDir: string,
  releasesRoot: string,
  version: string,
): Promise<void> {
  const trashDir = join(
    releasesRoot,
    `.trash-${version}-${String(process.pid)}-${randomBytes(4).toString("hex")}`,
  );
  await rename(releaseDir, trashDir);
  try {
    await rename(stagingDir, releaseDir);
  } catch (err: unknown) {
    await rename(trashDir, releaseDir);
    throw err;
  }
  await removeTreeSafely(trashDir);
}

async function commitStagedRelease(params: {
  readonly stagingDir: string;
  readonly releaseDir: string;
  readonly releasesRoot: string;
  readonly version: string;
  readonly expectedDigest: string;
}): Promise<void> {
  if (!(await pathExists(params.releaseDir))) {
    await rename(params.stagingDir, params.releaseDir);
    return;
  }
  const existingDigest = await computeSnapshotDigest(params.releaseDir);
  const existingReadonly = await verifySnapshotReadonlyPermissions(params.releaseDir);
  if (existingDigest.ok && existingDigest.digest === params.expectedDigest && existingReadonly) {
    await removeTreeSafely(params.stagingDir);
    return;
  }
  await swapDamagedReleaseAtomically(
    params.stagingDir,
    params.releaseDir,
    params.releasesRoot,
    params.version,
  );
}

async function pruneOldReleases(releasesRoot: string, activeVersion: string): Promise<void> {
  const entries = await readdir(releasesRoot, { withFileTypes: true });
  const candidates: Array<{ readonly name: string; readonly mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === activeVersion) continue;
    const info = await stat(join(releasesRoot, entry.name));
    candidates.push({ name: entry.name, mtimeMs: info.mtimeMs });
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of candidates.slice(MAX_KEPT_RELEASES - 1)) {
    await removeTreeSafely(join(releasesRoot, stale.name));
  }
}

async function stageReleaseSnapshot(
  paths: ResolvedInstallPaths,
  releasesRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{
  readonly version: string;
  readonly digest: string;
  readonly sourceCommit: string | null;
  readonly releaseDir: string;
}> {
  const stagingDir = join(
    releasesRoot,
    `.staging-${String(process.pid)}-${randomBytes(4).toString("hex")}`,
  );
  await mkdir(stagingDir, { recursive: true });
  try {
    await bundleGuardEntries(paths.sourceRoot, stagingDir);
    const rawHook = await readFile(join(paths.sourceRoot, "tools", "git-push-hooks", "pre-push"), "utf8");
    await mkdir(join(stagingDir, "git-push-hooks"), { recursive: true });
    const hookDest = join(stagingDir, "git-push-hooks", "pre-push");
    await writeFile(hookDest, rewriteScriptShebang(rawHook, paths.bashBin), "utf8");
    await chmod(hookDest, 0o555);

    const preManifestDigest = await computeSnapshotDigest(stagingDir, { requireManifest: false });
    if (!preManifestDigest.ok) {
      throw new Error(`打包快照校验失败：${preManifestDigest.reason}`);
    }
    const rev = await captureCommand(paths.realGit, ["rev-parse", "--short=8", "HEAD"], paths.sourceRoot, env);
    const sourceCommit = rev.exitCode === 0 && rev.stdout.trim().length > 0 ? rev.stdout.trim() : null;
    const version = `${sourceCommit ?? "nogit"}-${preManifestDigest.digest.slice(0, 8)}`;

    await writeFile(
      join(stagingDir, "manifest.json"),
      `${JSON.stringify({ version, sourceCommit }, null, 2)}\n`,
      "utf8",
    );
    const finalDigest = await computeSnapshotDigest(stagingDir);
    if (!finalDigest.ok) {
      throw new Error(`计算快照最终摘要失败：${finalDigest.reason}`);
    }
    await lockSnapshotReadonly(stagingDir);

    const releaseDir = join(releasesRoot, version);
    await commitStagedRelease({
      stagingDir,
      releaseDir,
      releasesRoot,
      version,
      expectedDigest: finalDigest.digest,
    });
    return { version, digest: finalDigest.digest, sourceCommit, releaseDir };
  } catch (err: unknown) {
    await removeTreeSafely(stagingDir);
    throw err;
  }
}

export async function installShims(params: InstallShimsParams = {}): Promise<InstallShimsResult> {
  const env = params.env ?? process.env;
  const paths = await resolveAllInstallPaths(params);
  const releasesRoot = join(paths.installDir, "releases");
  await mkdir(releasesRoot, { recursive: true });
  await chmod(paths.installDir, 0o755);
  await chmod(releasesRoot, 0o755);
  await mkdir(paths.binDir, { recursive: true });

  const { version, digest, sourceCommit, releaseDir } = await stageReleaseSnapshot(paths, releasesRoot, env);
  const gitShimPath = join(paths.binDir, "git");
  const ghShimPath = join(paths.binDir, "gh");
  const renderParams = {
    version,
    digest,
    bashBin: paths.bashBin,
    nodeBin: paths.nodeBin,
    realGit: paths.realGit,
    realGh: paths.realGh,
    gitleaksBin: paths.gitleaksBin,
    privateConfig: paths.privateConfig,
    gitShimPath,
    ghShimPath,
    releaseDir,
  };

  await writeAtomicFile(gitShimPath, renderGitLauncherScript(renderParams), 0o755);
  await writeAtomicFile(ghShimPath, renderGhLauncherScript(renderParams), 0o755);
  const currentLinkPath = join(paths.installDir, "current");
  await writeAtomicSymlink(currentLinkPath, join("releases", version));
  await pruneOldReleases(releasesRoot, version);
  const legacyMigration = await migrateLegacyShimsIfNeeded({
    legacyDir: paths.legacyInstallDir,
    installDir: paths.installDir,
    isDefaultBinDir: paths.isDefaultBinDir,
  });

  return {
    version,
    digest,
    sourceCommit,
    installDir: paths.installDir,
    releaseDir,
    currentLinkPath,
    gitShimPath,
    ghShimPath,
    legacyMigration,
    resolvedPaths: {
      bashBin: paths.bashBin,
      nodeBin: paths.nodeBin,
      realGit: paths.realGit,
      realGh: paths.realGh,
      gitleaksBin: paths.gitleaksBin,
      privateConfig: paths.privateConfig,
    },
  };
}
