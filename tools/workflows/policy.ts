import { parseDocument } from "yaml";
import { z } from "zod";
import { compareCodeUnitOrder } from "../check-shared.ts";

export interface WorkflowFileInput {
  readonly path: string;
  readonly content: string;
}

export interface WorkflowViolation {
  readonly path: string;
  readonly rule: string;
  readonly message: string;
  readonly line?: number;
  readonly column?: number;
}

/**
 * 公开仓库自 2026-12-02 起默认拦截 pull_request_target，必须同时在仓库
 * Settings -> Actions -> Policies 显式放行并在此登记，避免新工作流静默 startup_failure。
 */
export const ALLOWED_PULL_REQUEST_TARGET_WORKFLOWS: ReadonlySet<string> = new Set([
  ".github/workflows/pr-policy-guard.yml",
]);

const READONLY_PERMISSION_LEVELS: ReadonlySet<string> = new Set([
  "read",
  "none",
]);

const CHECKOUT_ACTION_RE = /^actions\/checkout(?:@|$)/u;

const PlainRecordSchema = z.record(z.string(), z.unknown());
const StringArraySchema = z.array(z.string());
const StepSchema = z.object({
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});
const JobSchema = z.object({
  permissions: z.unknown().optional(),
  steps: z.array(z.unknown()).optional(),
});

function parseWorkflowRoot(
  file: WorkflowFileInput,
):
  | { readonly ok: true; readonly root: Record<string, unknown> }
  | { readonly ok: false; readonly violations: readonly WorkflowViolation[] } {
  const doc = parseDocument(file.content);
  if (doc.errors.length > 0) {
    return {
      ok: false,
      violations: doc.errors.map((err) => {
        const pos = err.linePos?.[0];
        return {
          path: file.path,
          rule: "yaml-syntax",
          message: `YAML 语法错误：${err.message}。请修复工作流 YAML 语法，否则 GitHub Actions 会直接 startup_failure。`,
          ...(pos !== undefined ? { line: pos.line, column: pos.col } : {}),
        };
      }),
    };
  }
  const parsed = PlainRecordSchema.safeParse(doc.toJS());
  if (!parsed.success) {
    return {
      ok: false,
      violations: [
        {
          path: file.path,
          rule: "workflow-root",
          message:
            "工作流文件顶层必须是 YAML 映射对象（包含 on、permissions、jobs 等键）。",
        },
      ],
    };
  }
  return { ok: true, root: parsed.data };
}

export function extractWorkflowTriggerEvents(
  root: Readonly<Record<string, unknown>>,
): readonly string[] {
  const onValue = root["on"];
  if (typeof onValue === "string") {
    return [onValue];
  }
  const arrayParsed = StringArraySchema.safeParse(onValue);
  if (arrayParsed.success) {
    return [...new Set(arrayParsed.data)].sort(compareCodeUnitOrder);
  }
  const mapParsed = PlainRecordSchema.safeParse(onValue);
  if (mapParsed.success) {
    return Object.keys(mapParsed.data).sort(compareCodeUnitOrder);
  }
  return [];
}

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

function checkPullRequestTargetJobs(
  filePath: string,
  jobsValue: unknown,
): readonly WorkflowViolation[] {
  const jobsParsed = PlainRecordSchema.safeParse(jobsValue);
  if (!jobsParsed.success) {
    return [];
  }
  const violations: WorkflowViolation[] = [];
  for (const [jobId, rawJob] of Object.entries(jobsParsed.data)) {
    const jobParsed = JobSchema.safeParse(rawJob);
    if (!jobParsed.success) continue;
    if (jobParsed.data.permissions !== undefined) {
      const badJobPerms = collectDisallowedPermissionEntries(
        jobParsed.data.permissions,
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
    violations.push(
      ...checkPullRequestTargetSteps(filePath, jobId, jobParsed.data.steps ?? []),
    );
  }
  return violations;
}

function checkPullRequestTargetSteps(
  filePath: string,
  jobId: string,
  steps: readonly unknown[],
): readonly WorkflowViolation[] {
  const violations: WorkflowViolation[] = [];
  for (const [idx, rawStep] of steps.entries()) {
    const stepParsed = StepSchema.safeParse(rawStep);
    if (!stepParsed.success) continue;
    const uses = stepParsed.data.uses?.trim();
    if (uses === undefined || !CHECKOUT_ACTION_RE.test(uses)) continue;
    const withMap = stepParsed.data.with;
    if (withMap === undefined) continue;
    if (withMap["ref"] !== undefined || withMap["repository"] !== undefined) {
      violations.push({
        path: filePath,
        rule: "pull-request-target-no-pr-checkout",
        message: `pull_request_target 工作流 job "${jobId}" 第 ${String(idx + 1)} 步 actions/checkout 禁止指定 with.ref 或 with.repository（防止检出并执行 PR/fork 代码导致 Pwn Request）。`,
      });
    }
  }
  return violations;
}

function checkPullRequestTargetRules(
  filePath: string,
  root: Readonly<Record<string, unknown>>,
): readonly WorkflowViolation[] {
  const violations: WorkflowViolation[] = [];
  if (!ALLOWED_PULL_REQUEST_TARGET_WORKFLOWS.has(filePath)) {
    violations.push({
      path: filePath,
      rule: "pull-request-target-registration",
      message: `工作流 "${filePath}" 使用了 pull_request_target，但未在受保护白名单中登记。公开仓库默认拦截 pull_request_target（会直接 startup_failure）；如确需使用，请先在仓库 Settings -> Actions -> Policies 为该文件显式放行，再在 tools/workflows/policy.ts 登记并用 node tools/check-workflows.ts --verify-github-policy 核验。`,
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
  violations.push(...checkPullRequestTargetJobs(filePath, root["jobs"]));
  return violations;
}

/**
 * 对单份 GitHub Actions 工作流执行策略与安全边界静态校验。
 */
export function evaluateWorkflowFilePolicies(
  file: WorkflowFileInput,
): readonly WorkflowViolation[] {
  const parsed = parseWorkflowRoot(file);
  if (!parsed.ok) {
    return parsed.violations;
  }
  const violations: WorkflowViolation[] = [];
  if (parsed.root["permissions"] === undefined) {
    violations.push({
      path: file.path,
      rule: "explicit-top-level-permissions",
      message:
        '工作流必须显式声明顶层 "permissions"（按最小权限原则配置），请补充顶层 permissions 字段。',
    });
  }
  const triggers = extractWorkflowTriggerEvents(parsed.root);
  if (triggers.includes("pull_request_target")) {
    violations.push(...checkPullRequestTargetRules(file.path, parsed.root));
  }
  return violations;
}

/**
 * 收集所有触发器含 pull_request_target 的工作流路径（供在线 Actions Policy 核对使用）。
 */
export function collectPullRequestTargetWorkflows(
  files: readonly WorkflowFileInput[],
): readonly string[] {
  const matched: string[] = [];
  for (const file of files) {
    const parsed = parseWorkflowRoot(file);
    if (!parsed.ok) continue;
    if (extractWorkflowTriggerEvents(parsed.root).includes("pull_request_target")) {
      matched.push(file.path);
    }
  }
  return matched.sort(compareCodeUnitOrder);
}
