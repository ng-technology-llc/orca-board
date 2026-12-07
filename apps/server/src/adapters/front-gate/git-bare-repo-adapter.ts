import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256Hex, type GitBranchName } from "@orca-board/contract";
import type { HerdrClientPort } from "../herdr-types.ts";
import {
  inspectRawDiffEntries,
  parseBundleListHeads,
  parseCommitDiffAddedLines,
  parseRawDiffTreeZ,
  runGitCommand,
} from "./git-bare-repo-helpers.ts";
import type {
  BareCommitInspection,
  GitBareRepoPort,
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
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return false;
    }
    throw err;
  }
}

async function ensureBareStagingRepo(
  ctx: GitExecCtx,
  bareRepoDir: string,
  remoteUrl: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  await mkdir(bareRepoDir, { recursive: true, mode: 0o700 });
  const headExists = await pathExists(join(bareRepoDir, "HEAD"));
  if (!headExists) {
    const initRes = await runGitCommand({ ...ctx, args: ["init", "--bare", bareRepoDir], cwd: bareRepoDir });
    if (initRes.code !== 0) {
      return { ok: false, reason: `git_init_bare_failed:${initRes.stderr.slice(0, 120)}` };
    }
    await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "config", "core.hooksPath", "/dev/null"], cwd: bareRepoDir });
  }
  const setRemote = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "remote", "set-url", "origin", remoteUrl], cwd: bareRepoDir });
  if (setRemote.code !== 0) {
    const addRemote = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "remote", "add", "origin", remoteUrl], cwd: bareRepoDir });
    if (addRemote.code !== 0) {
      return { ok: false, reason: `git_remote_origin_failed:${addRemote.stderr.slice(0, 120)}` };
    }
  }
  const fetchRes = await runGitCommand({
    ...ctx,
    args: ["-C", bareRepoDir, "fetch", "--prune", "--no-tags", "origin", "+refs/heads/*:refs/remotes/origin/*"],
    cwd: bareRepoDir,
  });
  return fetchRes.code === 0
    ? { ok: true }
    : { ok: false, reason: `git_fetch_origin_failed:${fetchRes.stderr.slice(0, 120)}` };
}

async function inspectSingleCommit(
  ctx: GitExecCtx,
  bareRepoDir: string,
  sha: string,
): Promise<BareCommitInspection> {
  const format = `%an${FIELD_SEP}%ae${FIELD_SEP}%cn${FIELD_SEP}%ce${FIELD_SEP}%P${FIELD_SEP}%B`;
  const metaRes = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "show", "-s", `--format=${format}`, sha], cwd: bareRepoDir });
  const parts = metaRes.stdout.toString("utf8").split(FIELD_SEP);
  const parents = (parts[4] ?? "").trim().split(/\s+/u).filter((p) => p.length > 0);
  const message = parts.slice(5).join(FIELD_SEP).trimEnd();

  const rawDiffRes = await runGitCommand({
    ...ctx,
    args: ["-C", bareRepoDir, "diff-tree", "--no-commit-id", "-r", "-m", "--root", "--raw", "-z", sha],
    cwd: bareRepoDir,
  });
  const changedFiles = await inspectRawDiffEntries({
    ...ctx,
    bareRepoDir,
    entries: parseRawDiffTreeZ(rawDiffRes.stdout),
  });

  const patchRes = await runGitCommand({
    ...ctx,
    args: ["-C", bareRepoDir, "diff-tree", "--no-commit-id", "-p", "-m", "--root", "--unified=0", sha],
    cwd: bareRepoDir,
  });
  return {
    sha,
    authorName: parts[0] ?? "",
    authorEmail: parts[1] ?? "",
    committerName: parts[2] ?? "",
    committerEmail: parts[3] ?? "",
    message,
    isMerge: parents.length > 1,
    changedFiles,
    addedLines: parseCommitDiffAddedLines(sha.slice(0, 7), patchRes.stdout.toString("utf8")),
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
  const expectedRef = `refs/heads/${branch}`;
  if (heads.length !== 1 || heads[0] !== expectedRef) {
    await rm(workDir, { recursive: true, force: true });
    return {
      ok: false,
      kind: "disallowed_ref",
      reason: `expected_single_branch_ref:${expectedRef}`,
      location: heads.length > 0 ? heads.join(",") : "bundle:empty",
    };
  }
  return { ok: true, workDir, bundleFile, heads };
}

async function collectCommitsForStagingRef(
  ctx: GitExecCtx,
  bareRepoDir: string,
  stagingRef: string,
): Promise<{ readonly headSha: string | null; readonly commits: readonly BareCommitInspection[] }> {
  const headRes = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "rev-parse", stagingRef], cwd: bareRepoDir });
  const headSha = headRes.code === 0 ? headRes.stdout.toString("utf8").trim() : null;
  const revListRes = await runGitCommand({
    ...ctx,
    args: ["-C", bareRepoDir, "rev-list", "--reverse", stagingRef, "--not", "--remotes=origin"],
    cwd: bareRepoDir,
  });
  const shas = revListRes.stdout
    .toString("utf8")
    .split(/\r?\n/u)
    .map((s) => s.trim())
    .filter((s) => s.length === 40);
  const commits: BareCommitInspection[] = [];
  for (const sha of shas) {
    commits.push(await inspectSingleCommit(ctx, bareRepoDir, sha));
  }
  return { headSha, commits };
}

function createPushStagingFn(
  ctx: GitExecCtx,
  bareRepoDir: string,
  stagingRef: string,
): (params: { readonly branch: GitBranchName; readonly forceWithLease: boolean }) => Promise<
  { readonly ok: true } | { readonly ok: false; readonly reason: string }
> {
  return async ({ branch, forceWithLease }) => {
    const pushArgs = ["-C", bareRepoDir, "push"];
    if (forceWithLease) pushArgs.push("--force-with-lease");
    pushArgs.push("origin", `${stagingRef}:refs/heads/${branch}`);
    const res = await runGitCommand({ ...ctx, args: pushArgs, cwd: bareRepoDir });
    return res.code === 0
      ? { ok: true }
      : { ok: false, reason: res.stderr.length > 0 ? res.stderr.slice(0, 180) : "git_push_failed" };
  };
}

async function prepareBundleInBareRepo(
  ctx: GitExecCtx,
  stateDir: string,
  params: {
    readonly projectId: string;
    readonly remoteUrl: string;
    readonly branch: GitBranchName;
    readonly bundleBytes: Buffer;
  },
): Promise<PrepareBundleResult> {
  const tmpRoot = join(stateDir, "front-gate", "tmp");
  const bareRoot = join(stateDir, "front-gate", "bare");
  await mkdir(tmpRoot, { recursive: true, mode: 0o700 });
  await mkdir(bareRoot, { recursive: true, mode: 0o700 });

  const staged = await stageBundleFile(ctx, tmpRoot, params.branch, params.bundleBytes);
  if (!staged.ok) return staged;

  const bareRepoDir = join(bareRoot, `${sha256Hex(params.projectId).slice(0, 24)}.git`);
  const bareReady = await ensureBareStagingRepo(ctx, bareRepoDir, params.remoteUrl);
  if (!bareReady.ok) {
    await rm(staged.workDir, { recursive: true, force: true });
    return { ok: false, kind: "upstream_failed", reason: bareReady.reason, location: "origin" };
  }

  const verifyRes = await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "bundle", "verify", staged.bundleFile], cwd: bareRepoDir });
  if (verifyRes.code !== 0) {
    await rm(staged.workDir, { recursive: true, force: true });
    return { ok: false, kind: "invalid_bundle", reason: "git_bundle_verify_failed", location: "bundle" };
  }

  const stagingRef = `refs/orca-staging/${randomBytes(8).toString("hex")}`;
  const cleanup = async (): Promise<void> => {
    await runGitCommand({ ...ctx, args: ["-C", bareRepoDir, "update-ref", "-d", stagingRef], cwd: bareRepoDir });
    await rm(staged.workDir, { recursive: true, force: true });
  };
  const fetchRes = await runGitCommand({
    ...ctx,
    args: ["-C", bareRepoDir, "fetch", "--no-tags", staged.bundleFile, `refs/heads/${params.branch}:${stagingRef}`],
    cwd: bareRepoDir,
  });
  if (fetchRes.code !== 0) {
    await cleanup();
    return { ok: false, kind: "invalid_bundle", reason: "git_bundle_fetch_failed", location: "bundle" };
  }

  const { headSha, commits } = await collectCommitsForStagingRef(ctx, bareRepoDir, stagingRef);
  return {
    ok: true,
    prepared: {
      bareRepoDir,
      stagingRef,
      bundleHeads: staged.heads,
      headSha,
      commits,
      cleanup,
      pushStagingRef: createPushStagingFn(ctx, bareRepoDir, stagingRef),
    },
  };
}

export function createGitBareRepoAdapter(
  options: CreateGitBareRepoAdapterOptions,
): GitBareRepoPort {
  const ctx: GitExecCtx = {
    gitBin: options.gitBin,
    env: options.env ?? process.env,
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
  };
  const remoteTimeoutSeconds = options.remoteExecTimeoutSeconds ?? 30;

  return {
    async fetchBundleFromMachine(params) {
      if (options.herdrClient === undefined) {
        return { ok: false, kind: "unreachable", reason: "herdr_client_not_configured" };
      }
      const refSpec =
        params.baseRef !== undefined
          ? `${params.baseRef}..refs/heads/${params.branch}`
          : `refs/heads/${params.branch}`;
      try {
        const res = await options.herdrClient.execOnMachine({
          machineName: params.hcMachineName,
          machineCode: params.machineCode,
          cwd: params.repoPath,
          argv: ["git", "bundle", "create", "-", refSpec],
          timeoutSeconds: remoteTimeoutSeconds,
        });
        if (res.timed_out) return { ok: false, kind: "unreachable", reason: "remote_bundle_timeout" };
        if (res.code !== 0) return { ok: false, kind: "failed", reason: `remote_bundle_exit_${String(res.code)}` };
        return { ok: true, bundleBytes: Buffer.from(res.stdout, "base64") };
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : String(err);
        return { ok: false, kind: "unreachable", reason: reason.slice(0, 180) };
      }
    },

    prepareAndInspectBundle: (params) => prepareBundleInBareRepo(ctx, options.stateDir, params),
  };
}
