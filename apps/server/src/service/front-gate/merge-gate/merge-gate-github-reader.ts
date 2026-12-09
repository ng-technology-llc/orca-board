import type { z } from "zod";
import {
  CheckRunsPageSchema,
  CommitListSchema,
  CompareResponseSchema,
  PrFileListSchema,
  PullResponseSchema,
  WorkflowRunsPageSchema,
  type CheckRunSummary,
  type CommitSummary,
  type PrFileSummary,
  type PullSummary,
  type WorkflowRunSummary,
} from "./merge-gate-github-schemas.ts";
import {
  rejectEvidence,
  type MergeGateRejectCode,
  type MergeGateRunApi,
} from "./merge-gate-types.ts";

const PAGE_SIZE = 100;
const MAX_PAGINATION_PAGES = 100;

export type ReadOutcome<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly code: MergeGateRejectCode; readonly detail: string };

export type JsonFetchOutcome<T> =
  | { readonly ok: true; readonly data: T; readonly headers: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly status: number | null; readonly detail: string };

function readHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>>,
  targetLowerName: string,
): string | null {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === targetLowerName) {
      return value;
    }
  }
  return null;
}

function parseNextLinkUrl(linkHeader: string | null): string | null {
  if (linkHeader === null || linkHeader.trim().length === 0) {
    return null;
  }
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>;\s*([^]*)/u.exec(part.trim());
    if (match === null) continue;
    const url = match[1];
    const params = match[2];
    if (
      url !== undefined &&
      params !== undefined &&
      /(?:^|[;\s])rel=(?:"next"|next)(?=$|[;\s])/u.test(params)
    ) {
      return url;
    }
  }
  return null;
}

export async function fetchJson<T>(
  runApi: MergeGateRunApi,
  path: string,
  schema: z.ZodType<T>,
  label: string,
): Promise<JsonFetchOutcome<T>> {
  const response = await runApi({ method: "GET", path });
  if (response.kind === "network_error") {
    return { ok: false, status: null, detail: `${label}: network error (${response.reason})` };
  }
  if (response.status !== 200) {
    return { ok: false, status: response.status, detail: `${label}: HTTP ${String(response.status)}` };
  }
  const parsed = schema.safeParse(response.body);
  if (!parsed.success) {
    return { ok: false, status: 200, detail: `${label}: invalid response payload` };
  }
  return { ok: true, data: parsed.data, headers: response.headers };
}

interface PaginatedCollection<TItem> {
  readonly items: readonly TItem[];
  readonly declaredTotal: number | null;
}

async function collectAllPages<TPage, TItem>(params: {
  readonly runApi: MergeGateRunApi;
  readonly initialPath: string;
  readonly schema: z.ZodType<TPage>;
  readonly label: string;
  readonly extract: (page: TPage, pageIndex: number) => {
    readonly items: readonly TItem[];
    readonly declaredTotal: number | null;
  };
}): Promise<ReadOutcome<PaginatedCollection<TItem>>> {
  const items: TItem[] = [];
  const visited = new Set<string>();
  let currentPath: string | null = params.initialPath;
  let declaredTotal: number | null = null;
  let pageIndex = 0;

  while (currentPath !== null) {
    if (visited.has(currentPath) || pageIndex >= MAX_PAGINATION_PAGES) {
      return rejectEvidence("evidence_inconsistent", `${params.label}: pagination loop or limit exceeded`);
    }
    visited.add(currentPath);
    const fetched = await fetchJson(params.runApi, currentPath, params.schema, params.label);
    if (!fetched.ok) {
      return rejectEvidence("evidence_inconsistent", fetched.detail);
    }
    const extracted = params.extract(fetched.data, pageIndex);
    if (extracted.declaredTotal !== null) {
      if (declaredTotal !== null && declaredTotal !== extracted.declaredTotal) {
        return rejectEvidence("evidence_inconsistent", `${params.label}: total_count changed across pages`);
      }
      declaredTotal = extracted.declaredTotal;
    }
    items.push(...extracted.items);
    pageIndex += 1;
    currentPath = parseNextLinkUrl(readHeaderCaseInsensitive(fetched.headers, "link"));
  }

  if (declaredTotal !== null && items.length !== declaredTotal) {
    return rejectEvidence(
      "evidence_inconsistent",
      `${params.label}: expected ${String(declaredTotal)} items, received ${String(items.length)}`,
    );
  }
  return { ok: true, data: { items, declaredTotal } };
}

export async function readPullSummary(
  runApi: MergeGateRunApi,
  repo: string,
  prNumber: number,
): Promise<ReadOutcome<PullSummary>> {
  const path = `repos/${repo}/pulls/${String(prNumber)}`;
  const fetched = await fetchJson(runApi, path, PullResponseSchema, "pulls/{pr}");
  if (!fetched.ok) {
    return rejectEvidence("evidence_inconsistent", fetched.detail);
  }
  return { ok: true, data: fetched.data };
}

export async function readPrCommits(
  runApi: MergeGateRunApi,
  repo: string,
  prNumber: number,
  expectedCount: number,
): Promise<ReadOutcome<readonly CommitSummary[]>> {
  const path = `repos/${repo}/pulls/${String(prNumber)}/commits?per_page=${String(PAGE_SIZE)}`;
  const collected = await collectAllPages({
    runApi,
    initialPath: path,
    schema: CommitListSchema,
    label: "pulls/{pr}/commits",
    extract: (page) => ({ items: page, declaredTotal: null }),
  });
  if (!collected.ok) return collected;
  if (collected.data.items.length !== expectedCount) {
    return rejectEvidence(
      "evidence_inconsistent",
      `pulls/{pr}/commits: expected ${String(expectedCount)} commits, received ${String(collected.data.items.length)}`,
    );
  }
  return { ok: true, data: collected.data.items };
}

export async function readPrFiles(
  runApi: MergeGateRunApi,
  repo: string,
  prNumber: number,
  expectedCount: number,
): Promise<ReadOutcome<readonly PrFileSummary[]>> {
  const path = `repos/${repo}/pulls/${String(prNumber)}/files?per_page=${String(PAGE_SIZE)}`;
  const collected = await collectAllPages({
    runApi,
    initialPath: path,
    schema: PrFileListSchema,
    label: "pulls/{pr}/files",
    extract: (page) => ({ items: page, declaredTotal: null }),
  });
  if (!collected.ok) return collected;
  if (collected.data.items.length !== expectedCount) {
    return rejectEvidence(
      "evidence_inconsistent",
      `pulls/{pr}/files: expected ${String(expectedCount)} files, received ${String(collected.data.items.length)}`,
    );
  }
  return { ok: true, data: collected.data.items };
}

export interface CompareEvidence {
  readonly commits: readonly CommitSummary[];
  readonly files: readonly PrFileSummary[];
}

export async function readCompareEvidence(
  runApi: MergeGateRunApi,
  repo: string,
  baseSha: string,
  headSha: string,
): Promise<ReadOutcome<CompareEvidence>> {
  const captured: { files: readonly PrFileSummary[] | null } = { files: null };
  const path = `repos/${repo}/compare/${baseSha}...${headSha}?per_page=${String(PAGE_SIZE)}&page=1`;
  const collected = await collectAllPages({
    runApi,
    initialPath: path,
    schema: CompareResponseSchema,
    label: "compare",
    extract: (page, pageIndex) => {
      if (pageIndex === 0 && page.files !== undefined) {
        captured.files = page.files;
      }
      return { items: page.commits, declaredTotal: page.total_commits };
    },
  });
  if (!collected.ok) return collected;
  if (captured.files === null) {
    return rejectEvidence("evidence_inconsistent", "compare: missing files array on first page");
  }
  return { ok: true, data: { commits: collected.data.items, files: captured.files } };
}

export async function readCheckRuns(
  runApi: MergeGateRunApi,
  repo: string,
  commitSha: string,
): Promise<ReadOutcome<readonly CheckRunSummary[]>> {
  const path = `repos/${repo}/commits/${commitSha}/check-runs?per_page=${String(PAGE_SIZE)}`;
  const collected = await collectAllPages({
    runApi,
    initialPath: path,
    schema: CheckRunsPageSchema,
    label: "commits/{sha}/check-runs",
    extract: (page) => ({ items: page.check_runs, declaredTotal: page.total_count }),
  });
  if (!collected.ok) return collected;
  return { ok: true, data: collected.data.items };
}

export async function readWorkflowRuns(
  runApi: MergeGateRunApi,
  repo: string,
  commitSha: string,
): Promise<ReadOutcome<readonly WorkflowRunSummary[]>> {
  const path = `repos/${repo}/actions/runs?head_sha=${commitSha}&per_page=${String(PAGE_SIZE)}`;
  const collected = await collectAllPages({
    runApi,
    initialPath: path,
    schema: WorkflowRunsPageSchema,
    label: "actions/runs",
    extract: (page) => ({ items: page.workflow_runs, declaredTotal: page.total_count }),
  });
  if (!collected.ok) return collected;
  return { ok: true, data: collected.data.items };
}
