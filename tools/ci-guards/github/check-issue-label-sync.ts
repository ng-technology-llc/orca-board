import { formatUnknownError, runCliIfMain } from "../../quality/check-shared.ts";
import { parseFlagArgs, requirePositiveIntFlag } from "../pr-policy/cli-args.ts";
import {
  cancelWorkflowRun,
  getWorkflowRun,
  listOpenPullRequests,
  listWorkflowRunsForHeadSha,
  rerunWorkflowRun,
  type WorkflowRunSummary,
} from "./github-actions-api.ts";
import type { GitHubApiClientOptions } from "./github-api.ts";
import {
  WATCHED_ISSUE_LABELS,
  extractClosingIssueNumbers,
} from "../pr-policy/policy.ts";
import { resolveGitHubCredentialsAndRepo } from "../../quality/stopgap-github.ts";

const TARGET_WORKFLOW_PATHS: ReadonlySet<string> = new Set([
  ".github/workflows/ci.yml",
  ".github/workflows/pr-policy-guard.yml",
]);

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_WAIT_TIMEOUT_MS = 180_000;

export interface WaitRunCompletionOptions {
  readonly pollIntervalMs?: number;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

export interface LabelSyncOutcome {
  readonly ok: boolean;
  readonly issueNumber: number;
  readonly labelName: string;
  readonly matchedPrNumbers: readonly number[];
  readonly triggeredRunIds: readonly number[];
  readonly skippedMessages: readonly string[];
  readonly errors: readonly string[];
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function selectLatestRunsPerWorkflow(
  runs: readonly WorkflowRunSummary[],
): readonly WorkflowRunSummary[] {
  const byPath = new Map<string, WorkflowRunSummary>();
  for (const run of runs) {
    if (!TARGET_WORKFLOW_PATHS.has(run.path)) continue;
    if (run.event !== "pull_request" && run.event !== "pull_request_target") continue;
    const existing = byPath.get(run.path);
    if (existing === undefined || run.id > existing.id) {
      byPath.set(run.path, run);
    }
  }
  return [...byPath.values()];
}

async function waitForRunToComplete(params: {
  readonly client: GitHubApiClientOptions;
  readonly prNumber: number;
  readonly run: WorkflowRunSummary;
  readonly waitOptions: WaitRunCompletionOptions;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const pollIntervalMs = params.waitOptions.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs = params.waitOptions.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const sleep = params.waitOptions.sleep ?? defaultSleep;
  const now = params.waitOptions.now ?? Date.now;

  const cancelRes = await cancelWorkflowRun(params.client, params.run.id);
  const cancelNote = cancelRes.ok ? "" : `（取消请求返回 ${cancelRes.message}）`;
  const deadline = now() + timeoutMs;

  while (now() <= deadline) {
    const latest = await getWorkflowRun(params.client, params.run.id);
    if (latest.status === "completed") {
      return { ok: true };
    }
    if (now() >= deadline) {
      break;
    }
    await sleep(pollIntervalMs);
  }

  return {
    ok: false,
    error: `等待 PR #${String(params.prNumber)} 的在途工作流 ${params.run.path}（run ${String(params.run.id)}，原状态 ${params.run.status}）结束超时${cancelNote}`,
  };
}

async function handleSingleWorkflowRun(params: {
  readonly client: GitHubApiClientOptions;
  readonly prNumber: number;
  readonly run: WorkflowRunSummary;
  readonly waitOptions: WaitRunCompletionOptions;
  readonly triggeredRunIds: number[];
  readonly errors: string[];
}): Promise<void> {
  if (params.run.status !== "completed") {
    const waited = await waitForRunToComplete({
      client: params.client,
      prNumber: params.prNumber,
      run: params.run,
      waitOptions: params.waitOptions,
    });
    if (!waited.ok) {
      params.errors.push(waited.error);
      return;
    }
  }
  const rerunRes = await rerunWorkflowRun(params.client, params.run.id);
  if (rerunRes.ok) {
    params.triggeredRunIds.push(params.run.id);
  } else {
    params.errors.push(
      `重跑 PR #${String(params.prNumber)} 的 ${params.run.path}（run ${String(params.run.id)}）失败：${rerunRes.message}`,
    );
  }
}

export async function syncIssueLabelChangeToOpenPrs(params: {
  readonly client: GitHubApiClientOptions;
  readonly issueNumber: number;
  readonly labelName: string;
  readonly waitOptions?: WaitRunCompletionOptions;
}): Promise<LabelSyncOutcome> {
  if (!WATCHED_ISSUE_LABELS.has(params.labelName)) {
    return {
      ok: true,
      issueNumber: params.issueNumber,
      labelName: params.labelName,
      matchedPrNumbers: [],
      triggeredRunIds: [],
      skippedMessages: [`标签 "${params.labelName}" 不影响 CI 守卫策略，无需重跑。`],
      errors: [],
    };
  }

  const openPrs = await listOpenPullRequests(params.client);
  const matchedPrs = openPrs.filter((pr) =>
    extractClosingIssueNumbers(pr.body, params.client.repo).includes(params.issueNumber),
  );
  const triggeredRunIds: number[] = [];
  const skippedMessages: string[] = [];
  const errors: string[] = [];
  const waitOptions = params.waitOptions ?? {};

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
      await handleSingleWorkflowRun({
        client: params.client,
        prNumber: pr.number,
        run,
        waitOptions,
        triggeredRunIds,
        errors,
      });
    }
  }

  return {
    ok: errors.length === 0,
    issueNumber: params.issueNumber,
    labelName: params.labelName,
    matchedPrNumbers: matchedPrs.map((pr) => pr.number),
    triggeredRunIds,
    skippedMessages,
    errors,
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
  if (!outcome.ok) {
    for (const err of outcome.errors) {
      process.stderr.write(`错误：${err}\n`);
    }
    process.exitCode = 1;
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
