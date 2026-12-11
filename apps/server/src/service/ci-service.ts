import {
  CI_MAX_COMPLETED_RUNS,
  type CiActiveRun,
  type CiProject,
  type CiProjectRunners,
  type GithubUnavailableReason,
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

export const CI_MAX_CONCURRENT_GH_REQUESTS = 4;
const CI_GH_API_PER_PAGE = 100;

export interface CiGithubRepo {
  readonly projectId: string;
  readonly projectName: string;
  readonly owner: string;
  readonly repo: string;
}

export interface CiServiceDeps {
  readonly ghApi: (path: string, remote?: string) => Promise<unknown>;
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
  | { readonly ok: false; readonly error: GithubUnavailableReason };

type RunJobsFetchResult =
  | { readonly ok: true; readonly jobs: readonly ParsedGhJob[] }
  | { readonly ok: false; readonly error: GithubUnavailableReason };

type OwnerTypeResult =
  | { readonly ok: true; readonly ownerType: GhOwnerType }
  | { readonly ok: false; readonly error: GithubUnavailableReason };

function createConcurrencyLimiter(
  maxConcurrent: number,
): <T>(task: () => Promise<T>) => Promise<T> {
  const limit = Math.max(1, maxConcurrent);
  let active = 0;
  const waiters: Array<() => void> = [];

  async function acquire(): Promise<void> {
    if (active < limit) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      waiters.push(resolve);
    });
  }

  function release(): void {
    const next = waiters.shift();
    if (next !== undefined) {
      next();
      return;
    }
    active -= 1;
  }

  return async <T>(task: () => Promise<T>): Promise<T> => {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  };
}

function repoRemote(repo: CiGithubRepo): string {
  return `github.com/${repo.owner}/${repo.repo}`;
}

function buildRepoRunsPath(
  repo: CiGithubRepo,
  status: "queued" | "in_progress" | "completed",
): string {
  const owner = encodeURIComponent(repo.owner);
  const name = encodeURIComponent(repo.repo);
  const perPage =
    status === "completed" ? CI_MAX_COMPLETED_RUNS : CI_GH_API_PER_PAGE;
  return `repos/${owner}/${name}/actions/runs?status=${status}&per_page=${String(perPage)}`;
}

async function fetchRepoRunBuckets(
  repo: CiGithubRepo,
  ghApi: CiServiceDeps["ghApi"],
): Promise<RunBucketsResult> {
  const remote = repoRemote(repo);
  try {
    const [queuedRaw, inProgressRaw, completedRaw] = await Promise.all([
      ghApi(buildRepoRunsPath(repo, "queued"), remote),
      ghApi(buildRepoRunsPath(repo, "in_progress"), remote),
      ghApi(buildRepoRunsPath(repo, "completed"), remote),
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
    const parsed = parseGhRepoOwnerType(await ghApi(path, repoRemote(repo)));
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
  remote: string,
  ghApi: CiServiceDeps["ghApi"],
): Promise<CiProjectRunners> {
  try {
    const raw = await ghApi(path, remote);
    const runners = parseGhRunnersResponse(raw).map(mapGhRunner);
    return { status: "available", items: runners };
  } catch (err: unknown) {
    return { status: "unavailable", reason: extractGhApiErrorKind(err) };
  }
}

function fetchOrgRunnersOnce(
  repo: CiGithubRepo,
  ghApi: CiServiceDeps["ghApi"],
  orgRunnersCache: Map<string, Promise<CiProjectRunners>>,
): Promise<CiProjectRunners> {
  const key = repo.owner.toLowerCase();
  const cached = orgRunnersCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const path = `orgs/${encodeURIComponent(repo.owner)}/actions/runners?per_page=${String(CI_GH_API_PER_PAGE)}`;
  const pending = fetchRunnersAtPath(path, repoRemote(repo), ghApi);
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
    return fetchOrgRunnersOnce(repo, ghApi, orgRunnersCache);
  }
  const path = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/actions/runners?per_page=${String(CI_GH_API_PER_PAGE)}`;
  return fetchRunnersAtPath(path, repoRemote(repo), ghApi);
}

async function fetchJobsForRun(
  repo: CiGithubRepo,
  runId: number,
  ghApi: CiServiceDeps["ghApi"],
): Promise<RunJobsFetchResult> {
  const path = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/actions/runs/${String(runId)}/jobs?per_page=${String(CI_GH_API_PER_PAGE)}`;
  try {
    const jobs = parseGhJobsResponse(await ghApi(path, repoRemote(repo)));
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
  const runLimited = createConcurrencyLimiter(CI_MAX_CONCURRENT_GH_REQUESTS);
  const limitedGhApi: CiServiceDeps["ghApi"] = (path, remote) =>
    runLimited(() => deps.ghApi(path, remote));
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
          loadProjectCi(repo, limitedGhApi, orgRunnersCache),
        ),
      );
      return { projects };
    },
  };
}
