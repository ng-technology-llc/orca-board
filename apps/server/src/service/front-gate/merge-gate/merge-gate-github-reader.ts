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
  MERGE_GATE_PAGE_SIZE,
  collectAllPages,
  fetchJson,
  type JsonFetchOutcome,
  type ReadOutcome,
} from "./merge-gate-http-client.ts";
import { rejectEvidence, type MergeGateRunApi } from "./merge-gate-types.ts";

export { fetchJson, type JsonFetchOutcome, type ReadOutcome };

export async function readPullSummary(
  runApi: MergeGateRunApi,
  repo: string,
  prNumber: number,
): Promise<ReadOutcome<PullSummary>> {
  const path = `repos/${repo}/pulls/${String(prNumber)}`;
  const fetched = await fetchJson(runApi, path, PullResponseSchema, "pulls/{pr}");
  if (!fetched.ok) {
    return rejectEvidence("evidence_inconsistent", fetched.detail, fetched.transient);
  }
  return { ok: true, data: fetched.data };
}

export async function readPrCommits(
  runApi: MergeGateRunApi,
  repo: string,
  prNumber: number,
  expectedCount: number,
): Promise<ReadOutcome<readonly CommitSummary[]>> {
  const path = `repos/${repo}/pulls/${String(prNumber)}/commits?per_page=${String(MERGE_GATE_PAGE_SIZE)}`;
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
  const path = `repos/${repo}/pulls/${String(prNumber)}/files?per_page=${String(MERGE_GATE_PAGE_SIZE)}`;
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
  const path = `repos/${repo}/compare/${baseSha}...${headSha}?per_page=${String(MERGE_GATE_PAGE_SIZE)}&page=1`;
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
  const path = `repos/${repo}/commits/${commitSha}/check-runs?per_page=${String(MERGE_GATE_PAGE_SIZE)}`;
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
  const path = `repos/${repo}/actions/runs?head_sha=${commitSha}&per_page=${String(MERGE_GATE_PAGE_SIZE)}`;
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
