export const CI_CHECK_ENV: Readonly<Record<string, string>> = {
  CI: "true",
  GITHUB_ACTIONS: "true",
};

export const CI_ENV_WRAPPER_PREFIX = "node tools/run-with-ci-env.ts ";

export const CI_WRAPPED_SCRIPT_NAMES: readonly string[] = [
  "typecheck",
  "lint",
  "test",
  "test:coverage",
  "check:layout",
  "check:deps",
  "check:dup",
  "check:unused",
  "check:stopgap",
  "check:adr",
  "check:glossary",
];

export const CI_CHECK_STEP_SCRIPTS: readonly string[] = [
  "typecheck",
  "lint",
  "test",
  "check:layout",
  "check:deps",
  "check:dup",
  "check:unused",
  "check:stopgap",
  "check:adr",
  "check:glossary",
];

function formatCiEnvPairs(): string {
  return Object.entries(CI_CHECK_ENV)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");
}

export const CI_ENV_NOTICE = `[orca-board] 以上检查已在与 CI 一致的环境变量（${formatCiEnvPairs()}）下运行；本地检查默认按 CI 环境执行以提前暴露工具行为差异，请勿为了本地方便去掉这些环境变量（见 Issue #60）。`;

export function buildCiCheckEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return {
    ...baseEnv,
    ...CI_CHECK_ENV,
  };
}

function isEverySegmentWrapped(scriptCommand: string): boolean {
  const segments = scriptCommand
    .split("&&")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return false;
  }
  return segments.every((segment) => segment.startsWith(CI_ENV_WRAPPER_PREFIX));
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function hasPnpmRunStep(text: string, scriptName: string): boolean {
  const pattern = new RegExp(`\\bpnpm\\s+run\\s+${escapeRegExp(scriptName)}(?![\\w:-])`, "u");
  return pattern.test(text);
}

export function findCiEnvConfigViolations(params: {
  readonly packageScripts: Readonly<Record<string, string>>;
  readonly ciWorkflowYaml: string;
}): readonly string[] {
  const violations: string[] = [];

  for (const scriptName of CI_WRAPPED_SCRIPT_NAMES) {
    const command = params.packageScripts[scriptName];
    if (command === undefined) {
      violations.push(
        `package.json 缺少脚本 "${scriptName}"；请补回并通过 "${CI_ENV_WRAPPER_PREFIX}..." 运行以保持本地与 CI 环境变量一致（${formatCiEnvPairs()}）。`,
      );
      continue;
    }
    if (!isEverySegmentWrapped(command)) {
      violations.push(
        `package.json 的脚本 "${scriptName}" 未全部通过 "${CI_ENV_WRAPPER_PREFIX.trim()}" 注入 CI 环境变量（${formatCiEnvPairs()}）。本地检查已按 CI 环境运行，请勿为了本地方便去掉包装器。`,
      );
    }
  }

  const checkScript = params.packageScripts["check"];
  if (checkScript === undefined) {
    violations.push('package.json 缺少总检查脚本 "check"；请补回并串联全部检查步骤。');
  } else {
    for (const stepName of CI_CHECK_STEP_SCRIPTS) {
      if (!hasPnpmRunStep(checkScript, stepName)) {
        violations.push(
          `package.json 的 "check" 缺少 "pnpm run ${stepName}"；请保持本地总检查与 CI 覆盖同一批步骤。`,
        );
      }
    }
  }

  for (const stepName of CI_CHECK_STEP_SCRIPTS) {
    if (!hasPnpmRunStep(params.ciWorkflowYaml, stepName)) {
      violations.push(
        `.github/workflows/ci.yml 缺少 "pnpm run ${stepName}"；请让 CI 与本地 pnpm run check 调用同一批经 tools/run-with-ci-env.ts 包装的脚本。`,
      );
    }
  }

  return violations;
}
