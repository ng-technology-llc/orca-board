import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import {
  extractApiErrorSuffix,
  githubRequestText,
  repoApiBase,
  type GitHubApiClientOptions,
} from "./github-api.ts";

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
  return parsed.workflow_runs.map((run) => ({
    id: run.id,
    name: run.name ?? "",
    path: run.path ?? "",
    event: run.event,
    status: run.status ?? "",
    headSha: run.head_sha,
  }));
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
