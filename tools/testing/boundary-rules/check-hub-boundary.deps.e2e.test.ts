import { beforeAll, describe, expect, it } from "vitest";
import {
  DISPATCH_AND_EXIT_CASES,
  HUB_CLI_BOARD_AND_FRONT_GATE_CASES,
  PRIMITIVE_AND_STORAGE_CASES,
  type DepInjectionCase,
} from "../../hub-boundary/dep-injection-cases.ts";
import { HUB_BOUNDARY_DEPCRUISE_RULES } from "../../hub-boundary/depcruise-rules.ts";
import {
  cruiseTempWorkspace,
  initBaseCruiseOptions,
} from "../fixtures/check-deps-fixture.ts";

beforeAll(async () => {
  await initBaseCruiseOptions();
});

async function collectViolatedRules(
  cases: readonly DepInjectionCase[],
  coveredRules: Set<string>,
): Promise<readonly { readonly expected: string; readonly exitCode: number; readonly hits: readonly string[] }[]> {
  const results: { readonly expected: string; readonly exitCode: number; readonly hits: readonly string[] }[] = [];
  for (const item of cases) {
    const outcome = await cruiseTempWorkspace(item.files);
    const hits = outcome.result.summary.violations.map((v) => v.rule.name);
    results.push({ expected: item.rule, exitCode: outcome.exitCode, hits });
    coveredRules.add(item.rule);
  }
  return results;
}

describe("ADR 0022 依赖图 30 条禁令逐条注入必红与后续功能预留正例", () => {
  const coveredRules = new Set<string>();

  it("底层原语与存储封装（8 条规则）逐条越界必红", async () => {
    const outcomes = await collectViolatedRules(PRIMITIVE_AND_STORAGE_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
  });

  it("派发口、交办人出口、组装模块与状态写入口（7 条规则）逐条越界必红", async () => {
    const outcomes = await collectViolatedRules(DISPATCH_AND_EXIT_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
  });

  it("中枢子目录、CLI、看板、前台与 leak-scan 边界（15 条规则）逐条越界必红且覆盖全集", async () => {
    const outcomes = await collectViolatedRules(HUB_CLI_BOARD_AND_FRONT_GATE_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
    const allRuleNames = new Set(HUB_BOUNDARY_DEPCRUISE_RULES.map((r) => r.name ?? ""));
    expect(coveredRules).toEqual(allRuleNames);
  });
});
