import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import { formatUnknownError } from "../check-shared.ts";
import type { FetchLike, RepoSlug } from "../stopgap-github.ts";

export const HubSimNightlyReportSchema = z.object({
  ok: z.boolean(),
  seed: z.number().int(),
  requestedRuns: z.number().int().positive(),
  executedRuns: z.number().int().nonnegative(),
  totalMidTxKills: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  numShrinks: z.number().int().nonnegative(),
  counterexamplePath: z.string().nullable(),
  commandsReplayPath: z.string().nullable().default(null),
  counterexample: z.string().nullable(),
  errorMessage: z.string().nullable(),
  reportMessage: z.string().nullable(),
  replayCommand: z.string().min(1),
});

export type HubSimNightlyReport = z.infer<typeof HubSimNightlyReportSchema>;

export type HubSimIssueSyncOutcome =
  | { readonly kind: "created"; readonly number: number; readonly htmlUrl: string }
  | { readonly kind: "existing"; readonly number: number; readonly htmlUrl: string }
  | { readonly kind: "skipped"; readonly reason: string };

const GitHubIssueItemSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().optional(),
  html_url: z.url(),
  pull_request: z.record(z.string(), z.unknown()).optional(),
});

const GitHubIssueListSchema = z.array(GitHubIssueItemSchema);

const GitHubCreatedIssueSchema = z.object({
  number: z.number().int().positive(),
  html_url: z.url(),
});

const MAX_ISSUE_LIST_PAGES = 20;
const MAX_CODE_BLOCK_CHARS = 4_000;

export function buildSeedMarker(seed: number): string {
  return `<!-- orca-hub-sim-seed:${String(seed)} -->`;
}

export function buildFailureIssueTitle(seed: number): string {
  return `中枢确定性模拟失败（seed=${String(seed)}）`;
}

function formatDuration(durationMs: number): string {
  const seconds = (durationMs / 1_000).toFixed(2);
  return `${seconds}s (${String(durationMs)} ms)`;
}

function truncateText(text: string, maxChars = MAX_CODE_BLOCK_CHARS): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... (truncated ${String(text.length - maxChars)} chars)`;
}

function formatIssueLine(outcome: HubSimIssueSyncOutcome | null): string | null {
  if (outcome === null) return null;
  switch (outcome.kind) {
    case "created":
      return `| 关联工单 | 已自动新建 [#${String(outcome.number)}](${outcome.htmlUrl})（标签 \`bug\`） |`;
    case "existing":
      return `| 关联工单 | 已存在同种子工单 [#${String(outcome.number)}](${outcome.htmlUrl})（未重复新建） |`;
    case "skipped":
      return `| 关联工单 | 已跳过（${outcome.reason}） |`;
  }
}

export function formatHubSimSummaryMarkdown(params: {
  readonly report: HubSimNightlyReport;
  readonly runUrl: string | null;
  readonly commitSha: string | null;
  readonly issueOutcome: HubSimIssueSyncOutcome | null;
}): string {
  const { report } = params;
  const rows: string[] = [
    "## 中枢确定性模拟定时长跑摘要",
    "",
    "| 指标 | 值 |",
    "| :--- | :--- |",
    `| 结果 | ${report.ok ? "✅ 通过" : "❌ 失败"} |`,
    `| 随机种子（seed） | \`${String(report.seed)}\` |`,
    `| 执行轮次 | ${String(report.executedRuns)} / ${String(report.requestedRuns)} |`,
    `| 事务中途 SIGKILL 次数 | ${String(report.totalMidTxKills)} |`,
    `| 总耗时 | ${formatDuration(report.durationMs)} |`,
  ];
  if (params.commitSha !== null && params.commitSha.length > 0) {
    rows.push(`| 提交 | \`${params.commitSha}\` |`);
  }
  if (params.runUrl !== null && params.runUrl.length > 0) {
    rows.push(`| 运行记录 | [查看工作流日志](${params.runUrl}) |`);
  }
  const issueRow = formatIssueLine(params.issueOutcome);
  if (issueRow !== null) {
    rows.push(issueRow);
  }
  if (report.ok) {
    return `${rows.join("\n")}\n`;
  }

  rows.push(
    "",
    "### 最短复现信息",
    "",
    `- **种子（seed）**：\`${String(report.seed)}\``,
    `- **收缩路径（path）**：\`${report.counterexamplePath ?? "(无)"}\`（收缩 ${String(report.numShrinks)} 次）`,
    ...(report.commandsReplayPath !== null
      ? [`- **命令重放路径（replayPath）**：\`${report.commandsReplayPath}\``]
      : []),
    `- **触发错误**：\`${report.errorMessage ?? "(未知错误)"}\``,
    "",
    "#### 收缩后的最短命令序列",
    "",
    "```text",
    truncateText(report.counterexample ?? "(无反例序列)"),
    "```",
    "",
    "#### 本地一键重放命令",
    "",
    "```bash",
    report.replayCommand,
    "```",
    "",
  );
  return rows.join("\n");
}

export function formatMissingReportSummaryMarkdown(params: {
  readonly simOutcome: string;
  readonly runUrl: string | null;
  readonly commitSha: string | null;
}): string {
  const lines = [
    "## 中枢确定性模拟定时长跑摘要",
    "",
    "- **结果**：❌ 失败（模拟进程异常中断或超时，未产出结构化报告文件）",
    `- **模拟步骤状态**：\`${params.simOutcome}\``,
  ];
  if (params.commitSha !== null && params.commitSha.length > 0) {
    lines.push(`- **提交**：\`${params.commitSha}\``);
  }
  if (params.runUrl !== null && params.runUrl.length > 0) {
    lines.push(`- **运行记录**：[查看工作流日志](${params.runUrl})`);
  }
  return `${lines.join("\n")}\n`;
}

export function formatFailureIssueBody(params: {
  readonly report: HubSimNightlyReport;
  readonly runUrl: string | null;
  readonly commitSha: string | null;
}): string {
  const { report } = params;
  const metaLines: string[] = [
    "定时长跑的中枢确定性模拟测试（ADR 0021）发现反例。",
    "",
    "## 复现参数",
    "",
    `- **随机种子（seed）**：\`${String(report.seed)}\``,
    `- **收缩路径（path）**：\`${report.counterexamplePath ?? "(无)"}\`（收缩 ${String(report.numShrinks)} 次）`,
    ...(report.commandsReplayPath !== null
      ? [`- **命令重放路径（replayPath）**：\`${report.commandsReplayPath}\``]
      : []),
    `- **失败轮次**：第 ${String(report.executedRuns)} / ${String(report.requestedRuns)} 轮（耗时 ${formatDuration(report.durationMs)}）`,
  ];
  if (params.commitSha !== null && params.commitSha.length > 0) {
    metaLines.push(`- **触发提交**：\`${params.commitSha}\``);
  }
  if (params.runUrl !== null && params.runUrl.length > 0) {
    metaLines.push(`- **工作流运行**：${params.runUrl}`);
  }
  metaLines.push(
    "",
    "## 触发错误",
    "",
    "```text",
    truncateText(report.errorMessage ?? "(未知错误)"),
    "```",
    "",
    "## 收缩后的最短命令序列",
    "",
    "```text",
    truncateText(report.counterexample ?? "(无反例序列)"),
    "```",
    "",
    "## 本地原样重放",
    "",
    "```bash",
    report.replayCommand,
    "```",
    "",
    buildSeedMarker(report.seed),
    "",
  );
  return metaLines.join("\n");
}

function buildGitHubHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "orca-board-hub-sim-nightly",
  };
}

async function fetchOpenBugIssuesPage(params: {
  readonly repo: RepoSlug;
  readonly token: string;
  readonly page: number;
  readonly fetchFn: FetchLike;
}): Promise<readonly z.infer<typeof GitHubIssueItemSchema>[]> {
  const owner = encodeURIComponent(params.repo.owner);
  const repo = encodeURIComponent(params.repo.repo);
  const url = `https://api.github.com/repos/${owner}/${repo}/issues?labels=bug&state=open&per_page=100&page=${String(params.page)}`;
  const response = await params.fetchFn(url, {
    method: "GET",
    headers: buildGitHubHeaders(params.token),
    signal: AbortSignal.timeout(15_000),
  });
  const rawBody = await response.text();
  if (!response.ok) {
    throw new Error(
      `查询开放 bug 工单失败（HTTP ${String(response.status)}）：${rawBody.slice(0, 300)}`,
    );
  }
  return parseJson(rawBody, GitHubIssueListSchema);
}

async function findExistingOpenSeedIssue(params: {
  readonly repo: RepoSlug;
  readonly token: string;
  readonly seed: number;
  readonly fetchImpl?: FetchLike;
}): Promise<{ readonly number: number; readonly htmlUrl: string } | null> {
  const fetchFn = params.fetchImpl ?? fetch;
  const marker = buildSeedMarker(params.seed);
  const expectedTitle = buildFailureIssueTitle(params.seed);

  for (let page = 1; page <= MAX_ISSUE_LIST_PAGES; page += 1) {
    const items = await fetchOpenBugIssuesPage({
      repo: params.repo,
      token: params.token,
      page,
      fetchFn,
    });
    for (const item of items) {
      if (item.pull_request !== undefined) continue;
      const body = item.body ?? "";
      if (body.includes(marker) || item.title === expectedTitle) {
        return { number: item.number, htmlUrl: item.html_url };
      }
    }
    if (items.length < 100) {
      return null;
    }
  }
  return null;
}

export async function syncHubSimFailureIssue(params: {
  readonly repo: RepoSlug;
  readonly token: string;
  readonly report: HubSimNightlyReport;
  readonly runUrl: string | null;
  readonly commitSha: string | null;
  readonly fetchImpl?: FetchLike;
}): Promise<HubSimIssueSyncOutcome> {
  const fetchFn = params.fetchImpl ?? fetch;
  const existing = await findExistingOpenSeedIssue({
    repo: params.repo,
    token: params.token,
    seed: params.report.seed,
    fetchImpl: fetchFn,
  });
  if (existing !== null) {
    return { kind: "existing", number: existing.number, htmlUrl: existing.htmlUrl };
  }

  const owner = encodeURIComponent(params.repo.owner);
  const repo = encodeURIComponent(params.repo.repo);
  const url = `https://api.github.com/repos/${owner}/${repo}/issues`;
  const response = await fetchFn(url, {
    method: "POST",
    headers: {
      ...buildGitHubHeaders(params.token),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      title: buildFailureIssueTitle(params.report.seed),
      body: formatFailureIssueBody({
        report: params.report,
        runUrl: params.runUrl,
        commitSha: params.commitSha,
      }),
      labels: ["bug"],
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const rawBody = await response.text();
  if (!response.ok) {
    throw new Error(
      `创建 bug 工单失败（HTTP ${String(response.status)}）：${rawBody.slice(0, 300)}`,
    );
  }
  try {
    const created = parseJson(rawBody, GitHubCreatedIssueSchema);
    return { kind: "created", number: created.number, htmlUrl: created.html_url };
  } catch (err: unknown) {
    throw new Error(`创建工单响应校验失败：${formatUnknownError(err)}`, {
      cause: err,
    });
  }
}
