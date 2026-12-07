import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build as viteBuild } from "vite";
import { compareCodeUnitOrder, isEnoentError } from "../check-shared.ts";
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
import { captureCommand } from "./types.ts";

const MAX_KEPT_RELEASES = 5;

export type { InstallShimsParams };

export interface InstallShimsResult {
  readonly version: string;
  readonly sourceCommit: string | null;
  readonly installDir: string;
  readonly releaseDir: string;
  readonly currentLinkPath: string;
  readonly gitShimPath: string;
  readonly ghShimPath: string;
  readonly resolvedPaths: {
    readonly bashBin: string;
    readonly nodeBin: string;
    readonly realGit: string;
    readonly realGh: string;
    readonly gitleaksBin: string;
    readonly privateConfig: string;
  };
}

async function listFilesRecursively(rootDir: string, prefix = ""): Promise<readonly string[]> {
  const entries = await readdir(join(rootDir, prefix), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursively(rootDir, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files.sort(compareCodeUnitOrder);
}

async function hashDirectoryContents(dir: string): Promise<string> {
  const hash = createHash("sha256");
  for (const rel of await listFilesRecursively(dir)) {
    hash.update(rel);
    hash.update("\0");
    hash.update(await readFile(join(dir, rel)));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 8);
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

async function isCompleteReleaseDir(releaseDir: string): Promise<boolean> {
  const required = [
    join(releaseDir, "check-git-push.mjs"),
    join(releaseDir, "check-outbound-github.mjs"),
    join(releaseDir, "git-push-shim.sh"),
    join(releaseDir, "git-push-hooks", "pre-push"),
  ];
  for (const file of required) {
    try {
      const info = await stat(file);
      if (!info.isFile()) return false;
    } catch (err: unknown) {
      if (isEnoentError(err)) return false;
      throw err;
    }
  }
  return true;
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
    await rm(join(releasesRoot, stale.name), { recursive: true, force: true });
  }
}

async function stageReleaseSnapshot(
  paths: ResolvedInstallPaths,
  releasesRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly version: string; readonly sourceCommit: string | null; readonly releaseDir: string }> {
  const stagingDir = join(
    releasesRoot,
    `.staging-${String(process.pid)}-${randomBytes(4).toString("hex")}`,
  );
  await mkdir(stagingDir, { recursive: true });
  try {
    await bundleGuardEntries(paths.sourceRoot, stagingDir);
    const rawShim = await readFile(join(paths.sourceRoot, "tools", "git-push-shim.sh"), "utf8");
    const rawHook = await readFile(join(paths.sourceRoot, "tools", "git-push-hooks", "pre-push"), "utf8");
    await writeFile(join(stagingDir, "git-push-shim.sh"), rewriteScriptShebang(rawShim, paths.bashBin), "utf8");
    await chmod(join(stagingDir, "git-push-shim.sh"), 0o755);
    await mkdir(join(stagingDir, "git-push-hooks"), { recursive: true });
    const hookDest = join(stagingDir, "git-push-hooks", "pre-push");
    await writeFile(hookDest, rewriteScriptShebang(rawHook, paths.bashBin), "utf8");
    await chmod(hookDest, 0o755);

    const contentHash = await hashDirectoryContents(stagingDir);
    const rev = await captureCommand(paths.realGit, ["rev-parse", "--short=8", "HEAD"], paths.sourceRoot, env);
    const sourceCommit = rev.exitCode === 0 && rev.stdout.trim().length > 0 ? rev.stdout.trim() : null;
    const version = `${sourceCommit ?? "nogit"}-${contentHash}`;
    const releaseDir = join(releasesRoot, version);

    await writeFile(
      join(stagingDir, "manifest.json"),
      `${JSON.stringify({ version, sourceCommit, installedAt: new Date().toISOString() }, null, 2)}\n`,
      "utf8",
    );

    if (await isCompleteReleaseDir(releaseDir)) {
      await rm(stagingDir, { recursive: true, force: true });
    } else {
      await rm(releaseDir, { recursive: true, force: true });
      await rename(stagingDir, releaseDir);
    }
    return { version, sourceCommit, releaseDir };
  } catch (err: unknown) {
    await rm(stagingDir, { recursive: true, force: true });
    throw err;
  }
}

export async function installShims(params: InstallShimsParams = {}): Promise<InstallShimsResult> {
  const env = params.env ?? process.env;
  const paths = await resolveAllInstallPaths(params);
  const releasesRoot = join(paths.installDir, "releases");
  await mkdir(releasesRoot, { recursive: true });
  await mkdir(paths.binDir, { recursive: true });

  const { version, sourceCommit, releaseDir } = await stageReleaseSnapshot(paths, releasesRoot, env);
  const gitShimPath = join(paths.binDir, "git");
  const ghShimPath = join(paths.binDir, "gh");
  const renderParams = {
    version,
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

  return {
    version,
    sourceCommit,
    installDir: paths.installDir,
    releaseDir,
    currentLinkPath,
    gitShimPath,
    ghShimPath,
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
