import { formatUnknownError, runCliIfMain } from "./check-shared.ts";
import { parseFlagArgs, requirePositiveIntFlag } from "./ci-guards/cli-args.ts";
import {
  listOpenPullRequests,
  listWorkflowRunsForHeadSha,
  rerunWorkflowRun,
  type WorkflowRunSummary,
} from "./ci-guards/github-actions-api.ts";
import type { GitHubApiClientOptions } from "./ci-guards/github-api.ts";
import {
  WATCHED_ISSUE_LABELS,
  extractClosingIssueNumbers,
} from "./ci-guards/policy.ts";
import { resolveGitHubCredentialsAndRepo } from "./stopgap-github.ts";

const TARGET_WORKFLOW_PATHS: ReadonlySet<string> = new Set([
  ".github/workflows/ci.yml",
  ".github/workflows/pr-policy-guard.yml",
]);

export interface LabelSyncOutcome {
  readonly issueNumber: number;
  readonly labelName: string;
  readonly matchedPrNumbers: readonly number[];
  readonly triggeredRunIds: readonly number[];
  readonly skippedMessages: readonly string[];
}

function selectLatestRunsPerWorkflow(
  runs: readonly WorkflowRunSummary[],
): readonly WorkflowRunSummary[] {
  const byPath = new Map<string, WorkflowRunSummary>();
  for (const run of runs) {
    if (!TARGET_WORKFLOW_PATHS.has(run.path)) {
      continue;
    }
    if (run.event !== "pull_request" && run.event !== "pull_request_target") {
      continue;
    }
    const existing = byPath.get(run.path);
    if (existing === undefined || run.id > existing.id) {
      byPath.set(run.path, run);
    }
  }
  return [...byPath.values()];
}

export async function syncIssueLabelChangeToOpenPrs(params: {
  readonly client: GitHubApiClientOptions;
  readonly issueNumber: number;
  readonly labelName: string;
}): Promise<LabelSyncOutcome> {
  if (!WATCHED_ISSUE_LABELS.has(params.labelName)) {
    return {
      issueNumber: params.issueNumber,
      labelName: params.labelName,
      matchedPrNumbers: [],
      triggeredRunIds: [],
      skippedMessages: [`标签 "${params.labelName}" 不影响 CI 守卫策略，无需重跑。`],
    };
  }

  const openPrs = await listOpenPullRequests(params.client);
  const matchedPrs = openPrs.filter((pr) =>
    extractClosingIssueNumbers(pr.body, params.client.repo).includes(
      params.issueNumber,
    ),
  );

  const triggeredRunIds: number[] = [];
  const skippedMessages: string[] = [];

  for (const pr of matchedPrs) {
    const runs = await listWorkflowRunsForHeadSha(params.client, pr.headSha);
    const latestRuns = selectLatestRunsPerWorkflow(runs);
    if (latestRuns.length === 0) {
      skippedMessages.push(
        `PR #${String(pr.number)}（${pr.headSha.slice(0, 8)}）尚无历史 ci/pr-policy-guard 运行记录。`,
      );
      continue;
    }
    for (const run of latestRuns) {
      if (run.status !== "completed") {
        skippedMessages.push(
          `PR #${String(pr.number)} 的工作流 ${run.path}（run ${String(run.id)}）当前状态为 ${run.status}，暂不重复触发。`,
        );
        continue;
      }
      const res = await rerunWorkflowRun(params.client, run.id);
      if (res.ok) {
        triggeredRunIds.push(run.id);
      } else {
        skippedMessages.push(
          `重跑 PR #${String(pr.number)} 的 ${run.path}（run ${String(run.id)}）失败：${res.message}`,
        );
      }
    }
  }

  return {
    issueNumber: params.issueNumber,
    labelName: params.labelName,
    matchedPrNumbers: matchedPrs.map((pr) => pr.number),
    triggeredRunIds,
    skippedMessages,
  };
}

async function runCli(): Promise<void> {
  const { values } = parseFlagArgs(process.argv.slice(2));
  const issueNumber = requirePositiveIntFlag(values, "issue");
  const labelName = values.get("label");
  if (labelName === undefined || labelName.length === 0) {
    throw new Error("参数 --label 不能为空");
  }
  const creds = await resolveGitHubCredentialsAndRepo(process.cwd());
  const outcome = await syncIssueLabelChangeToOpenPrs({
    client: { repo: creds.repo, token: creds.token },
    issueNumber,
    labelName,
  });
  const prSummary =
    outcome.matchedPrNumbers.length > 0
      ? outcome.matchedPrNumbers.map((n) => `#${String(n)}`).join("、")
      : "无";
  process.stdout.write(
    `工单 #${String(outcome.issueNumber)} 标签 "${outcome.labelName}" 变更同步完成：命中 ${String(outcome.matchedPrNumbers.length)} 个未关闭 PR（${prSummary}），已触发重跑 ${String(outcome.triggeredRunIds.length)} 个工作流。\n`,
  );
  for (const msg of outcome.skippedMessages) {
    process.stdout.write(`- ${msg}\n`);
  }
}

runCliIfMain(import.meta.url, "工单标签变动同步 PR CI", () =>
  runCli().catch((err: unknown) => {
    process.stderr.write(
      `工单标签变动同步 PR CI 执行失败：${formatUnknownError(err)}\n`,
    );
    process.exitCode = 1;
  }),
);
