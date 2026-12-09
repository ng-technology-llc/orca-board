/**
 * In-memory fake of the GitHub REST endpoints the merge gate reads (ADR 0023 section 5).
 * Only the lowest-level `runApi` port is replaced; every other request gets a 404.
 */
import {
  API_ORIGIN,
  EVIDENCE_KINDS,
  FAKE_PR_NUMBER,
  FAKE_REPO,
  FIXED_TIME,
  NOT_FOUND,
  REPO_PREFIX,
  blobOidOf,
  jsonResponse,
  paginate,
  readPositiveInt,
  restCommit,
  restFile,
  suiteState,
  treeShaOf,
  type FakeApiRequest,
  type FakeApiResponse,
  type FakeGithub,
  type FakeGithubState,
  type FakeTreeFile,
  type Route,
  type RouteCtx,
} from "./merge-gate-fake-shapes-test-fixture.ts";

function handlePull(ctx: RouteCtx): FakeApiResponse {
  const { state } = ctx;
  if (Number(ctx.match[1]) !== FAKE_PR_NUMBER) return NOT_FOUND;
  const allEvidenceRead = EVIDENCE_KINDS.every((kind) => ctx.touched.has(kind));
  const headSha = state.headAfterEvidence !== null && allEvidenceRead ? state.headAfterEvidence : state.prHeadSha;
  return jsonResponse(200, {
    url: `${API_ORIGIN}${REPO_PREFIX}pulls/${String(FAKE_PR_NUMBER)}`,
    number: FAKE_PR_NUMBER,
    state: "open",
    draft: false,
    merged: false,
    mergeable: true,
    mergeable_state: "clean",
    head: { sha: headSha, ref: "feat/demo", label: "test-owner:feat/demo", repo: { full_name: FAKE_REPO } },
    base: { sha: state.baseSha, ref: "main", label: "test-owner:main", repo: { full_name: FAKE_REPO } },
    commits: state.prCommits.length + (state.shortfalls.pr_commits?.hidden ?? 0),
    changed_files: state.prFiles.length + (state.shortfalls.pr_files?.hidden ?? 0),
    additions: state.prFiles.length,
    deletions: 0,
  });
}

function handlePrCommits(ctx: RouteCtx): FakeApiResponse {
  if (Number(ctx.match[1]) !== FAKE_PR_NUMBER) return NOT_FOUND;
  const paged = paginate(ctx.state.prCommits, ctx.state.shortfalls.pr_commits, ctx);
  return jsonResponse(200, paged.items.map((commit) => restCommit(ctx.state, commit)), paged.headers);
}

function handlePrFiles(ctx: RouteCtx): FakeApiResponse {
  if (Number(ctx.match[1]) !== FAKE_PR_NUMBER) return NOT_FOUND;
  const paged = paginate(ctx.state.prFiles, ctx.state.shortfalls.pr_files, ctx);
  return jsonResponse(200, paged.items.map((file) => restFile(ctx.state, file)), paged.headers);
}

function handleCompare(ctx: RouteCtx): FakeApiResponse {
  const { state } = ctx;
  if (ctx.match[1] !== state.baseSha || ctx.match[2] !== state.headSha) return NOT_FOUND;
  const unpaged = !ctx.query.has("page") && !ctx.query.has("per_page");
  const paged = unpaged
    ? { items: state.compareCommits.slice(0, 250), declared: state.compareCommits.length + (state.shortfalls.compare_commits?.hidden ?? 0), headers: {} }
    : paginate(state.compareCommits, state.shortfalls.compare_commits, ctx);
  const firstPage = (readPositiveInt(ctx.query, "page") ?? 1) === 1;
  return jsonResponse(200, {
    url: `${API_ORIGIN}${ctx.path}`,
    status: "ahead",
    ahead_by: paged.declared,
    behind_by: 0,
    total_commits: paged.declared,
    base_commit: { sha: state.baseSha },
    merge_base_commit: { sha: state.baseSha },
    commits: paged.items.map((commit) => restCommit(state, commit)),
    ...(firstPage ? { files: state.compareFiles.map((file) => restFile(state, file)) } : {}),
  }, paged.headers);
}

function handleCheckRuns(ctx: RouteCtx): FakeApiResponse {
  const { state, query } = ctx;
  if (ctx.match[1] !== state.headSha) return NOT_FOUND;
  const nameFilter = query.get("check_name");
  const statusFilter = query.get("status");
  const matching = state.checkRuns.filter(
    (run) => (nameFilter === null || run.name === nameFilter) && (statusFilter === null || run.status === statusFilter),
  );
  const paged = paginate(matching, state.shortfalls.check_runs, ctx);
  const checkRuns = paged.items.map((run) => ({
    id: 5000 + state.checkRuns.indexOf(run),
    name: run.name,
    head_sha: state.headSha,
    status: run.status,
    conclusion: run.conclusion,
    started_at: FIXED_TIME,
    completed_at: run.status === "completed" ? FIXED_TIME : null,
    check_suite: { id: run.suiteId },
    app: { id: 15368, slug: "github-actions", name: "GitHub Actions" },
    pull_requests: [],
  }));
  return jsonResponse(200, { total_count: paged.declared, check_runs: checkRuns }, paged.headers);
}

function handleWorkflowRuns(ctx: RouteCtx): FakeApiResponse {
  const { state, query } = ctx;
  const headFilter = query.get("head_sha");
  const eventFilter = query.get("event");
  const matching = state.workflowRuns.filter(
    (run) => (headFilter === null || headFilter === state.headSha) && (eventFilter === null || run.event === eventFilter),
  );
  const paged = paginate(matching, state.shortfalls.workflow_runs, ctx);
  const workflowRuns = paged.items.map((run) => ({
    id: 9000 + state.workflowRuns.indexOf(run),
    name: run.name,
    path: run.path,
    head_branch: "feat/demo",
    head_sha: state.headSha,
    event: run.event,
    ...suiteState(state, run.suiteId),
    workflow_id: 300 + state.workflowRuns.indexOf(run),
    check_suite_id: run.suiteId,
    run_attempt: 1,
    pull_requests: [],
  }));
  return jsonResponse(200, { total_count: paged.declared, workflow_runs: workflowRuns }, paged.headers);
}

function handleGitCommit(ctx: RouteCtx): FakeApiResponse {
  const { state } = ctx;
  const commit = state.prCommits.find((entry) => entry.sha === ctx.match[1]);
  if (ctx.match[1] !== state.headSha || commit === undefined) return NOT_FOUND;
  return jsonResponse(200, { sha: commit.sha, tree: { sha: treeShaOf(state, "") }, parents: [{ sha: commit.parentSha }] });
}

function dirsOf(files: readonly FakeTreeFile[]): readonly string[] {
  const dirs = new Set<string>();
  for (const file of files) {
    const segments = file.path.split("/");
    for (let depth = 1; depth < segments.length; depth += 1) dirs.add(segments.slice(0, depth).join("/"));
  }
  return [...dirs];
}

function relativeTo(dir: string, fullPath: string, recursive: boolean): string | null {
  const rel = dir === "" ? fullPath : fullPath.startsWith(`${dir}/`) ? fullPath.slice(dir.length + 1) : null;
  if (rel === null || (!recursive && rel.includes("/"))) return null;
  return rel;
}

function handleGitTree(ctx: RouteCtx): FakeApiResponse {
  const { state } = ctx;
  const dirs = dirsOf(state.treeFiles);
  const requested = ctx.match[1] === state.headSha ? "" : ["", ...dirs].find((dir) => treeShaOf(state, dir) === ctx.match[1]);
  if (requested === undefined) return NOT_FOUND;
  const recursive = ctx.query.has("recursive");
  const entries: { path: string; mode: string; type: string; sha: string; size?: number }[] = [];
  for (const dir of dirs) {
    const rel = relativeTo(requested, dir, recursive);
    if (rel !== null) entries.push({ path: rel, mode: "040000", type: "tree", sha: treeShaOf(state, dir) });
  }
  for (const file of state.treeFiles) {
    const rel = relativeTo(requested, file.path, recursive);
    if (rel !== null) entries.push({ path: rel, mode: file.mode, type: "blob", sha: blobOidOf(state, file), size: Buffer.byteLength(file.content) });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return jsonResponse(200, { sha: treeShaOf(state, requested), tree: entries, truncated: false });
}

function handleGitBlob(ctx: RouteCtx): FakeApiResponse {
  const oid = ctx.match[1] ?? "";
  const original = ctx.state.treeFiles.find((file) => blobOidOf(ctx.state, file) === oid)?.content;
  const content = ctx.state.blobOverrides.get(oid) ?? original;
  if (content === undefined) return NOT_FOUND;
  const base64 = Buffer.from(content, "utf8").toString("base64").replace(/.{60}/gu, "$&\n");
  return jsonResponse(200, { sha: oid, size: Buffer.byteLength(content), encoding: "base64", content: `${base64}\n` });
}

const SHA = "([0-9a-f]{40})";
const ROUTES: readonly Route[] = [
  { kind: "pull", pattern: /^pulls\/(\d+)$/u, handle: handlePull },
  { kind: "pr_commits", pattern: /^pulls\/(\d+)\/commits$/u, handle: handlePrCommits },
  { kind: "pr_files", pattern: /^pulls\/(\d+)\/files$/u, handle: handlePrFiles },
  { kind: "compare", pattern: new RegExp(`^compare/${SHA}\\.\\.\\.${SHA}$`, "u"), handle: handleCompare },
  { kind: "check_runs", pattern: new RegExp(`^commits/${SHA}/check-runs$`, "u"), handle: handleCheckRuns },
  { kind: "workflow_runs", pattern: /^actions\/runs$/u, handle: handleWorkflowRuns },
  { kind: "git_commit", pattern: new RegExp(`^git/commits/${SHA}$`, "u"), handle: handleGitCommit },
  { kind: "git_tree", pattern: new RegExp(`^git/trees/${SHA}$`, "u"), handle: handleGitTree },
  { kind: "git_blob", pattern: new RegExp(`^git/blobs/${SHA}$`, "u"), handle: handleGitBlob },
];

function splitPath(raw: string): { readonly path: string; readonly query: URLSearchParams } {
  const relative = (raw.startsWith(API_ORIGIN) ? raw.slice(API_ORIGIN.length) : raw).replace(/^\/+/u, "");
  const q = relative.indexOf("?");
  return q === -1
    ? { path: relative, query: new URLSearchParams() }
    : { path: relative.slice(0, q), query: new URLSearchParams(relative.slice(q + 1)) };
}

export function createFakeGithub(state: FakeGithubState): FakeGithub {
  const calls: string[] = [];
  const touched = new Set<string>();
  const route = (request: FakeApiRequest): FakeApiResponse => {
    if (request.method.toUpperCase() !== "GET") return jsonResponse(405, { message: "read-only fake" });
    const { path, query } = splitPath(request.path);
    if (!path.startsWith(REPO_PREFIX)) return NOT_FOUND;
    const rest = path.slice(REPO_PREFIX.length);
    for (const candidate of ROUTES) {
      const match = candidate.pattern.exec(rest);
      if (match === null) continue;
      const response = candidate.handle({ state, touched, match, path, query });
      touched.add(candidate.kind);
      return response;
    }
    return NOT_FOUND;
  };
  const runApi = (request: FakeApiRequest): Promise<FakeApiResponse> => {
    calls.push(`${request.method.toUpperCase()} ${request.path}`);
    return Promise.resolve(route(request));
  };
  return { runApi, calls };
}
