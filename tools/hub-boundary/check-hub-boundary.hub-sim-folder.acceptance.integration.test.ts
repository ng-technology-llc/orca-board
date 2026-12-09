// #264 验收预写：B2④。中枢模拟帮手可以放进 apps/server/src/service/hub/sim/hub-sim-*.ts：
// 作为来源引模拟环境（../hub-sim-env.ts、../hub-sim-driver.ts）放行；service/hub/ 下的测试引它放行；
// 正式代码引它照旧报 hub-boundary-hub-sim-no-prod-import；放到别的子文件夹（如 rule-tracks/）引模拟环境照旧报错。
import { beforeAll, describe, expect, it } from "vitest";
import { cruiseTempWorkspace, initBaseCruiseOptions } from "../testing/fixtures/check-deps-fixture.ts";

const RULE_NAME = "hub-boundary-hub-sim-no-prod-import";
const HUB_DIR = "apps/server/src/service/hub";

const SIM_ENV_FILE = `${HUB_DIR}/hub-sim-env.ts`;
const SIM_DRIVER_FILE = `${HUB_DIR}/hub-sim-driver.ts`;
const SIM_TARGETS: Readonly<Record<string, string>> = {
  [SIM_ENV_FILE]: "export interface HubSimEnv {\n  readonly tick: number;\n}\n",
  [SIM_DRIVER_FILE]: "export function driveHubSim(): number {\n  return 0;\n}\n",
};

function simUserSource(relativePrefix: string): string {
  return [
    `import type { HubSimEnv } from "${relativePrefix}/hub-sim-env.ts";`,
    `import { driveHubSim } from "${relativePrefix}/hub-sim-driver.ts";`,
    "",
    "export function useSim(env: HubSimEnv): number {",
    "  return env.tick + driveHubSim();",
    "}",
    "",
  ].join("\n");
}

async function violationsOf(
  extraFiles: Readonly<Record<string, string>>,
): Promise<{ readonly all: readonly string[]; readonly exitCode: number }> {
  const outcome = await cruiseTempWorkspace({ ...SIM_TARGETS, ...extraFiles });
  return {
    all: outcome.result.summary.violations.map((v) => `${v.rule.name}: ${v.from} → ${v.to}`),
    exitCode: outcome.exitCode,
  };
}

beforeAll(async () => {
  await initBaseCruiseOptions();
});

describe("#264 B2④ service/hub/sim/hub-sim-*.ts 与 service/hub/ 下的测试可以引模拟环境", () => {
  it("#264 B2④：service/hub/sim/hub-sim-*.ts 引 ../hub-sim-env.ts、../hub-sim-driver.ts 放行", async () => {
    const outcome = await violationsOf({ [`${HUB_DIR}/sim/hub-sim-helper.ts`]: simUserSource("..") });
    expect(outcome.all).toEqual([]);
    expect(outcome.exitCode).toBe(0);
  });

  it("#264 B2④：service/hub/ 下的测试引模拟帮手 sim/hub-sim-*.ts 放行", async () => {
    const outcome = await violationsOf({
      [`${HUB_DIR}/sim/hub-sim-helper.ts`]: simUserSource(".."),
      [`${HUB_DIR}/hub-sim-helper-user.test.ts`]: [
        'import { useSim } from "./sim/hub-sim-helper.ts";',
        "",
        "export const probe = useSim;",
        "",
      ].join("\n"),
    });
    expect(outcome.all).toEqual([]);
    expect(outcome.exitCode).toBe(0);
  });
});

describe("#264 B2④ 正式代码和别的子文件夹照旧被拦", () => {
  it("#264 B2④：正式代码（service/hub/processor/ 下的非测试文件）引模拟环境报 hub-boundary-hub-sim-no-prod-import", async () => {
    const outcome = await violationsOf({
      [`${HUB_DIR}/processor/hub-processor-fixture.ts`]: simUserSource(".."),
    });
    const hits = outcome.all.filter((line) => line.startsWith(`${RULE_NAME}: `));
    expect(hits).toContain(
      `${RULE_NAME}: ${HUB_DIR}/processor/hub-processor-fixture.ts → ${SIM_ENV_FILE}`,
    );
    expect(hits).toContain(
      `${RULE_NAME}: ${HUB_DIR}/processor/hub-processor-fixture.ts → ${SIM_DRIVER_FILE}`,
    );
    expect(outcome.exitCode).not.toBe(0);
  });

  it("#264 B2④：正式代码（service/hub/processor/ 下的非测试文件）引 sim/hub-sim-*.ts 报 hub-boundary-hub-sim-no-prod-import", async () => {
    const outcome = await violationsOf({
      [`${HUB_DIR}/sim/hub-sim-helper.ts`]: simUserSource(".."),
      [`${HUB_DIR}/processor/hub-processor-fixture.ts`]: [
        'import { useSim } from "../sim/hub-sim-helper.ts";',
        "",
        "export const probe = useSim;",
        "",
      ].join("\n"),
    });
    const hits = outcome.all.filter((line) => line.startsWith(`${RULE_NAME}: `));
    expect(hits).toContain(
      `${RULE_NAME}: ${HUB_DIR}/processor/hub-processor-fixture.ts → ${HUB_DIR}/sim/hub-sim-helper.ts`,
    );
    expect(outcome.exitCode).not.toBe(0);
  });

  it("#264 B2④：放到 service/hub/rule-tracks/ 这类别的子文件夹的帮手引模拟环境报 hub-boundary-hub-sim-no-prod-import", async () => {
    const outcome = await violationsOf({
      [`${HUB_DIR}/rule-tracks/hub-sim-helper.ts`]: simUserSource(".."),
    });
    const hits = outcome.all.filter((line) => line.startsWith(`${RULE_NAME}: `));
    expect(hits).toContain(
      `${RULE_NAME}: ${HUB_DIR}/rule-tracks/hub-sim-helper.ts → ${SIM_ENV_FILE}`,
    );
    expect(hits).toContain(
      `${RULE_NAME}: ${HUB_DIR}/rule-tracks/hub-sim-helper.ts → ${SIM_DRIVER_FILE}`,
    );
    expect(outcome.exitCode).not.toBe(0);
  });
});
