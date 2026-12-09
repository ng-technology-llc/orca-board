import { appendFile, readFile } from "node:fs/promises";
import { parseJson } from "@orca-board/contract";
import { formatUnknownError, runCliIfMain } from "../quality/check-shared.ts";
import {
  HubSimNightlyReportSchema,
  formatHubSimSummaryMarkdown,
  formatMissingReportSummaryMarkdown,
  type HubSimNightlyReport,
} from "./hub-sim-report.ts";

interface ReportCliArgs {
  readonly reportFile: string;
  readonly simOutcome: string;
}

function readNextValue(argv: readonly string[], idx: number, flag: string): string {
  const val = argv[idx + 1];
  if (val === undefined || val.startsWith("--")) {
    throw new Error(`参数 ${flag} 缺少取值`);
  }
  return val;
}

function parseCliArgs(argv: readonly string[]): ReportCliArgs {
  let reportFile = "";
  let simOutcome = "unknown";

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token === "--report-file") {
      reportFile = readNextValue(argv, i, token);
      i += 1;
      continue;
    }
    if (token === "--sim-outcome") {
      simOutcome = readNextValue(argv, i, token);
      i += 1;
      continue;
    }
    throw new Error(
      `未知参数 "${token}"；用法：node tools/workflows/hub-sim-nightly-report.ts --report-file <path> [--sim-outcome <outcome>]`,
    );
  }
  if (reportFile.trim().length === 0) {
    throw new Error("必须指定 --report-file <path>");
  }
  return { reportFile: reportFile.trim(), simOutcome };
}

function readRunMetadata(env: Readonly<Record<string, string | undefined>>): {
  readonly runUrl: string | null;
  readonly commitSha: string | null;
  readonly summaryPath: string | null;
} {
  const serverUrl = env["GITHUB_SERVER_URL"]?.trim() ?? "";
  const repo = env["GITHUB_REPOSITORY"]?.trim() ?? "";
  const runId = env["GITHUB_RUN_ID"]?.trim() ?? "";
  const runUrl =
    serverUrl.length > 0 && repo.length > 0 && runId.length > 0
      ? `${serverUrl}/${repo}/actions/runs/${runId}`
      : null;
  const rawSha = env["GITHUB_SHA"]?.trim() ?? "";
  const rawSummary = env["GITHUB_STEP_SUMMARY"]?.trim() ?? "";
  return {
    runUrl,
    commitSha: rawSha.length > 0 ? rawSha : null,
    summaryPath: rawSummary.length > 0 ? rawSummary : null,
  };
}

async function tryReadReportFile(
  reportFile: string,
): Promise<HubSimNightlyReport | null> {
  let raw: string;
  try {
    raw = await readFile(reportFile, "utf8");
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return null;
    }
    throw err;
  }
  return parseJson(raw, HubSimNightlyReportSchema);
}

async function writeStepSummary(
  summaryPath: string | null,
  markdown: string,
): Promise<void> {
  if (summaryPath !== null) {
    await appendFile(summaryPath, markdown, "utf8");
  }
  process.stdout.write(markdown);
}

async function runCli(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const meta = readRunMetadata(process.env);
  const report = await tryReadReportFile(args.reportFile);

  if (report === null) {
    const missingMd = formatMissingReportSummaryMarkdown({
      simOutcome: args.simOutcome,
      runUrl: meta.runUrl,
      commitSha: meta.commitSha,
    });
    await writeStepSummary(meta.summaryPath, missingMd);
    process.exitCode = 1;
    return;
  }

  const summaryMd = formatHubSimSummaryMarkdown({
    report,
    runUrl: meta.runUrl,
    commitSha: meta.commitSha,
  });
  await writeStepSummary(meta.summaryPath, summaryMd);

  if (!report.ok) {
    process.exitCode = 1;
  }
}

runCliIfMain(import.meta.url, "中枢模拟定时报告", () =>
  runCli().catch((err: unknown) => {
    process.stderr.write(`中枢模拟定时报告执行失败：${formatUnknownError(err)}\n`);
    process.exitCode = 1;
  }),
);
