import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCliIfMain } from "./check-shared.ts";
import { checkContractAccessPolicy } from "./hub-boundary/contract-policy.ts";
import { HUB_BOUNDARY_DEPCRUISE_RULES } from "./hub-boundary/depcruise-rules.ts";
import {
  checkDepcruiseRuleAnchors,
  checkManifestPathsExist,
  type BoundaryViolation,
} from "./hub-boundary/rule-integrity.ts";
import { checkManifestExportsExist } from "./hub-boundary/export-check.ts";
import { runCapabilityTypeProbes } from "./hub-boundary/ts-probes.ts";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");

export interface HubBoundaryCheckResult {
  readonly ok: boolean;
  readonly depcruiseRuleCount: number;
  readonly contractProcedureCount: number;
  readonly aiCallableCount: number;
  readonly typeProbeCount: number;
  readonly violations: readonly BoundaryViolation[];
}

export async function runHubBoundaryCheck(
  repoRoot: string = REPO_ROOT,
): Promise<HubBoundaryCheckResult> {
  const anchorViolations = checkDepcruiseRuleAnchors(HUB_BOUNDARY_DEPCRUISE_RULES);
  const pathViolations = await checkManifestPathsExist(repoRoot);
  const exportViolations = await checkManifestExportsExist(repoRoot);
  const contractResult = checkContractAccessPolicy();
  const probeResult = runCapabilityTypeProbes(repoRoot);

  const violations: BoundaryViolation[] = [
    ...anchorViolations,
    ...pathViolations,
    ...exportViolations,
    ...contractResult.violations.map((v) => ({
      scope: `contract:${v.path}`,
      message: v.message,
    })),
    ...probeResult.violations,
  ];

  return {
    ok: violations.length === 0,
    depcruiseRuleCount: HUB_BOUNDARY_DEPCRUISE_RULES.length,
    contractProcedureCount: contractResult.totalProcedures,
    aiCallableCount: contractResult.aiCallableCount,
    typeProbeCount: probeResult.probeCount,
    violations,
  };
}

export function formatHubBoundaryViolations(
  violations: readonly BoundaryViolation[],
): string {
  return violations.map((v, i) => `${String(i + 1)}. [${v.scope}] ${v.message}`).join("\n");
}

async function runCli(): Promise<void> {
  const result = await runHubBoundaryCheck(process.cwd());
  if (!result.ok) {
    process.stderr.write(
      `中枢能力边界检查未通过（ADR 0022），共 ${String(result.violations.length)} 处问题：\n${formatHubBoundaryViolations(result.violations)}\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `中枢能力边界检查通过（ADR 0022）：${String(result.depcruiseRuleCount)} 条依赖图规则已从仓库根锚定且文件/导出齐全，${String(result.contractProcedureCount)} 个接口权限核对通过（AI 可调 ${String(result.aiCallableCount)} 个），${String(result.typeProbeCount)} 项真实 tsconfig 编译探针全部命中。\n`,
  );
}

runCliIfMain(import.meta.url, "中枢能力边界检查", runCli);
