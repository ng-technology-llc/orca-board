/**
 * Shared types and REST response shapes for the fake GitHub used by the merge gate tests.
 * Bodies, `total_count`, `Link` headers and `page` / `per_page` follow the real REST API.
 */
import { createHash } from "node:crypto";

export const FAKE_REPO = "test-owner/test-repo";
export const FAKE_PR_NUMBER = 7;
export const API_ORIGIN = "https://api.github.com/";
export const REPO_PREFIX = `repos/${FAKE_REPO}/`;
export const FIXED_TIME = "2026-12-01T00:00:00Z";
/** Once every one of these has been served, later `pulls/{pr}` reads may report `headAfterEvidence`. */
export const EVIDENCE_KINDS: readonly string[] = ["pr_commits", "pr_files", "compare", "check_runs", "workflow_runs", "git_tree", "git_blob"];

export interface FakeApiRequest {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
}

export type FakeApiResponse =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: unknown;
    }
  | { readonly kind: "network_error"; readonly reason: string };

export interface FakeCommit {
  readonly sha: string;
  readonly parentSha: string;
  readonly authorEmail: string;
}

export interface FakeChangedFile {
  readonly filename: string;
  readonly status: "added" | "modified" | "removed";
}

export interface FakeTreeFile {
  readonly path: string;
  readonly mode: string;
  readonly content: string;
}

interface FakeCheckRun {
  readonly name: string;
  readonly status: "queued" | "in_progress" | "completed";
  readonly conclusion: string | null;
  readonly suiteId: number;
}

interface FakeWorkflowRun {
  readonly name: string;
  readonly path: string;
  readonly event: string;
  readonly suiteId: number;
}

export type FakeListing = "pr_commits" | "pr_files" | "compare_commits" | "check_runs" | "workflow_runs";

/** `hidden` items are counted in totals but never served; `linkBasis` picks which count the Link header follows. */
export interface FakeShortfall {
  readonly hidden: number;
  readonly linkBasis: "served" | "declared";
}

export interface FakeGithubState {
  baseSha: string;
  headSha: string;
  prHeadSha: string;
  headAfterEvidence: string | null;
  prCommits: FakeCommit[];
  compareCommits: FakeCommit[];
  prFiles: FakeChangedFile[];
  compareFiles: FakeChangedFile[];
  treeFiles: FakeTreeFile[];
  blobOverrides: Map<string, string>;
  treeOidOverrides: Map<string, string>;
  checkRuns: FakeCheckRun[];
  workflowRuns: FakeWorkflowRun[];
  shortfalls: Partial<Record<FakeListing, FakeShortfall>>;
}

export interface FakeGithub {
  readonly runApi: (request: FakeApiRequest) => Promise<FakeApiResponse>;
  readonly calls: readonly string[];
}

export interface RouteCtx {
  readonly state: FakeGithubState;
  readonly touched: ReadonlySet<string>;
  readonly match: RegExpExecArray;
  readonly path: string;
  readonly query: URLSearchParams;
}

export interface Route {
  readonly kind: string;
  readonly pattern: RegExp;
  readonly handle: (ctx: RouteCtx) => FakeApiResponse;
}

export function fakeSha(label: string): string {
  return createHash("sha1").update(label).digest("hex");
}

export function gitBlobOid(content: string): string {
  const bytes = Buffer.from(content, "utf8");
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${String(bytes.length)}\0`, "utf8"), bytes]))
    .digest("hex");
}

/** Blob id the tree reports for a file: the real git blob id unless a test overrides it for that path. */
export function blobOidOf(state: FakeGithubState, file: FakeTreeFile): string {
  return state.treeOidOverrides.get(file.path) ?? gitBlobOid(file.content);
}

export function sha256Hex(content: string): string {
  return createHash("sha256").update(Buffer.from(content, "utf8")).digest("hex");
}

export function jsonResponse(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): FakeApiResponse {
  return { kind: "response", status, headers: { "content-type": "application/json; charset=utf-8", ...headers }, body };
}

export const NOT_FOUND = jsonResponse(404, {
  message: "Not Found",
  documentation_url: "https://docs.github.com/rest",
  status: "404",
});

export function readPositiveInt(query: URLSearchParams, key: string): number | null {
  const raw = query.get(key);
  if (raw === null || !/^\d+$/u.test(raw)) return null;
  const value = Number(raw);
  return value >= 1 ? value : null;
}

export interface Paged<T> {
  readonly items: readonly T[];
  readonly declared: number;
  readonly headers: Readonly<Record<string, string>>;
}

function linkHeader(path: string, query: URLSearchParams, perPage: number, page: number, linkTotal: number): Record<string, string> {
  const last = Math.max(1, Math.ceil(linkTotal / perPage));
  const url = (target: number): string => {
    const next = new URLSearchParams(query);
    next.set("per_page", String(perPage));
    next.set("page", String(target));
    return `<${API_ORIGIN}${path}?${next.toString()}>`;
  };
  const parts: string[] = [];
  if (page < last) parts.push(`${url(page + 1)}; rel="next"`, `${url(last)}; rel="last"`);
  if (page > 1) parts.push(`${url(1)}; rel="first"`, `${url(page - 1)}; rel="prev"`);
  return parts.length > 0 ? { link: parts.join(", ") } : {};
}

export function paginate<T>(all: readonly T[], shortfall: FakeShortfall | undefined, ctx: RouteCtx): Paged<T> {
  const declared = all.length + (shortfall?.hidden ?? 0);
  const linkTotal = shortfall?.linkBasis === "declared" ? declared : all.length;
  const perPage = Math.min(readPositiveInt(ctx.query, "per_page") ?? 30, 100);
  const page = readPositiveInt(ctx.query, "page") ?? 1;
  const items = all.slice((page - 1) * perPage, page * perPage);
  return { items, declared, headers: linkHeader(ctx.path, ctx.query, perPage, page, linkTotal) };
}

export function treeShaOf(state: FakeGithubState, dir: string): string {
  return fakeSha(`tree:${state.headSha}:${dir}`);
}

export function restCommit(state: FakeGithubState, commit: FakeCommit): unknown {
  const person = { name: "worker", email: commit.authorEmail, date: FIXED_TIME };
  const treeSha = commit.sha === state.headSha ? treeShaOf(state, "") : fakeSha(`tree-of:${commit.sha}`);
  return {
    sha: commit.sha,
    node_id: `C_${commit.sha.slice(0, 12)}`,
    url: `${API_ORIGIN}${REPO_PREFIX}commits/${commit.sha}`,
    commit: { author: person, committer: person, message: `change ${commit.sha.slice(0, 7)}`, tree: { sha: treeSha } },
    author: null,
    committer: null,
    parents: [{ sha: commit.parentSha }],
  };
}

export function restFile(state: FakeGithubState, file: FakeChangedFile): unknown {
  const inTree = state.treeFiles.find((entry) => entry.path === file.filename);
  return {
    sha: inTree === undefined ? fakeSha(`removed:${file.filename}`) : blobOidOf(state, inTree),
    filename: file.filename,
    status: file.status,
    additions: file.status === "removed" ? 0 : 1,
    deletions: file.status === "added" ? 0 : 1,
    changes: file.status === "modified" ? 2 : 1,
    blob_url: `https://github.com/${FAKE_REPO}/blob/${state.headSha}/${file.filename}`,
    raw_url: `https://github.com/${FAKE_REPO}/raw/${state.headSha}/${file.filename}`,
    contents_url: `${API_ORIGIN}${REPO_PREFIX}contents/${file.filename}?ref=${state.headSha}`,
    patch: "@@ -1 +1 @@",
  };
}

export function suiteState(state: FakeGithubState, suiteId: number): { status: string; conclusion: string | null } {
  const runs = state.checkRuns.filter((run) => run.suiteId === suiteId);
  if (runs.some((run) => run.status !== "completed")) return { status: "in_progress", conclusion: null };
  return { status: "completed", conclusion: runs.every((run) => run.conclusion === "success") ? "success" : "failure" };
}
