import {
  CI_MAX_COMPLETED_RUNS,
  type CiActiveRun,
  type CiProject,
  type CiProjectRunners,
  type GhApiErrorKind,
  type ListCiInput,
  type ListCiOutput,
} from "@orca-board/contract";
import {
  compareRunsNewestFirst,
  extractGhApiErrorKind,
  findOwnerTypeInRuns,
  mapActiveRun,
  mapCompletedRun,
  mapGhJob,
  mapGhRunner,
  parseGhJobsResponse,
  parseGhRepoOwnerType,
  parseGhRunnersResponse,
  parseGhRunsResponse,
  type GhOwnerType,
  type ParsedGhJob,
  type ParsedGhRun,
} from "./ci-github-parser.ts";

interface CiGithubRepo {
  readonly projectId: string;
  readonly projectName: string;
  readonly owner: string;
  readonly repo: string;
}

export interface CiServiceDeps {
  readonly ghApi: (path: string) => Promise<unknown>;
  readonly listGithubRepos: () => Promise<readonly CiGithubRepo[]>;
}

export interface CiService {
  list(input: ListCiInput): Promise<ListCiOutput>;
}

export class CiProjectNotFoundError extends Error {
  readonly code = "PROJECT_NOT_FOUND" as const;
  readonly projectId: string;

  constructor(projectId: string) {
    super(`Unknown CI project: ${projectId}`);
    this.name = "CiProjectNotFoundError";
    this.projectId = projectId;
  }
}

type RunBucketsResult =
  | {
      readonly ok: true;
      readonly queued: readonly ParsedGhRun[];
      readonly inProgress: readonly ParsedGhRun[];
      readonly completed: readonly ParsedGhRun[];
    }
  | { readonly ok: false; readonly error: GhApiErrorKind };

type RunJobsFetchResult =
  | { readonly ok: true; readonly jobs: readonly ParsedGhJob[] }
  | { readonly ok: false; readonly error: GhApiErrorKind };

type OwnerTypeResult =
  | { readonly ok: true; readonly ownerType: GhOwnerType }
  | { readonly ok: false; readonly error: GhApiErrorKind };

function buildRepoRunsPath(
  repo: CiGithubRepo,
  status: "queued" | "in_progress" | "completed",
): string {
  const owner = encodeURIComponent(repo.owner);
  const name = encodeURIComponent(repo.repo);
  const extra =
    status === "completed" ? `&per_page=${String(CI_MAX_COMPLETED_RUNS)}` : "";
  return `repos/${owner}/${name}/actions/runs?status=${status}${extra}`;
}

async function fetchRepoRunBuckets(
  repo: CiGithubRepo,
  ghApi: CiServiceDeps["ghApi"],
): Promise<RunBucketsResult> {
  try {
    const [queuedRaw, inProgressRaw, completedRaw] = await Promise.all([
      ghApi(buildRepoRunsPath(repo, "queued")),
      ghApi(buildRepoRunsPath(repo, "in_progress")),
      ghApi(buildRepoRunsPath(repo, "completed")),
    ]);
    const queued = [...parseGhRunsResponse(queuedRaw)].sort(compareRunsNewestFirst);
    const inProgress = [...parseGhRunsResponse(inProgressRaw)].sort(
      compareRunsNewestFirst,
    );
    const completed = [...parseGhRunsResponse(completedRaw)]
      .sort(compareRunsNewestFirst)
      .slice(0, CI_MAX_COMPLETED_RUNS);
    return { ok: true, queued, inProgress, completed };
  } catch (err: unknown) {
    return { ok: false, error: extractGhApiErrorKind(err) };
  }
}

async function resolveRepoOwnerType(
  repo: CiGithubRepo,
  allRuns: readonly ParsedGhRun[],
  ghApi: CiServiceDeps["ghApi"],
): Promise<OwnerTypeResult> {
  const fromRuns = findOwnerTypeInRuns(allRuns);
  if (fromRuns !== null) {
    return { ok: true, ownerType: fromRuns };
  }
  try {
    const path = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
    const parsed = parseGhRepoOwnerType(await ghApi(path));
    if (parsed === null) {
      return { ok: false, error: "failed" };
    }
    return { ok: true, ownerType: parsed };
  } catch (err: unknown) {
    return { ok: false, error: extractGhApiErrorKind(err) };
  }
}

async function fetchRunnersAtPath(
  path: string,
  ghApi: CiServiceDeps["ghApi"],
): Promise<CiProjectRunners> {
  try {
    const raw = await ghApi(path);
    const runners = parseGhRunnersResponse(raw).map(mapGhRunner);
    return { status: "available", items: runners };
  } catch (err: unknown) {
    return { status: "unavailable", reason: extractGhApiErrorKind(err) };
  }
}

function fetchOrgRunnersOnce(
  org: string,
  ghApi: CiServiceDeps["ghApi"],
  orgRunnersCache: Map<string, Promise<CiProjectRunners>>,
): Promise<CiProjectRunners> {
  const key = org.toLowerCase();
  const cached = orgRunnersCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const path = `orgs/${encodeURIComponent(org)}/actions/runners`;
  const pending = fetchRunnersAtPath(path, ghApi);
  orgRunnersCache.set(key, pending);
  return pending;
}

async function fetchProjectRunners(
  repo: CiGithubRepo,
  allRuns: readonly ParsedGhRun[],
  ghApi: CiServiceDeps["ghApi"],
  orgRunnersCache: Map<string, Promise<CiProjectRunners>>,
): Promise<CiProjectRunners> {
  const ownerTypeResult = await resolveRepoOwnerType(repo, allRuns, ghApi);
  if (!ownerTypeResult.ok) {
    return { status: "unavailable", reason: ownerTypeResult.error };
  }
  if (ownerTypeResult.ownerType === "Organization") {
    return fetchOrgRunnersOnce(repo.owner, ghApi, orgRunnersCache);
  }
  const path = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/actions/runners`;
  return fetchRunnersAtPath(path, ghApi);
}

async function fetchJobsForRun(
  repo: CiGithubRepo,
  runId: number,
  ghApi: CiServiceDeps["ghApi"],
): Promise<RunJobsFetchResult> {
  const path = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/actions/runs/${String(runId)}/jobs`;
  try {
    const jobs = parseGhJobsResponse(await ghApi(path));
    return { ok: true, jobs };
  } catch (err: unknown) {
    return { ok: false, error: extractGhApiErrorKind(err) };
  }
}

function buildActiveRuns(
  runs: readonly ParsedGhRun[],
  jobResults: readonly RunJobsFetchResult[],
  selfHostedNames: ReadonlySet<string>,
): CiActiveRun[] {
  return runs.map((run, index) => {
    const jobRes = jobResults[index];
    if (jobRes === undefined) {
      return mapActiveRun(run, [], null);
    }
    if (!jobRes.ok) {
      return mapActiveRun(run, [], jobRes.error);
    }
    return mapActiveRun(
      run,
      jobRes.jobs.map((job) => mapGhJob(job, selfHostedNames)),
      null,
    );
  });
}

async function loadProjectCi(
  repo: CiGithubRepo,
  ghApi: CiServiceDeps["ghApi"],
  orgRunnersCache: Map<string, Promise<CiProjectRunners>>,
): Promise<CiProject> {
  const buckets = await fetchRepoRunBuckets(repo, ghApi);
  if (!buckets.ok) {
    return {
      projectId: repo.projectId,
      projectName: repo.projectName,
      owner: repo.owner,
      repo: repo.repo,
      queued: [],
      inProgress: [],
      completed: [],
      runners: { status: "unavailable", reason: buckets.error },
      error: buckets.error,
    };
  }

  const allRuns = [...buckets.queued, ...buckets.inProgress, ...buckets.completed];
  const [runners, queuedJobResults, inProgressJobResults] = await Promise.all([
    fetchProjectRunners(repo, allRuns, ghApi, orgRunnersCache),
    Promise.all(buckets.queued.map((run) => fetchJobsForRun(repo, run.id, ghApi))),
    Promise.all(
      buckets.inProgress.map((run) => fetchJobsForRun(repo, run.id, ghApi)),
    ),
  ]);

  const selfHostedNames = new Set(
    runners.status === "available" ? runners.items.map((item) => item.name) : [],
  );

  return {
    projectId: repo.projectId,
    projectName: repo.projectName,
    owner: repo.owner,
    repo: repo.repo,
    queued: buildActiveRuns(buckets.queued, queuedJobResults, selfHostedNames),
    inProgress: buildActiveRuns(
      buckets.inProgress,
      inProgressJobResults,
      selfHostedNames,
    ),
    completed: buckets.completed.map(mapCompletedRun),
    runners,
    error: null,
  };
}

export function createCiService(deps: CiServiceDeps): CiService {
  return {
    async list(input: ListCiInput): Promise<ListCiOutput> {
      const repos = await deps.listGithubRepos();
      const targetRepos =
        input.projectId !== undefined
          ? repos.filter((repo) => repo.projectId === input.projectId)
          : repos;
      if (input.projectId !== undefined && targetRepos.length === 0) {
        throw new CiProjectNotFoundError(input.projectId);
      }
      const orgRunnersCache = new Map<string, Promise<CiProjectRunners>>();
      const projects = await Promise.all(
        targetRepos.map((repo) =>
          loadProjectCi(repo, deps.ghApi, orgRunnersCache),
        ),
      );
      return { projects };
    },
  };
}
