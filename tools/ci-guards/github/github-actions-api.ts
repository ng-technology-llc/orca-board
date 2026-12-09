import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import {
  extractApiErrorSuffix,
  fetchCompareMergeBase,
  fetchFileContentAtRef,
  githubRequestText,
  repoApiBase,
  type GitHubApiClientOptions,
  type PullRequestFilesResult,
} from "./github-api.ts";
import type {
  PackageJsonDiffInput,
  PnpmWorkspaceDiffInput,
} from "../pr-policy/policy.ts";

const GitHubOpenPrListItemSchema = z.object({
  number: z.number().int().positive(),
  body: z.string().nullable(),
  head: z.object({ sha: z.string().min(7) }),
});

const GitHubWorkflowRunSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().nullable().optional(),
  path: z.string().optional(),
  event: z.string(),
  status: z.string().nullable(),
  head_sha: z.string(),
});

const GitHubWorkflowRunsResponseSchema = z.object({
  workflow_runs: z.array(GitHubWorkflowRunSchema),
});

export interface OpenPullRequestSummary {
  readonly number: number;
  readonly body: string;
  readonly headSha: string;
}

export interface WorkflowRunSummary {
  readonly id: number;
  readonly name: string;
  readonly path: string;
  readonly event: string;
  readonly status: string;
  readonly headSha: string;
}

function toWorkflowRunSummary(
  run: z.infer<typeof GitHubWorkflowRunSchema>,
): WorkflowRunSummary {
  return {
    id: run.id,
    name: run.name ?? "",
    path: run.path ?? "",
    event: run.event,
    status: run.status ?? "",
    headSha: run.head_sha,
  };
}

export async function listOpenPullRequests(
  options: GitHubApiClientOptions,
): Promise<readonly OpenPullRequestSummary[]> {
  const prs: OpenPullRequestSummary[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const url = `${repoApiBase(options.repo)}/pulls?state=open&per_page=100&page=${String(page)}`;
    const res = await githubRequestText(options, url);
    if (!res.ok) {
      throw new Error(
        `列出未关闭 PR 失败：HTTP ${String(res.status)}${extractApiErrorSuffix(res.body)}`,
      );
    }
    const items = parseJson(res.body, z.array(GitHubOpenPrListItemSchema));
    for (const item of items) {
      prs.push({ number: item.number, body: item.body ?? "", headSha: item.head.sha });
    }
    if (items.length < 100) {
      break;
    }
  }
  return prs;
}

export async function listWorkflowRunsForHeadSha(
  options: GitHubApiClientOptions,
  headSha: string,
): Promise<readonly WorkflowRunSummary[]> {
  const url = `${repoApiBase(options.repo)}/actions/runs?head_sha=${encodeURIComponent(headSha)}&per_page=50`;
  const res = await githubRequestText(options, url);
  if (!res.ok) {
    throw new Error(
      `查询提交 ${headSha} 的工作流记录失败：HTTP ${String(res.status)}${extractApiErrorSuffix(res.body)}`,
    );
  }
  const parsed = parseJson(res.body, GitHubWorkflowRunsResponseSchema);
  return parsed.workflow_runs.map(toWorkflowRunSummary);
}

export async function getWorkflowRun(
  options: GitHubApiClientOptions,
  runId: number,
): Promise<WorkflowRunSummary> {
  const url = `${repoApiBase(options.repo)}/actions/runs/${String(runId)}`;
  const res = await githubRequestText(options, url);
  if (!res.ok) {
    throw new Error(
      `查询工作流 run ${String(runId)} 状态失败：HTTP ${String(res.status)}${extractApiErrorSuffix(res.body)}`,
    );
  }
  return toWorkflowRunSummary(parseJson(res.body, GitHubWorkflowRunSchema));
}

export async function cancelWorkflowRun(
  options: GitHubApiClientOptions,
  runId: number,
): Promise<{ readonly ok: boolean; readonly status: number; readonly message: string }> {
  const url = `${repoApiBase(options.repo)}/actions/runs/${String(runId)}/cancel`;
  const res = await githubRequestText(options, url, "POST");
  if (res.ok || res.status === 409) {
    return { ok: true, status: res.status, message: "已请求取消或已完成" };
  }
  return {
    ok: false,
    status: res.status,
    message: `HTTP ${String(res.status)}${extractApiErrorSuffix(res.body)}`,
  };
}

export async function rerunWorkflowRun(
  options: GitHubApiClientOptions,
  runId: number,
): Promise<{ readonly ok: boolean; readonly status: number; readonly message: string }> {
  const url = `${repoApiBase(options.repo)}/actions/runs/${String(runId)}/rerun`;
  const res = await githubRequestText(options, url, "POST");
  if (res.ok) {
    return { ok: true, status: res.status, message: "已触发重跑" };
  }
  return {
    ok: false,
    status: res.status,
    message: `HTTP ${String(res.status)}${extractApiErrorSuffix(res.body)}`,
  };
}

async function fetchRefPairContent(params: {
  readonly client: GitHubApiClientOptions;
  readonly basePath: string | null;
  readonly headPath: string | null;
  readonly mergeBaseSha: string;
  readonly headSha: string;
}): Promise<{ readonly baseContent: string | null; readonly headContent: string | null }> {
  const [baseContent, headContent] = await Promise.all([
    params.basePath === null
      ? Promise.resolve(null)
      : fetchFileContentAtRef(params.client, params.basePath, params.mergeBaseSha),
    params.headPath === null
      ? Promise.resolve(null)
      : fetchFileContentAtRef(params.client, params.headPath, params.headSha),
  ]);
  return { baseContent, headContent };
}

export async function fetchApiFieldDiffs(params: {
  readonly client: GitHubApiClientOptions;
  readonly baseSha: string;
  readonly headSha: string;
  readonly filesRes: PullRequestFilesResult;
}): Promise<{
  readonly packageJsonDiffs: ReadonlyMap<string, PackageJsonDiffInput>;
  readonly pnpmWorkspaceDiff: PnpmWorkspaceDiffInput | null;
}> {
  const packageJsonDiffs = new Map<string, PackageJsonDiffInput>();
  if (
    params.filesRes.packageJsonRefMap.size === 0 &&
    params.filesRes.pnpmWorkspaceRefs === null
  ) {
    return { packageJsonDiffs, pnpmWorkspaceDiff: null };
  }
  const mergeBaseSha = await fetchCompareMergeBase(
    params.client,
    params.baseSha,
    params.headSha,
  );
  for (const [path, refs] of params.filesRes.packageJsonRefMap.entries()) {
    const contents = await fetchRefPairContent({
      client: params.client,
      basePath: refs.basePath,
      headPath: refs.headPath,
      mergeBaseSha,
      headSha: params.headSha,
    });
    packageJsonDiffs.set(path, { path, ...contents });
  }
  const wsRefs = params.filesRes.pnpmWorkspaceRefs;
  const pnpmWorkspaceDiff =
    wsRefs === null
      ? null
      : await fetchRefPairContent({
          client: params.client,
          basePath: wsRefs.basePath,
          headPath: wsRefs.headPath,
          mergeBaseSha,
          headSha: params.headSha,
        });
  return { packageJsonDiffs, pnpmWorkspaceDiff };
}
