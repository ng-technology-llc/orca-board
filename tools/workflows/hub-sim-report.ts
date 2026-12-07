import { z } from "zod";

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

const MAX_CODE_BLOCK_CHARS = 4_000;

function formatDuration(durationMs: number): string {
  const seconds = (durationMs / 1_000).toFixed(2);
  return `${seconds}s (${String(durationMs)} ms)`;
}

function truncateText(text: string, maxChars = MAX_CODE_BLOCK_CHARS): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... (truncated ${String(text.length - maxChars)} chars)`;
}

export function formatHubSimSummaryMarkdown(params: {
  readonly report: HubSimNightlyReport;
  readonly runUrl: string | null;
  readonly commitSha: string | null;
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
