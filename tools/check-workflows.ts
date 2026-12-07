import {
  compareCodeUnitOrder,
  formatUnknownError,
  listGitWorkspaceFiles,
  readRepoTrackedFileText,
  runCliIfMain,
} from "./check-shared.ts";
import { resolveGitHubCredentialsAndRepo } from "./stopgap-github.ts";
import { runActionlintOnFiles } from "./workflows/actionlint-runner.ts";
import {
  evaluateGitHubActionsPolicies,
  fetchRepositoryActionsPolicies,
  type GitHubActionsPolicy,
} from "./workflows/github-policy.ts";
import {
  collectPullRequestTargetWorkflows,
  evaluateWorkflowFilePolicies,
  type WorkflowFileInput,
  type WorkflowViolation,
} from "./workflows/policy.ts";

const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/u;

export interface WorkflowCheckOptions {
  readonly cwd: string;
  readonly workflowFiles?: readonly WorkflowFileInput[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly actionlintBin?: string;
  readonly skipActionlint?: boolean;
  readonly githubPolicies?: readonly GitHubActionsPolicy[];
}

export interface WorkflowCheckResult {
  readonly ok: boolean;
  readonly checkedFiles: number;
  readonly pullRequestTargetWorkflows: readonly string[];
  readonly violations: readonly WorkflowViolation[];
}

async function loadRepoWorkflowFiles(
  cwd: string,
): Promise<readonly WorkflowFileInput[]> {
  const allFiles = await listGitWorkspaceFiles(cwd);
  const workflowPaths = allFiles
    .filter((filePath) => WORKFLOW_FILE_RE.test(filePath))
    .sort(compareCodeUnitOrder);
  const loaded: WorkflowFileInput[] = [];
  for (const filePath of workflowPaths) {
    const content = await readRepoTrackedFileText(cwd, filePath, {
      fatalUtf8: true,
    });
    if (content !== null) {
      loaded.push({ path: filePath, content });
    }
  }
  return loaded;
}

function compareViolations(a: WorkflowViolation, b: WorkflowViolation): number {
  if (a.path !== b.path) {
    return compareCodeUnitOrder(a.path, b.path);
  }
  const lineDiff = (a.line ?? 0) - (b.line ?? 0);
  if (lineDiff !== 0) {
    return lineDiff;
  }
  return compareCodeUnitOrder(a.rule, b.rule);
}

export async function checkWorkflows(
  options: WorkflowCheckOptions,
): Promise<WorkflowCheckResult> {
  const files =
    options.workflowFiles ?? (await loadRepoWorkflowFiles(options.cwd));
  const violations: WorkflowViolation[] = [];

  for (const file of files) {
    violations.push(...evaluateWorkflowFilePolicies(file));
  }

  if (options.skipActionlint !== true && files.length > 0) {
    const actionlintViolations = await runActionlintOnFiles({
      cwd: options.cwd,
      workflowPaths: files.map((file) => file.path),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.actionlintBin !== undefined
        ? { actionlintBin: options.actionlintBin }
        : {}),
    });
    violations.push(...actionlintViolations);
  }

  const prTargetWorkflows = collectPullRequestTargetWorkflows(files);
  if (options.githubPolicies !== undefined) {
    violations.push(
      ...evaluateGitHubActionsPolicies({
        requiredPullRequestTargetWorkflows: prTargetWorkflows,
        policies: options.githubPolicies,
      }),
    );
  }

  violations.sort(compareViolations);
  return {
    ok: violations.length === 0,
    checkedFiles: files.length,
    pullRequestTargetWorkflows: prTargetWorkflows,
    violations,
  };
}

export function formatWorkflowViolations(
  violations: readonly WorkflowViolation[],
): string {
  return violations
    .map((v) => {
      const loc =
        v.line !== undefined
          ? `:${String(v.line)}${v.column !== undefined ? `:${String(v.column)}` : ""}`
          : "";
      return `${v.path}${loc} [${v.rule}]: ${v.message}`;
    })
    .join("\n");
}

async function runCli(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const verifyGitHubPolicy = args.has("--verify-github-policy");
  const cwd = process.cwd();

  let githubPolicies: readonly GitHubActionsPolicy[] | undefined;
  if (verifyGitHubPolicy) {
    const creds = await resolveGitHubCredentialsAndRepo(cwd);
    githubPolicies = await fetchRepositoryActionsPolicies({
      repo: creds.repo,
      token: creds.token,
    });
  }

  const result = await checkWorkflows({
    cwd,
    ...(githubPolicies !== undefined ? { githubPolicies } : {}),
  });
  if (!result.ok) {
    process.stderr.write(
      `GitHub Actions 工作流检查未通过，共 ${String(result.violations.length)} 处问题：\n${formatWorkflowViolations(result.violations)}\n`,
    );
    process.exitCode = 1;
    return;
  }
  const policyNote = verifyGitHubPolicy
    ? `，已在线核验仓库 Actions Policies 放行 ${String(result.pullRequestTargetWorkflows.length)} 个 pull_request_target 工作流`
    : "";
  process.stdout.write(
    `GitHub Actions 工作流检查通过：已通过 actionlint 与策略守卫校验 ${String(result.checkedFiles)} 个工作流文件${policyNote}。\n`,
  );
}

runCliIfMain(import.meta.url, "GitHub Actions 工作流检查", () =>
  runCli().catch((err: unknown) => {
    process.stderr.write(
      `GitHub Actions 工作流检查执行失败：${formatUnknownError(err)}\n`,
    );
    process.exitCode = 1;
  }),
);
