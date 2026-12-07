import { z } from "zod";
import type { WorkflowViolation } from "./types.ts";

/**
 * 公开仓库自 2026-12-02 起默认拦截 pull_request_target，必须同时在仓库
 * Settings -> Actions -> Policies 显式放行并在此登记，避免新工作流静默 startup_failure。
 */
export const ALLOWED_PULL_REQUEST_TARGET_WORKFLOWS: ReadonlySet<string> = new Set([
  ".github/workflows/pr-policy-guard.yml",
]);

const ALLOWED_PRT_ACTIONS: ReadonlySet<string> = new Set([
  "actions/checkout",
  "pnpm/action-setup",
  "actions/setup-node",
]);

const READONLY_PERMISSION_LEVELS: ReadonlySet<string> = new Set([
  "read",
  "none",
]);

const PINNED_ACTION_REF_RE = /^([^/\s@]+\/[^/\s@]+)@([0-9a-f]{40})$/u;
const EXPR_BLOCK_RE = /\$\{\{([\s\S]*?)\}\}/gu;
const SECRETS_TOKEN_RE =
  /\bsecrets(?:\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)|\s*\[\s*(['"])([^'"]*)\2\s*\])?/giu;
const GIT_CHECKOUT_CMD_RE =
  /\bgit\b(?:\s+(?:-[A-Za-z](?:\s+\S+)?|--[A-Za-z0-9-]+(?:=\S+)?))*\s+(?:fetch|pull|checkout|switch)\b/iu;
const GH_PR_CHECKOUT_CMD_RE =
  /\bgh\b(?:\s+(?:-[A-Za-z](?:\s+\S+)?|--[A-Za-z0-9-]+(?:=\S+)?))*\s+pr\s+checkout\b/iu;

const PlainRecordSchema = z.record(z.string(), z.unknown());

function collectDisallowedPermissionEntries(
  permissionsValue: unknown,
  scopeLabel: string,
): readonly string[] {
  if (typeof permissionsValue === "string") {
    return permissionsValue === "read-all" || permissionsValue === "write-all"
      ? [`${scopeLabel}="${permissionsValue}"`]
      : [];
  }
  const recordParsed = PlainRecordSchema.safeParse(permissionsValue);
  if (!recordParsed.success) {
    return [`${scopeLabel} 不是合法权限对象`];
  }
  const bad: string[] = [];
  for (const [scope, level] of Object.entries(recordParsed.data)) {
    if (typeof level !== "string" || !READONLY_PERMISSION_LEVELS.has(level)) {
      bad.push(`${scopeLabel}.${scope}=${JSON.stringify(level)}`);
    }
  }
  return bad;
}

function findDisallowedSecretsInString(raw: string): readonly string[] {
  const disallowed: string[] = [];
  for (const exprMatch of raw.matchAll(EXPR_BLOCK_RE)) {
    const exprBody = exprMatch[1] ?? "";
    for (const secretMatch of exprBody.matchAll(SECRETS_TOKEN_RE)) {
      const secretName = secretMatch[1] ?? secretMatch[3];
      if (secretName === undefined) {
        disallowed.push("secrets（整对象引用）");
      } else if (secretName.toUpperCase() !== "GITHUB_TOKEN") {
        disallowed.push(`secrets.${secretName}`);
      }
    }
  }
  return disallowed;
}

function collectDisallowedSecretsInValue(
  value: unknown,
  location: string,
  filePath: string,
  violations: WorkflowViolation[],
): void {
  if (typeof value === "string") {
    for (const badSecret of findDisallowedSecretsInString(value)) {
      violations.push({
        path: filePath,
        rule: "pull-request-target-disallowed-secret",
        message: `pull_request_target 工作流在 ${location} 引用了高权限密钥 ${badSecret}；仅允许引用 secrets.GITHUB_TOKEN。`,
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const [idx, item] of value.entries()) {
      collectDisallowedSecretsInValue(item, `${location}[${String(idx)}]`, filePath, violations);
    }
    return;
  }
  const parsedObj = PlainRecordSchema.safeParse(value);
  if (parsedObj.success) {
    for (const [key, nested] of Object.entries(parsedObj.data)) {
      collectDisallowedSecretsInValue(nested, `${location}.${key}`, filePath, violations);
    }
  }
}

function checkStepUsesAndCheckout(params: {
  readonly filePath: string;
  readonly jobId: string;
  readonly stepIndex: number;
  readonly usesValue: unknown;
  readonly withValue: unknown;
  readonly violations: WorkflowViolation[];
}): void {
  const stepLabel = `job "${params.jobId}" 第 ${String(params.stepIndex + 1)} 步`;
  if (typeof params.usesValue !== "string") {
    params.violations.push({
      path: params.filePath,
      rule: "workflow-structure",
      message: `${stepLabel} 的 uses 字段必须是字符串。`,
    });
    return;
  }
  const trimmedUses = params.usesValue.trim();
  const pinnedMatch = PINNED_ACTION_REF_RE.exec(trimmedUses);
  const actionSlug = pinnedMatch?.[1]?.toLowerCase();
  if (actionSlug === undefined || !ALLOWED_PRT_ACTIONS.has(actionSlug)) {
    params.violations.push({
      path: params.filePath,
      rule: "pull-request-target-disallowed-action",
      message: `pull_request_target 工作流 ${stepLabel} 使用了未白名单或未钉死 40 位 commit SHA 的 Action "${trimmedUses}"；仅允许白名单基础 Action（${[...ALLOWED_PRT_ACTIONS].join("、")}）且必须钉死 40 位 SHA。`,
    });
    return;
  }
  if (params.withValue === undefined) {
    return;
  }
  const withParsed = PlainRecordSchema.safeParse(params.withValue);
  if (!withParsed.success) {
    params.violations.push({
      path: params.filePath,
      rule: "workflow-structure",
      message: `${stepLabel} 的 with 字段必须是映射对象。`,
    });
    return;
  }
  if (actionSlug !== "actions/checkout") {
    return;
  }
  const withKeysLower = new Set(
    Object.keys(withParsed.data).map((key) => key.toLowerCase()),
  );
  if (withKeysLower.has("ref") || withKeysLower.has("repository")) {
    params.violations.push({
      path: params.filePath,
      rule: "pull-request-target-no-pr-checkout",
      message: `pull_request_target 工作流 ${stepLabel} actions/checkout 禁止指定 with.ref 或 with.repository（防止检出并执行 PR/fork 代码导致 Pwn Request）。`,
    });
  }
}

function checkStepRunCommands(params: {
  readonly filePath: string;
  readonly jobId: string;
  readonly stepIndex: number;
  readonly runValue: unknown;
  readonly violations: WorkflowViolation[];
}): void {
  const stepLabel = `job "${params.jobId}" 第 ${String(params.stepIndex + 1)} 步`;
  if (typeof params.runValue !== "string") {
    params.violations.push({
      path: params.filePath,
      rule: "workflow-structure",
      message: `${stepLabel} 的 run 字段必须是字符串。`,
    });
    return;
  }
  const normalized = params.runValue.replace(/\\\r?\n/gu, " ");
  if (GIT_CHECKOUT_CMD_RE.test(normalized) || GH_PR_CHECKOUT_CMD_RE.test(normalized)) {
    params.violations.push({
      path: params.filePath,
      rule: "pull-request-target-no-pr-checkout",
      message: `pull_request_target 工作流 ${stepLabel} 的 run 命令包含 git fetch/pull/checkout/switch 或 gh pr checkout，禁止拉取或检出 PR 代码。`,
    });
  }
}

function checkPullRequestTargetSteps(
  filePath: string,
  jobId: string,
  stepsValue: unknown,
  violations: WorkflowViolation[],
): void {
  if (!Array.isArray(stepsValue)) {
    violations.push({
      path: filePath,
      rule: "workflow-structure",
      message: `pull_request_target 工作流 job "${jobId}" 缺少合法的 steps 数组。`,
    });
    return;
  }
  for (const [idx, rawStep] of stepsValue.entries()) {
    const stepParsed = PlainRecordSchema.safeParse(rawStep);
    if (!stepParsed.success) {
      violations.push({
        path: filePath,
        rule: "workflow-structure",
        message: `pull_request_target 工作流 job "${jobId}" 第 ${String(idx + 1)} 步不是合法的映射对象。`,
      });
      continue;
    }
    if (stepParsed.data["uses"] !== undefined) {
      checkStepUsesAndCheckout({
        filePath,
        jobId,
        stepIndex: idx,
        usesValue: stepParsed.data["uses"],
        withValue: stepParsed.data["with"],
        violations,
      });
    }
    if (stepParsed.data["run"] !== undefined) {
      checkStepRunCommands({
        filePath,
        jobId,
        stepIndex: idx,
        runValue: stepParsed.data["run"],
        violations,
      });
    }
  }
}

function checkSinglePullRequestTargetJob(
  filePath: string,
  jobId: string,
  rawJob: unknown,
  violations: WorkflowViolation[],
): void {
  const jobParsed = PlainRecordSchema.safeParse(rawJob);
  if (!jobParsed.success) {
    violations.push({
      path: filePath,
      rule: "workflow-structure",
      message: `pull_request_target 工作流 job "${jobId}" 不是合法的映射对象。`,
    });
    return;
  }
  const job = jobParsed.data;
  if (job["uses"] !== undefined || job["secrets"] !== undefined) {
    violations.push({
      path: filePath,
      rule: "pull-request-target-disallowed-reusable-workflow",
      message: `pull_request_target 工作流 job "${jobId}" 禁止调用可复用工作流（jobs.<id>.uses / jobs.<id>.secrets）。`,
    });
    return;
  }
  if (job["permissions"] !== undefined) {
    const badJobPerms = collectDisallowedPermissionEntries(
      job["permissions"],
      `jobs.${jobId}.permissions`,
    );
    if (badJobPerms.length > 0) {
      violations.push({
        path: filePath,
        rule: "pull-request-target-readonly-permissions",
        message: `pull_request_target 工作流 job "${jobId}" 仅允许 read/none 权限，发现违规项：${badJobPerms.join("、")}。请移除写权限。`,
      });
    }
  }
  checkPullRequestTargetSteps(filePath, jobId, job["steps"], violations);
}

/**
 * 校验使用 pull_request_target 触发器的工作流白名单与全部安全底线。
 */
export function checkPullRequestTargetRules(
  filePath: string,
  root: Readonly<Record<string, unknown>>,
): readonly WorkflowViolation[] {
  const violations: WorkflowViolation[] = [];
  if (!ALLOWED_PULL_REQUEST_TARGET_WORKFLOWS.has(filePath)) {
    violations.push({
      path: filePath,
      rule: "pull-request-target-registration",
      message: `工作流 "${filePath}" 使用了 pull_request_target，但未在受保护白名单中登记。公开仓库默认拦截 pull_request_target（会直接 startup_failure）；如确需使用，请先在仓库 Settings -> Actions -> Policies 为该文件显式放行，再在 tools/workflows/pull-request-target-policy.ts 登记并用 node tools/check-workflows.ts --verify-github-policy 核验。`,
    });
  }
  if (root["permissions"] !== undefined) {
    const badTopPerms = collectDisallowedPermissionEntries(
      root["permissions"],
      "permissions",
    );
    if (badTopPerms.length > 0) {
      violations.push({
        path: filePath,
        rule: "pull-request-target-readonly-permissions",
        message: `pull_request_target 工作流顶层仅允许 read/none 最小只读权限，发现违规项：${badTopPerms.join("、")}。请改为显式只读权限映射。`,
      });
    }
  }
  collectDisallowedSecretsInValue(root, "workflow", filePath, violations);

  const jobsParsed = PlainRecordSchema.safeParse(root["jobs"]);
  if (!jobsParsed.success || Object.keys(jobsParsed.data).length === 0) {
    violations.push({
      path: filePath,
      rule: "workflow-structure",
      message: "pull_request_target 工作流必须包含非空的 jobs 映射对象。",
    });
    return violations;
  }
  for (const [jobId, rawJob] of Object.entries(jobsParsed.data)) {
    checkSinglePullRequestTargetJob(filePath, jobId, rawJob, violations);
  }
  return violations;
}
