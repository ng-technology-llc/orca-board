import {
  GithubUnavailableReasonSchema,
  type CiActiveRun,
  type CiCompletedRun,
  type CiJob,
  type CiRunConclusion,
  type CiRunner,
  type CiRunnerKind,
  type GithubUnavailableReason,
} from "@orca-board/contract";
import { z } from "zod";

const GITHUB_HOSTED_RUNNER_GROUP = "GitHub Actions";

const GhRepoOwnerSchema = z.object({
  login: z.string().optional(),
  type: z.string().optional(),
});

const GhRunRepositorySchema = z.object({
  full_name: z.string().optional(),
  owner: GhRepoOwnerSchema.optional(),
});

const GhRunSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string().nullable().optional(),
  display_title: z.string().nullable().optional(),
  head_branch: z.string().nullable().optional(),
  event: z.string().min(1),
  status: z.string().optional(),
  conclusion: z.string().nullable().optional(),
  run_started_at: z.string().nullable().optional(),
  created_at: z.string().min(1),
  html_url: z.url(),
  repository: GhRunRepositorySchema.optional(),
});

export type ParsedGhRun = z.infer<typeof GhRunSchema>;

const GhRunsResponseSchema = z.object({
  workflow_runs: z.array(GhRunSchema),
});

const GhJobSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string().min(1),
  status: z.string().min(1),
  conclusion: z.string().nullable().optional(),
  runner_name: z.string().nullable().optional(),
  runner_group_name: z.string().nullable().optional(),
  labels: z.array(z.string()).optional(),
  html_url: z.url(),
});

export type ParsedGhJob = z.infer<typeof GhJobSchema>;

const GhJobsResponseSchema = z.object({
  jobs: z.array(GhJobSchema),
});

const GhRunnerLabelSchema = z.object({
  name: z.string(),
});

const GhRunnerSchema = z.object({
  name: z.string().min(1),
  status: z.string(),
  busy: z.boolean(),
  labels: z.array(GhRunnerLabelSchema).optional(),
});

export type ParsedGhRunner = z.infer<typeof GhRunnerSchema>;

const GhRunnersResponseSchema = z.object({
  runners: z.array(GhRunnerSchema),
});

const GhRepoResponseSchema = z.object({
  owner: GhRepoOwnerSchema,
});

export type GhOwnerType = "Organization" | "User";

function nonEmptyString(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? value : null;
}

export function extractGhApiErrorKind(err: unknown): GithubUnavailableReason {
  if (typeof err !== "object" || err === null) {
    return "failed";
  }
  for (const field of ["kind", "reason", "code"]) {
    const candidate: unknown = Reflect.get(err, field);
    const parsed = GithubUnavailableReasonSchema.safeParse(candidate);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return "failed";
}

export function parseGhRunsResponse(raw: unknown): readonly ParsedGhRun[] {
  return GhRunsResponseSchema.parse(raw).workflow_runs;
}

export function parseGhJobsResponse(raw: unknown): readonly ParsedGhJob[] {
  return GhJobsResponseSchema.parse(raw).jobs;
}

export function parseGhRunnersResponse(raw: unknown): readonly ParsedGhRunner[] {
  return GhRunnersResponseSchema.parse(raw).runners;
}

export function parseGhRepoOwnerType(raw: unknown): GhOwnerType | null {
  const ownerType = GhRepoResponseSchema.parse(raw).owner.type;
  if (ownerType === "Organization" || ownerType === "User") {
    return ownerType;
  }
  return null;
}

export function findOwnerTypeInRuns(
  runs: readonly ParsedGhRun[],
): GhOwnerType | null {
  for (const run of runs) {
    const ownerType = run.repository?.owner?.type;
    if (ownerType === "Organization" || ownerType === "User") {
      return ownerType;
    }
  }
  return null;
}

function getRunStartedAt(run: ParsedGhRun): string {
  return nonEmptyString(run.run_started_at) ?? run.created_at;
}

export function compareRunsNewestFirst(a: ParsedGhRun, b: ParsedGhRun): number {
  const timeA = Date.parse(getRunStartedAt(a));
  const timeB = Date.parse(getRunStartedAt(b));
  const safeA = Number.isNaN(timeA) ? 0 : timeA;
  const safeB = Number.isNaN(timeB) ? 0 : timeB;
  if (safeB !== safeA) {
    return safeB - safeA;
  }
  return b.id - a.id;
}

export function mapGhConclusion(
  conclusion: string | null | undefined,
): CiRunConclusion {
  if (conclusion === null || conclusion === undefined) {
    return "other";
  }
  switch (conclusion) {
    case "success":
      return "success";
    case "failure":
    case "timed_out":
    case "startup_failure":
      return "failure";
    case "cancelled":
      return "cancelled";
    default:
      return "other";
  }
}

export function classifyJobRunner(
  job: ParsedGhJob,
  selfHostedNames: ReadonlySet<string>,
): { readonly runnerKind: CiRunnerKind; readonly runnerName: string | null } {
  const runnerName = nonEmptyString(job.runner_name);
  if (runnerName === null) {
    return { runnerKind: "unassigned", runnerName: null };
  }
  if (selfHostedNames.has(runnerName)) {
    return { runnerKind: "self_hosted", runnerName };
  }
  const groupName = nonEmptyString(job.runner_group_name);
  if (groupName === GITHUB_HOSTED_RUNNER_GROUP) {
    return { runnerKind: "github_hosted", runnerName };
  }
  if (groupName !== null) {
    return { runnerKind: "self_hosted", runnerName };
  }
  const labels = job.labels ?? [];
  if (labels.includes("self-hosted")) {
    return { runnerKind: "self_hosted", runnerName };
  }
  if (runnerName.startsWith(GITHUB_HOSTED_RUNNER_GROUP)) {
    return { runnerKind: "github_hosted", runnerName };
  }
  return { runnerKind: "unknown", runnerName };
}

export function mapGhJob(
  job: ParsedGhJob,
  selfHostedNames: ReadonlySet<string>,
): CiJob {
  const runner = classifyJobRunner(job, selfHostedNames);
  return {
    id: job.id,
    name: job.name,
    status: job.status,
    runnerKind: runner.runnerKind,
    runnerName: runner.runnerName,
    htmlUrl: job.html_url,
  };
}

export function mapGhRunner(runner: ParsedGhRunner): CiRunner {
  const labels = (runner.labels ?? [])
    .map((label) => label.name.trim())
    .filter((name) => name.length > 0);
  return {
    name: runner.name,
    online: runner.status === "online",
    busy: runner.busy,
    labels,
  };
}

function mapRunBase(run: ParsedGhRun) {
  return {
    id: run.id,
    workflowName:
      nonEmptyString(run.name) ?? nonEmptyString(run.display_title) ?? null,
    branch: run.head_branch ?? "",
    event: run.event,
    startedAt: getRunStartedAt(run),
    htmlUrl: run.html_url,
  };
}

export function mapActiveRun(
  run: ParsedGhRun,
  jobs: readonly CiJob[],
  jobsError: GithubUnavailableReason | null,
): CiActiveRun {
  return {
    ...mapRunBase(run),
    jobs: [...jobs],
    jobsError,
  };
}

export function mapCompletedRun(run: ParsedGhRun): CiCompletedRun {
  return {
    ...mapRunBase(run),
    conclusion: mapGhConclusion(run.conclusion),
  };
}
