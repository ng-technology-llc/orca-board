import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_MAX_PUSH_COMMITS,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  DEFAULT_MAX_TOTAL_DIFF_BYTES,
  sha256Hex,
  type GitBranchName,
} from "@orca-board/contract";
import {
  captureReadOnlyGitBuffer,
  extractGitRangeContent,
  type ExtractedGitCommit,
} from "@orca-board/leak-scan";
import type { HerdrClientPort } from "../herdr-types.ts";
import {
  isLfsPointerBuffer,
  parseBundleListHeads,
  parseRemoteDefaultBranch,
  runGitCommand,
} from "./git-bare-repo-helpers.ts";
import type {
  BareCommitInspection,
  GitBareRepoPort,
  OutboundVirtualFile,
  PrepareBundleResult,
} from "./outbound-types.ts";

export interface CreateGitBareRepoAdapterOptions {
  readonly gitBin: string;
  readonly stateDir: string;
  readonly herdrClient?: HerdrClientPort;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly remoteExecTimeoutSeconds?: number;
  readonly gitTimeoutMs?: number;
}

const DEFAULT_GIT_TIMEOUT_MS = 60_000;

interface GitExecCtx {
  readonly gitBin: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return false;
    throw err;
  }
}

async function ensureBareOriginMirror(
  ctx: GitExecCtx,
  bareRepoDir: string,
  remoteUrl: string,
): Promise<{ readonly ok: true; readonly remoteDefaultBranch: string | null } | { readonly ok: false; readonly reason: string }> {
  await mkdir(bareRepoDir, { recursive: true, mode: 0o700 });
  if (!(await pathExists(join(bareRepoDir, "HEAD")))) {
    const initRes = await runGitCommand({ ...ctx, args: ["init", "--bare", bareRepoDir], cwd: bareRepoDir });
    if (initRes.code !== 0) return { ok: false, reason: "git_init_bare_failed" };
    await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "config", "core.hooksPath", "/dev/null"], cwd: bareRepoDir });
  }
  const setRemote = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "remote", "set-url", "origin", remoteUrl], cwd: bareRepoDir });
  if (setRemote.code !== 0) {
    const addRemote = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "remote", "add", "origin", remoteUrl], cwd: bareRepoDir });
    if (addRemote.code !== 0) return { ok: false, reason: "git_remote_origin_failed" };
  }
  const fetchRes = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "fetch", "--prune", "--no-tags", "origin", "+refs/heads/*:refs/remotes/origin/*"], cwd: bareRepoDir });
  if (fetchRes.code !== 0) return { ok: false, reason: "git_fetch_origin_failed" };
  const symrefRes = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "ls-remote", "--symref", "origin", "HEAD"], cwd: bareRepoDir });
  return { ok: true, remoteDefaultBranch: symrefRes.code === 0 ? parseRemoteDefaultBranch(symrefRes.stdout.toString("utf8")) : null };
}

/** Extracts `.gitleaks.toml` strictly from trusted `origin` default branch (never from the AI bundle). */
async function extractTrustedOriginGitleaksConfig(
  ctx: GitExecCtx,
  originMirrorDir: string,
  remoteDefaultBranch: string | null,
  workDir: string,
): Promise<string | null> {
  const candidates = remoteDefaultBranch !== null ? [remoteDefaultBranch] : ["main", "master"];
  for (const branch of candidates) {
    const res = await captureReadOnlyGitBuffer(ctx.gitBin, ["cat-file", "blob", `refs/remotes/origin/${branch}:.gitleaks.toml`], originMirrorDir, ctx.env);
    if (res.exitCode === 0 && res.stdout.length > 0 && res.stdout.length <= 256 * 1024) {
      const cfgPath = join(workDir, "origin-gitleaks.toml");
      await writeFile(cfgPath, res.stdout, { mode: 0o600 });
      return cfgPath;
    }
  }
  return null;
}

async function createQuarantineBareRepo(
  ctx: GitExecCtx,
  workDir: string,
  originMirrorDir: string,
  remoteUrl: string,
): Promise<{ readonly ok: true; readonly quarantineDir: string } | { readonly ok: false; readonly reason: string }> {
  const quarantineDir = join(workDir, "quarantine.git");
  const initRes = await runGitCommand({ ...ctx, args: ["init", "--bare", quarantineDir], cwd: workDir });
  if (initRes.code !== 0) return { ok: false, reason: "git_quarantine_init_failed" };
  await runGitCommand({ ...ctx, args: ["-C", quarantineDir, "config", "core.hooksPath", "/dev/null"], cwd: quarantineDir });
  const addRemote = await runGitCommand({ ...ctx, args: ["-C", quarantineDir, "remote", "add", "origin", remoteUrl], cwd: quarantineDir });
  if (addRemote.code !== 0) return { ok: false, reason: "git_quarantine_remote_failed" };

  await mkdir(join(quarantineDir, "objects", "info"), { recursive: true, mode: 0o700 });
  await writeFile(join(quarantineDir, "objects", "info", "alternates"), `${join(originMirrorDir, "objects")}\n`, { mode: 0o600 });

  const refsRes = await runGitCommand({
    ...ctx,
    args: ["-C", originMirrorDir, "for-each-ref", "--format=create %(refname) %(objectname)", "refs/remotes/origin"],
    cwd: originMirrorDir,
  });
  const refUpdates = refsRes.stdout.toString("utf8").trim();
  if (refUpdates.length > 0) {
    const syncRes = await runGitCommand({
      ...ctx, args: ["-C", quarantineDir, "update-ref", "--stdin"], cwd: quarantineDir, stdinText: `${refUpdates}\n`,
    });
    if (syncRes.code !== 0) return { ok: false, reason: "git_quarantine_refs_failed" };
  }
  return { ok: true, quarantineDir };
}

function mapExtractedCommit(commit: ExtractedGitCommit): BareCommitInspection {
  return {
    sha: commit.sha,
    authorName: commit.authorName,
    authorEmail: commit.authorEmail,
    committerName: commit.committerName,
    committerEmail: commit.committerEmail,
    message: commit.message,
    isMerge: commit.parents.length > 1,
    changedFiles: commit.changedFiles.map((f) => ({
      mode: f.newMode,
      path: f.path,
      ...(f.oldPath !== undefined ? { oldPath: f.oldPath } : {}),
      status: f.status,
      sizeBytes: f.sizeBytes ?? 0,
      isBinary: f.isBinary === true,
      isLfsPointer: isLfsPointerBuffer(f.bytes),
    })),
  };
}

async function stageBundleFile(
  ctx: GitExecCtx,
  tmpRoot: string,
  branch: GitBranchName,
  bundleBytes: Buffer,
): Promise<
  | { readonly ok: true; readonly workDir: string; readonly bundleFile: string; readonly heads: readonly string[] }
  | { readonly ok: false; readonly kind: "invalid_bundle" | "disallowed_ref"; readonly reason: string; readonly location: string }
> {
  const workDir = await mkdtemp(join(tmpRoot, "bundle-"));
  await chmod(workDir, 0o700);
  const bundleFile = join(workDir, "upload.bundle");
  await writeFile(bundleFile, bundleBytes, { mode: 0o600 });
  const listRes = await runGitCommand({ ...ctx, args: ["bundle", "list-heads", bundleFile], cwd: workDir });
  if (listRes.code !== 0) {
    await rm(workDir, { recursive: true, force: true });
    return { ok: false, kind: "invalid_bundle", reason: "git_bundle_list_heads_failed", location: "bundle" };
  }
  const heads = parseBundleListHeads(listRes.stdout.toString("utf8"));
  if (heads.length !== 1 || heads[0] !== `refs/heads/${branch}`) {
    await rm(workDir, { recursive: true, force: true });
    return { ok: false, kind: "disallowed_ref", reason: "git_disallowed_bundle_refs", location: "bundle:refs" };
  }
  return { ok: true, workDir, bundleFile, heads };
}

function mapLimitFailure(limitKind: "max_commits" | "max_file_bytes" | "max_total_bytes" | undefined): {
  readonly reason: string;
  readonly location: string;
} {
  if (limitKind === "max_commits") return { reason: "git_commit_limit_exceeded", location: "bundle:commit_limit" };
  if (limitKind === "max_file_bytes") return { reason: "git_single_file_limit_exceeded", location: "bundle:file_size_limit" };
  return { reason: "git_total_size_limit_exceeded", location: "bundle:total_size_limit" };
}

async function fetchAndExtractQuarantine(params: {
  readonly ctx: GitExecCtx;
  readonly quarantineDir: string;
  readonly bundleFile: string;
  readonly branch: GitBranchName;
  readonly bundleHeads: readonly string[];
  readonly maxSingleFileBytes: number;
  readonly maxTotalDiffBytes: number;
  readonly maxPushCommits: number;
}): Promise<
  | {
      readonly ok: true;
      readonly stagingRef: string;
      readonly headSha: string | null;
      readonly commits: readonly BareCommitInspection[];
      readonly virtualFiles: readonly OutboundVirtualFile[];
    }
  | { readonly ok: false; readonly reason: string; readonly location: string }
> {
  const { ctx, quarantineDir } = params;
  const verifyRes = await runGitCommand({ ...ctx, args: ["-C", quarantineDir, "bundle", "verify", params.bundleFile], cwd: quarantineDir });
  if (verifyRes.code !== 0) return { ok: false, reason: "git_bundle_verify_failed", location: "bundle" };

  const stagingRef = `refs/orca-staging/${randomBytes(8).toString("hex")}`;
  const fetchRes = await runGitCommand({
    ...ctx, args: ["-C", quarantineDir, "fetch", "--no-tags", params.bundleFile, `refs/heads/${params.branch}:${stagingRef}`], cwd: quarantineDir,
  });
  if (fetchRes.code !== 0) return { ok: false, reason: "git_bundle_fetch_failed", location: "bundle" };

  const headRes = await runGitCommand({ ...ctx, args: ["-C", quarantineDir, "rev-parse", stagingRef], cwd: quarantineDir });
  const headSha = headRes.code === 0 ? headRes.stdout.toString("utf8").trim() : null;

  // Delegate all commit/path/blob/UTF-16/binary/ref extraction to @orca-board/leak-scan.
  const extracted = await extractGitRangeContent({
    gitBin: ctx.gitBin, cwd: quarantineDir, env: ctx.env,
    revArgs: [stagingRef, "--not", "--remotes=origin"], refNames: [params.branch, ...params.bundleHeads],
    limits: { maxCommits: params.maxPushCommits, maxFileBytes: params.maxSingleFileBytes, maxTotalBytes: params.maxTotalDiffBytes },
  });
  if (!extracted.ok) {
    if (extracted.code === "limit_exceeded") return { ok: false, ...mapLimitFailure(extracted.limitKind) };
    return { ok: false, reason: "git_extract_failed", location: "bundle" };
  }
  return { ok: true, stagingRef, headSha, commits: extracted.commits.map(mapExtractedCommit), virtualFiles: extracted.virtualFiles };
}

async function prepareBundleInBareRepo(
  ctx: GitExecCtx,
  stateDir: string,
  params: {
    readonly projectId: string;
    readonly remoteUrl: string;
    readonly branch: GitBranchName;
    readonly bundleBytes: Buffer;
    readonly maxSingleFileBytes?: number;
    readonly maxTotalDiffBytes?: number;
    readonly maxPushCommits?: number;
  },
): Promise<PrepareBundleResult> {
  const tmpRoot = join(stateDir, "front-gate", "tmp");
  const bareRoot = join(stateDir, "front-gate", "bare");
  await mkdir(tmpRoot, { recursive: true, mode: 0o700 });
  await mkdir(bareRoot, { recursive: true, mode: 0o700 });

  const staged = await stageBundleFile(ctx, tmpRoot, params.branch, params.bundleBytes);
  if (!staged.ok) return staged;
  const cleanup = async (): Promise<void> => { await rm(staged.workDir, { recursive: true, force: true }); };

  const originMirrorDir = join(bareRoot, `${sha256Hex(params.projectId).slice(0, 24)}.git`);
  const mirrorReady = await ensureBareOriginMirror(ctx, originMirrorDir, params.remoteUrl);
  if (!mirrorReady.ok) { await cleanup(); return { ok: false, kind: "upstream_failed", reason: mirrorReady.reason, location: "origin" }; }

  const quarantine = await createQuarantineBareRepo(ctx, staged.workDir, originMirrorDir, params.remoteUrl);
  if (!quarantine.ok) { await cleanup(); return { ok: false, kind: "upstream_failed", reason: quarantine.reason, location: "origin" }; }

  const trustedGitleaksConfigPath = await extractTrustedOriginGitleaksConfig(
    ctx, originMirrorDir, mirrorReady.remoteDefaultBranch, staged.workDir,
  );
  const inspected = await fetchAndExtractQuarantine({
    ctx, quarantineDir: quarantine.quarantineDir, bundleFile: staged.bundleFile,
    branch: params.branch, bundleHeads: staged.heads,
    maxSingleFileBytes: params.maxSingleFileBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES,
    maxTotalDiffBytes: params.maxTotalDiffBytes ?? DEFAULT_MAX_TOTAL_DIFF_BYTES,
    maxPushCommits: params.maxPushCommits ?? DEFAULT_MAX_PUSH_COMMITS,
  });
  if (!inspected.ok) { await cleanup(); return { ok: false, kind: "invalid_bundle", reason: inspected.reason, location: inspected.location }; }

  return {
    ok: true,
    prepared: {
      remoteDefaultBranch: mirrorReady.remoteDefaultBranch,
      bundleHeads: staged.heads,
      headSha: inspected.headSha,
      commits: inspected.commits,
      virtualFiles: inspected.virtualFiles,
      trustedGitleaksConfigPath,
      cleanup,
      pushStagingRef: async ({ branch, forceWithLease }) => {
        const args = ["-C", quarantine.quarantineDir, "push", ...(forceWithLease ? ["--force-with-lease"] : []), "origin", `${inspected.stagingRef}:refs/heads/${branch}`];
        const res = await runGitCommand({ ...ctx, args, cwd: quarantine.quarantineDir });
        return res.code === 0 ? { ok: true } : { ok: false, reason: "git_push_failed" };
      },
    },
  };
}

export function createGitBareRepoAdapter(options: CreateGitBareRepoAdapterOptions): GitBareRepoPort {
  const ctx: GitExecCtx = { gitBin: options.gitBin, env: options.env ?? process.env, timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS };
  const remoteTimeoutSeconds = options.remoteExecTimeoutSeconds ?? 30;
  return {
    async fetchBundleFromMachine(params) {
      if (options.herdrClient === undefined) return { ok: false, kind: "unreachable", reason: "herdr_client_not_configured" };
      const refSpec = params.baseRef !== undefined ? `${params.baseRef}..refs/heads/${params.branch}` : `refs/heads/${params.branch}`;
      try {
        const res = await options.herdrClient.execOnMachine({
          machineName: params.hcMachineName, machineCode: params.machineCode,
          cwd: params.repoPath, argv: ["git", "bundle", "create", "-", refSpec], timeoutSeconds: remoteTimeoutSeconds,
        });
        if (res.timed_out) return { ok: false, kind: "unreachable", reason: "remote_bundle_timeout" };
        if (res.code !== 0) return { ok: false, kind: "failed", reason: `remote_bundle_exit_${String(res.code)}` };
        return { ok: true, bundleBytes: Buffer.from(res.stdout, "base64") };
      } catch (err: unknown) {
        return { ok: false, kind: "unreachable", reason: err instanceof Error && err.name === "AbortError" ? "remote_bundle_timeout" : "remote_bundle_unreachable" };
      }
    },
    prepareAndInspectBundle: (params) => prepareBundleInBareRepo(ctx, options.stateDir, params),
  };
}
