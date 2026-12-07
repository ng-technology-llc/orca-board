import { appendFile } from "node:fs/promises";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import { formatUnknownError, runCliIfMain } from "./check-shared.ts";
import {
  collectLocalPackageJsonDiffs,
  listGitDiffChangedFiles,
  resolveMergeBase,
  syncBaseProtectedConfigs,
} from "./ci-guards/base-config-sync.ts";
import { parseFlagArgs, requirePositiveIntFlag } from "./ci-guards/cli-args.ts";
import {
  fetchCompareMergeBase,
  fetchFileContentAtRef,
  fetchIssueDetails,
  fetchPullRequestDetails,
  fetchPullRequestFiles,
  type GitHubApiClientOptions,
} from "./ci-guards/github-api.ts";
import {
  evaluatePrPolicy,
  extractClosingIssueNumbers,
  type LinkedIssueRecord,
  type PackageJsonDiffInput,
  type PrPolicyEvaluation,
} from "./ci-guards/policy.ts";
import {
  parseGitHubRepoSlug,
  resolveGitHubCredentialsAndRepo,
} from "./stopgap-github.ts";

const OfflineIssuesSchema = z.array(
  z.object({
    number: z.number().int().positive(),
    state: z.enum(["open", "closed"]).default("open"),
    title: z.string().default("offline-issue"),
    labels: z.array(z.string()),
  }),
);

async function writeGitHubOutputs(
  outputs: Readonly<Record<string, string>>,
): Promise<void> {
  const outputPath = process.env["GITHUB_OUTPUT"]?.trim();
  if (outputPath === undefined || outputPath.length === 0) {
    return;
  }
  const lines = Object.entries(outputs).map(([k, v]) => `${k}=${v}`);
  await appendFile(outputPath, `${lines.join("\n")}\n`, "utf8");
}

function printEvaluationReport(
  evaluation: PrPolicyEvaluation,
  contextLabel: string,
): void {
  const issuesText =
    evaluation.linkedIssueNumbers.length > 0
      ? evaluation.linkedIssueNumbers.map((n) => `#${String(n)}`).join("、")
      : "（无）";
  if (!evaluation.ok) {
    const lines = evaluation.violations.map((v, i) => {
      const prefix = v.path !== undefined ? `[${v.path}] ` : "";
      return `${String(i + 1)}. ${prefix}${v.message}`;
    });
    process.stderr.write(
      `${contextLabel}未通过（关联工单：${issuesText}，共 ${String(evaluation.violations.length)} 处问题）：\n${lines.join("\n")}\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `${contextLabel}通过：mode=${evaluation.mode}，is_bug=${String(evaluation.isBug)}，关联工单=${issuesText}\n`,
  );
}

function resolveLinkedIssuesOffline(
  issueNumbers: readonly number[],
  offlineJson: string,
): readonly LinkedIssueRecord[] {
  const records = parseJson(offlineJson, OfflineIssuesSchema);
  const byNum = new Map(records.map((item) => [item.number, item]));
  return issueNumbers.map((num): LinkedIssueRecord => {
    const found = byNum.get(num);
    if (found === undefined) {
      return { kind: "not_found", number: num };
    }
    return {
      kind: "issue",
      number: found.number,
      state: found.state,
      title: found.title,
      labels: found.labels,
    };
  });
}

async function runEvaluateLocal(
  values: ReadonlyMap<string, string>,
): Promise<void> {
  const cwd = values.get("cwd") ?? process.cwd();
  const offlineBody = values.get("pr-body");
  const offlineIssuesJson = values.get("issue-labels-json");

  let prMerged = false;
  let baseRef: string;
  let headRef: string;
  let linkedIssues: readonly LinkedIssueRecord[];

  if (offlineBody !== undefined && offlineIssuesJson !== undefined) {
    const repo = parseGitHubRepoSlug(
      values.get("repo") ?? "ng-technology-llc/orca-board",
    );
    baseRef = values.get("base") ?? "main";
    headRef = values.get("head") ?? "HEAD";
    const nums = extractClosingIssueNumbers(offlineBody, repo);
    linkedIssues = resolveLinkedIssuesOffline(nums, offlineIssuesJson);
  } else {
    const prNumber = requirePositiveIntFlag(values, "pr-number");
    const creds = await resolveGitHubCredentialsAndRepo(cwd);
    const client: GitHubApiClientOptions = { repo: creds.repo, token: creds.token };
    const pr = await fetchPullRequestDetails(client, prNumber);
    prMerged = pr.merged;
    baseRef = values.get("base") ?? pr.baseSha;
    headRef = values.get("head") ?? pr.headSha;
    const nums = extractClosingIssueNumbers(pr.body, creds.repo);
    linkedIssues = await Promise.all(
      nums.map((num) => fetchIssueDetails(client, num)),
    );
  }

  const mergeBaseSha = await resolveMergeBase(cwd, baseRef, headRef);
  const changedFiles = await listGitDiffChangedFiles(cwd, mergeBaseSha, headRef);
  const packageJsonDiffs = await collectLocalPackageJsonDiffs({
    cwd,
    mergeBaseSha,
    headSha: headRef,
    changedFiles,
  });
  const evaluation = evaluatePrPolicy({
    linkedIssues,
    changedFiles,
    packageJsonDiffs,
    prMerged,
  });

  await writeGitHubOutputs({
    mode: evaluation.mode,
    is_bug: String(evaluation.isBug),
    merge_base_sha: mergeBaseSha,
    head_sha: headRef,
    linked_issues: evaluation.linkedIssueNumbers.join(","),
  });
  printEvaluationReport(evaluation, "PR 策略与防改松检查");
}

async function runEvaluateApi(
  values: ReadonlyMap<string, string>,
): Promise<void> {
  const cwd = values.get("cwd") ?? process.cwd();
  const prNumber = requirePositiveIntFlag(values, "pr-number");
  const creds = await resolveGitHubCredentialsAndRepo(cwd);
  const client: GitHubApiClientOptions = { repo: creds.repo, token: creds.token };

  const pr = await fetchPullRequestDetails(client, prNumber);
  const issueNumbers = extractClosingIssueNumbers(pr.body, creds.repo);
  const [linkedIssues, filesRes] = await Promise.all([
    Promise.all(issueNumbers.map((num) => fetchIssueDetails(client, num))),
    fetchPullRequestFiles(client, prNumber, pr.changedFilesCount),
  ]);

  const packageJsonDiffs = new Map<string, PackageJsonDiffInput>();
  if (filesRes.packageJsonRefMap.size > 0) {
    const mergeBaseSha = await fetchCompareMergeBase(client, pr.baseSha, pr.headSha);
    for (const [path, refs] of filesRes.packageJsonRefMap.entries()) {
      const [baseContent, headContent] = await Promise.all([
        refs.basePath === null
          ? Promise.resolve(null)
          : fetchFileContentAtRef(client, refs.basePath, mergeBaseSha),
        refs.headPath === null
          ? Promise.resolve(null)
          : fetchFileContentAtRef(client, refs.headPath, pr.headSha),
      ]);
      packageJsonDiffs.set(path, { path, baseContent, headContent });
    }
  }

  const evaluation = evaluatePrPolicy({
    linkedIssues,
    changedFiles: filesRes.changedFiles,
    packageJsonDiffs,
    prMerged: pr.merged,
  });
  await writeGitHubOutputs({
    mode: evaluation.mode,
    is_bug: String(evaluation.isBug),
    linked_issues: evaluation.linkedIssueNumbers.join(","),
  });
  printEvaluationReport(evaluation, "主干信任根 PR 防改松守卫");
}

async function runSyncBaseConfig(
  values: ReadonlyMap<string, string>,
): Promise<void> {
  const cwd = values.get("cwd") ?? process.cwd();
  const baseSha = values.get("base");
  if (baseSha === undefined || baseSha.trim().length === 0) {
    throw new Error("sync-base-config 必须提供 --base <commit-sha>");
  }
  const result = await syncBaseProtectedConfigs({ cwd, baseSha });
  process.stdout.write(
    `主干检查配置同步完成（基准 ${baseSha}）：还原受保护整文件 ${String(result.restoredProtectedFiles.length)} 个，清理多余受保护文件 ${String(result.removedExtraProtectedFiles.length)} 个，同步 package.json scripts ${String(result.syncedPackageJsonScripts.length)} 个。\n`,
  );
}

async function runCli(): Promise<void> {
  const argv = process.argv.slice(2);
  const subcommand = argv[0] ?? "";
  const { values } = parseFlagArgs(argv.slice(1));
  switch (subcommand) {
    case "evaluate-local":
      await runEvaluateLocal(values);
      return;
    case "evaluate-api":
      await runEvaluateApi(values);
      return;
    case "sync-base-config":
      await runSyncBaseConfig(values);
      return;
    default:
      throw new Error(
        `用法：node tools/check-pr-guard.ts <evaluate-local|evaluate-api|sync-base-config> ...（收到 "${subcommand}"）`,
      );
  }
}

runCliIfMain(import.meta.url, "PR 防改松守卫", () =>
  runCli().catch((err: unknown) => {
    process.stderr.write(`PR 防改松守卫执行失败：${formatUnknownError(err)}\n`);
    process.exitCode = 1;
  }),
);
