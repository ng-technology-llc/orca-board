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
import type { HerdrClientPort } from "../herdr-types.ts";
import {
  inspectRawDiffEntries,
  parseBundleListHeads,
  parseCommitDiffAddedLines,
  parseRawDiffTreeZ,
  parseRemoteDefaultBranch,
  runGitCommand,
} from "./git-bare-repo-helpers.ts";
import type { BareCommitInspection, GitBareRepoPort, PrepareBundleResult } from "./outbound-types.ts";

export interface CreateGitBareRepoAdapterOptions {
  readonly gitBin: string;
  readonly stateDir: string;
  readonly herdrClient?: HerdrClientPort;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly remoteExecTimeoutSeconds?: number;
  readonly gitTimeoutMs?: number;
}

const DEFAULT_GIT_TIMEOUT_MS = 60_000;
const FIELD_SEP = "\u001f";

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
  const fetchRes = await runGitCommand({
    ...ctx,
    args: ["-C", bareRepoDir, "fetch", "--prune", "--no-tags", "origin", "+refs/heads/*:refs/remotes/origin/*"],
    cwd: bareRepoDir,
  });
  if (fetchRes.code !== 0) return { ok: false, reason: "git_fetch_origin_failed" };
  const symrefRes = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "ls-remote", "--symref", "origin", "HEAD"], cwd: bareRepoDir });
  return {
    ok: true,
    remoteDefaultBranch: symrefRes.code === 0 ? parseRemoteDefaultBranch(symrefRes.stdout.toString("utf8")) : null,
  };
}

/**
 * Creates a per-request quarantine bare repository sharing `origin` objects
 * read-only via `objects/info/alternates`. Unpushed bundle objects live strictly
 * inside `workDir` and are physically wiped in `cleanup()`.
 */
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

async function inspectSingleCommit(params: {
  readonly ctx: GitExecCtx;
  readonly bareRepoDir: string;
  readonly sha: string;
  readonly maxSingleFileBytes: number;
  readonly remainingTotalBytes: number;
}): Promise<
  | { readonly ok: true; readonly commit: BareCommitInspection; readonly bytesAdded: number }
  | { readonly ok: false; readonly reason: string; readonly location: string }
> {
  const { ctx, bareRepoDir, sha } = params;
  const format = `%an${FIELD_SEP}%ae${FIELD_SEP}%cn${FIELD_SEP}%ce${FIELD_SEP}%P${FIELD_SEP}%B`;
  const metaRes = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "show", "-s", `--format=${format}`, sha], cwd: bareRepoDir });
  const parts = metaRes.stdout.toString("utf8").split(FIELD_SEP);
  const parents = (parts[4] ?? "").trim().split(/\s+/u).filter((p) => p.length > 0);
  const message = parts.slice(5).join(FIELD_SEP).trimEnd();

  const rawDiffRes = await runGitCommand({
    ...ctx, args: ["-C", bareRepoDir, "diff-tree", "--no-commit-id", "-r", "-m", "--root", "--raw", "-z", sha], cwd: bareRepoDir,
  });
  const inspected = await inspectRawDiffEntries({
    ...ctx, bareRepoDir, entries: parseRawDiffTreeZ(rawDiffRes.stdout),
    maxSingleFileBytes: params.maxSingleFileBytes, remainingTotalBytes: params.remainingTotalBytes,
  });
  if (inspected.limitExceeded !== null) {
    return {
      ok: false,
      reason: inspected.limitExceeded === "single_file" ? "git_single_file_limit_exceeded" : "git_total_size_limit_exceeded",
      location: inspected.limitExceeded === "single_file" ? "bundle:file_size_limit" : "bundle:total_size_limit",
    };
  }
  const patchRes = await runGitCommand({
    ...ctx, args: ["-C", bareRepoDir, "diff-tree", "--no-commit-id", "-p", "-m", "--root", "--unified=0", sha],
    cwd: bareRepoDir, maxStdoutBytes: params.remainingTotalBytes + 65_536,
  });
  if (patchRes.truncated === true) return { ok: false, reason: "git_total_size_limit_exceeded", location: "bundle:total_size_limit" };
  return {
    ok: true,
    bytesAdded: inspected.bytesAdded,
    commit: {
      sha, authorName: parts[0] ?? "", authorEmail: parts[1] ?? "",
      committerName: parts[2] ?? "", committerEmail: parts[3] ?? "",
      message, isMerge: parents.length > 1, changedFiles: inspected.files,
      addedLines: parseCommitDiffAddedLines(sha.slice(0, 7), patchRes.stdout.toString("utf8")),
    },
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

async function fetchAndInspectQuarantine(params: {
  readonly ctx: GitExecCtx;
  readonly quarantineDir: string;
  readonly bundleFile: string;
  readonly branch: GitBranchName;
  readonly maxSingleFileBytes: number;
  readonly maxTotalDiffBytes: number;
  readonly maxPushCommits: number;
}): Promise<
  | { readonly ok: true; readonly stagingRef: string; readonly headSha: string | null; readonly commits: readonly BareCommitInspection[] }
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
  const revListRes = await runGitCommand({
    ...ctx, args: ["-C", quarantineDir, "rev-list", "--reverse", stagingRef, "--not", "--remotes=origin"], cwd: quarantineDir,
  });
  const shas = revListRes.stdout.toString("utf8").split(/\r?\n/u).map((s) => s.trim()).filter((s) => s.length === 40);
  if (shas.length > params.maxPushCommits) return { ok: false, reason: "git_commit_limit_exceeded", location: "bundle:commit_limit" };

  const commits: BareCommitInspection[] = [];
  let remainingBytes = params.maxTotalDiffBytes;
  for (const sha of shas) {
    const res = await inspectSingleCommit({
      ctx, bareRepoDir: quarantineDir, sha,
      maxSingleFileBytes: params.maxSingleFileBytes, remainingTotalBytes: remainingBytes,
    });
    if (!res.ok) return res;
    remainingBytes = Math.max(0, remainingBytes - res.bytesAdded);
    commits.push(res.commit);
  }
  return { ok: true, stagingRef, headSha, commits };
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

  const inspected = await fetchAndInspectQuarantine({
    ctx, quarantineDir: quarantine.quarantineDir, bundleFile: staged.bundleFile, branch: params.branch,
    maxSingleFileBytes: params.maxSingleFileBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES,
    maxTotalDiffBytes: params.maxTotalDiffBytes ?? DEFAULT_MAX_TOTAL_DIFF_BYTES,
    maxPushCommits: params.maxPushCommits ?? DEFAULT_MAX_PUSH_COMMITS,
  });
  if (!inspected.ok) { await cleanup(); return { ok: false, kind: "invalid_bundle", reason: inspected.reason, location: inspected.location }; }

  return {
    ok: true,
    prepared: {
      bareRepoDir: quarantine.quarantineDir, stagingRef: inspected.stagingRef,
      remoteDefaultBranch: mirrorReady.remoteDefaultBranch, bundleHeads: staged.heads,
      headSha: inspected.headSha, commits: inspected.commits, cleanup,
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
