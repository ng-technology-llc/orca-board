import { appendFile } from "node:fs/promises";
import { formatUnknownError, runCliIfMain } from "../../quality/check-shared.ts";
import { resolveMergeBase } from "../pr-policy/base-config-sync.ts";
import {
  formatBugRegressionReport,
  runBugRegressionCheck,
} from "./bug-regression.ts";
import { parseFlagArgs } from "../pr-policy/cli-args.ts";

async function appendStepSummary(markdown: string): Promise<void> {
  const summaryPath = process.env["GITHUB_STEP_SUMMARY"]?.trim();
  if (summaryPath === undefined || summaryPath.length === 0) {
    return;
  }
  await appendFile(summaryPath, `\n${markdown}\n`, "utf8");
}

async function runCli(): Promise<void> {
  const { values } = parseFlagArgs(process.argv.slice(2));
  const cwd = values.get("cwd") ?? process.cwd();
  const headSha = values.get("head") ?? "HEAD";
  const explicitMergeBase = values.get("merge-base");
  const baseRef = values.get("base");

  let mergeBaseSha: string;
  if (explicitMergeBase !== undefined && explicitMergeBase.length > 0) {
    mergeBaseSha = explicitMergeBase;
  } else if (baseRef !== undefined && baseRef.length > 0) {
    mergeBaseSha = await resolveMergeBase(cwd, baseRef, headSha);
  } else {
    throw new Error("必须提供 --merge-base <sha> 或 --base <ref>");
  }

  const result = await runBugRegressionCheck({
    cwd,
    mergeBaseSha,
    headSha,
  });
  const reportMarkdown = formatBugRegressionReport(result);
  await appendStepSummary(reportMarkdown);

  if (!result.ok) {
    process.stderr.write(reportMarkdown);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(reportMarkdown);
}

runCliIfMain(import.meta.url, "修 bug 旧代码失败验证", () =>
  runCli().catch((err: unknown) => {
    process.stderr.write(
      `修 bug 旧代码失败验证执行失败：${formatUnknownError(err)}\n`,
    );
    process.exitCode = 1;
  }),
);
