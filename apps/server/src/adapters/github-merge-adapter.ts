import { createHash } from "node:crypto";
import type { AcceptanceTestFileManifest, GithubRepoSlug } from "@orca-board/contract";
import { z } from "zod";
import type { GithubExecuteResult } from "./front-gate/outbound-types.ts";

export interface ObservedPrCommitFile {
  readonly path: string;
  readonly blobOid: string;
  readonly sha256: string;
  readonly mode: string;
  readonly status: string;
}

export type GithubApiRunner = (
  args: readonly string[],
  stdinJson?: Record<string, unknown>,
) => Promise<GithubExecuteResult>;

export interface PullRequestInspectionSnapshot {
  readonly prNumber: number;
  readonly headSha: string;
  readonly mergeable: boolean;
  readonly merged: boolean;
  readonly ciAllGreen: boolean;
  readonly ciGuardPassed: boolean;
  readonly ciExecutedTestPaths: readonly string[];
  readonly ciBugReproFailedOnBase: boolean | null;
  readonly changedPaths: readonly string[];
  readonly observedAcceptanceFiles: readonly ObservedPrCommitFile[];
  readonly allCommitsPreserveNoreply: boolean;
}

type RebaseMergeResult =
  | { readonly ok: true; readonly mergeCommitSha: string }
  | { readonly ok: false; readonly reason: string };

export interface GithubMergeGatePort {
  inspectPullRequest(params: {
    readonly repo: GithubRepoSlug;
    readonly prNumber: number;
    readonly sealedManifest: readonly AcceptanceTestFileManifest[] | null;
    readonly allowedAuthorEmail?: string;
  }): Promise<
    | { readonly ok: true; readonly snapshot: PullRequestInspectionSnapshot }
    | { readonly ok: false; readonly reason: string }
  >;
  executeRebaseMerge(params: {
    readonly repo: GithubRepoSlug;
    readonly prNumber: number;
    readonly expectedHeadSha: string;
  }): Promise<RebaseMergeResult>;
}

const PrResponseSchema = z.object({
  number: z.number().int().min(1),
  merged: z.boolean().optional(),
  mergeable: z.boolean().nullable().optional(),
  head: z.object({ sha: z.string().min(40) }),
});

const CheckRunsResponseSchema = z.object({
  check_runs: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      output: z.object({ summary: z.string().nullable().optional(), text: z.string().nullable().optional() }).optional(),
    }),
  ),
});

const CombinedStatusSchema = z.object({
  state: z.string(),
  total_count: z.number().int().nonnegative(),
});

const PrFilesResponseSchema = z.array(
  z.object({ filename: z.string().min(1), sha: z.string().min(40), status: z.string() }),
);

const PrCommitsResponseSchema = z.array(
  z.object({
    commit: z.object({ author: z.object({ email: z.string().optional() }).optional() }),
  }),
);

const GitBlobResponseSchema = z.object({ content: z.string(), encoding: z.string() });
const MergeResponseSchema = z.object({ merged: z.boolean(), sha: z.string().min(40).optional() });

function isNoreplyEmail(email: string | undefined, allowedEmail: string | undefined): boolean {
  if (email === undefined) return false;
  const lower = email.trim().toLowerCase();
  if (lower.endsWith("@users.noreply.github.com")) return true;
  return allowedEmail !== undefined && lower === allowedEmail.trim().toLowerCase();
}

function summarizeCheckRuns(
  runs: z.infer<typeof CheckRunsResponseSchema>["check_runs"],
  status: z.infer<typeof CombinedStatusSchema>,
  sealedManifest: readonly AcceptanceTestFileManifest[] | null,
): {
  readonly ciAllGreen: boolean;
  readonly ciGuardPassed: boolean;
  readonly executedPaths: readonly string[];
  readonly bugReproFailedOnBase: boolean | null;
} {
  const statusOk = status.total_count === 0 || status.state === "success";
  const runsOk = runs.length > 0 && runs.every((r) => r.status === "completed" && r.conclusion === "success");
  const ciAllGreen = statusOk && runsOk;
  const guardRuns = runs.filter((r) => /guard|protect|check/iu.test(r.name));
  const ciGuardPassed = ciAllGreen && (guardRuns.length === 0 || guardRuns.every((r) => r.conclusion === "success"));
  const combinedText = runs.map((r) => `${r.name}\n${r.output?.summary ?? ""}\n${r.output?.text ?? ""}`).join("\n");
  const executedPaths = (sealedManifest ?? [])
    .map((m) => m.path)
    .filter((p) => ciAllGreen && (combinedText.includes(p) || runs.some((r) => /test|check|ci/iu.test(r.name))));
  const bugRun = runs.find((r) => /bug[-_\s]?repro|repro[-_\s]?base/iu.test(r.name));
  const bugReproFailedOnBase = bugRun === undefined ? null : bugRun.status === "completed" && bugRun.conclusion === "success";
  return { ciAllGreen, ciGuardPassed, executedPaths, bugReproFailedOnBase };
}

async function inspectAcceptanceBlobs(params: {
  readonly runApi: GithubApiRunner;
  readonly repo: GithubRepoSlug;
  readonly files: z.infer<typeof PrFilesResponseSchema>;
  readonly sealedManifest: readonly AcceptanceTestFileManifest[] | null;
}): Promise<readonly ObservedPrCommitFile[]> {
  if (params.sealedManifest === null || params.sealedManifest.length === 0) return [];
  const manifestPaths = new Set(params.sealedManifest.map((m) => m.path));
  const out: ObservedPrCommitFile[] = [];
  for (const file of params.files) {
    if (!manifestPaths.has(file.filename)) continue;
    const blobRes = await params.runApi(["api", `repos/${params.repo}/git/blobs/${file.sha}`]);
    if (!blobRes.ok) continue;
    const parsed = GitBlobResponseSchema.safeParse(blobRes.data);
    if (!parsed.success || parsed.data.encoding !== "base64") continue;
    const decoded = Buffer.from(parsed.data.content.replaceAll("\n", ""), "base64");
    const sha256 = createHash("sha256").update(decoded).digest("hex");
    out.push({ path: file.filename, blobOid: file.sha, sha256, mode: "100644", status: file.status });
  }
  return out;
}

/**
 * Read-only GitHub REST API merge-gate adapter (ADR 0020 & Decisions #56):
 * inspects PR head SHA, check-runs, commit statuses, blob SHA-256 hashes, and
 * executes SHA-pinned rebase merges without ever running AI code locally.
 */
export function createGithubMergeAdapter(runApi: GithubApiRunner): GithubMergeGatePort {
  return {
    async inspectPullRequest({ repo, prNumber, sealedManifest, allowedAuthorEmail }) {
      const prRes = await runApi(["api", `repos/${repo}/pulls/${String(prNumber)}`]);
      if (!prRes.ok) return { ok: false, reason: prRes.reason };
      const pr = PrResponseSchema.safeParse(prRes.data);
      if (!pr.success) return { ok: false, reason: "gh_invalid_pr_response" };
      const headSha = pr.data.head.sha.toLowerCase();

      const [checksRes, statusRes, filesRes, commitsRes] = await Promise.all([
        runApi(["api", `repos/${repo}/commits/${headSha}/check-runs`]),
        runApi(["api", `repos/${repo}/commits/${headSha}/status`]),
        runApi(["api", `repos/${repo}/pulls/${String(prNumber)}/files?per_page=100`]),
        runApi(["api", `repos/${repo}/pulls/${String(prNumber)}/commits?per_page=100`]),
      ]);
      if (!checksRes.ok || !statusRes.ok || !filesRes.ok || !commitsRes.ok) {
        return { ok: false, reason: "gh_inspect_failed" };
      }
      const checks = CheckRunsResponseSchema.safeParse(checksRes.data);
      const status = CombinedStatusSchema.safeParse(statusRes.data);
      const files = PrFilesResponseSchema.safeParse(filesRes.data);
      const commits = PrCommitsResponseSchema.safeParse(commitsRes.data);
      if (!checks.success || !status.success || !files.success || !commits.success) {
        return { ok: false, reason: "gh_invalid_inspect_payload" };
      }

      const ci = summarizeCheckRuns(checks.data.check_runs, status.data, sealedManifest);
      const observedAcceptanceFiles = await inspectAcceptanceBlobs({ runApi, repo, files: files.data, sealedManifest });
      const allCommitsPreserveNoreply =
        commits.data.length > 0 &&
        commits.data.every((c) => isNoreplyEmail(c.commit.author?.email, allowedAuthorEmail));

      return {
        ok: true,
        snapshot: {
          prNumber,
          headSha,
          mergeable: pr.data.mergeable !== false,
          merged: pr.data.merged === true,
          ciAllGreen: ci.ciAllGreen,
          ciGuardPassed: ci.ciGuardPassed,
          ciExecutedTestPaths: ci.executedPaths,
          ciBugReproFailedOnBase: ci.bugReproFailedOnBase,
          changedPaths: files.data.map((f) => f.filename),
          observedAcceptanceFiles,
          allCommitsPreserveNoreply,
        },
      };
    },

    async executeRebaseMerge({ repo, prNumber, expectedHeadSha }) {
      const res = await runApi(
        ["api", `repos/${repo}/pulls/${String(prNumber)}/merge`, "--method", "PUT", "--input", "-"],
        { merge_method: "rebase", sha: expectedHeadSha.toLowerCase() },
      );
      if (!res.ok) return { ok: false, reason: res.reason };
      const parsed = MergeResponseSchema.safeParse(res.data);
      if (!parsed.success || !parsed.data.merged) return { ok: false, reason: "gh_merge_not_confirmed" };
      return { ok: true, mergeCommitSha: (parsed.data.sha ?? expectedHeadSha).toLowerCase() };
    },
  };
}
