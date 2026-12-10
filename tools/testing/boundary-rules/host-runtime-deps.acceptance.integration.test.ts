// #342 验收预写：第 6 条里 check:deps 的部分。#342 = 308-2 删中枢、快车道、合入门和中枢边界检查。
// 守护用：这些项在主干 9c576d1 上就是绿的，做完后必须还是绿的。
//
// 1. packages/host-runtime 的正式代码引 node:child_process、node:http、node:sqlite，check:deps 照样报错。
//    主干上挡住它们的是中枢边界检查的三条能力白名单规则（起子进程、底层网络、数据库：node:sqlite 是那里唯一挡住的数据库模块）；
//    做完后改由 .dependency-cruiser.mjs 里一条只管 host-runtime 的规则挡。照 check-deps.acceptance.integration.test.ts 的做法，
//    在临时工作区放违规文件，用仓库的 .dependency-cruiser.mjs 跑；不认规则叫什么名字，只看违规文件被报出来、检查失败。
// 2. .dependency-cruiser.mjs 里原来不属于中枢边界检查的规则一条不少：主干上 forbidden 里除了中枢边界检查那 32 条之外的
//    全部规则名（下面 KEPT_RULE_NAMES，从主干配置里取出写死），做完后都还在。
import { join } from "node:path";
import extractDepcruiseOptions from "dependency-cruiser/config-utl/extract-depcruise-options";
import { beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT, cruiseTempWorkspace, initBaseCruiseOptions } from "../fixtures/check-deps-fixture.ts";

const KEPT_RULE_NAMES = [
  "no-circular",
  "no-relative-cross-package-import",
  "no-tools-relative-escape",
  "no-cross-package-internal-bypass",
  "no-cross-app-imports",
  "apps-no-tools-import",
  "packages-no-apps-or-tools-import",
  "tools-no-apps-import",
  "board-no-node-core",
  "board-no-host-runtime",
  "contract-no-node-core",
  "contract-no-host-runtime",
  "leak-scan-no-outbound-network",
  "outbound-args-no-node-io",
  "server-adapters-no-upward-import",
  "server-service-no-upward-import",
  "server-api-no-direct-adapters-import",
  "no-prod-import-test",
  "unit-test-no-heavy-test-helpers",
  "layout-shared-no-feature-import-apps-board",
  "layout-shared-no-feature-import-apps-cli",
  "layout-shared-no-feature-import-packages-charters",
  "layout-shared-no-feature-import-packages-contract",
  "layout-shared-no-feature-import-packages-host-runtime",
  "layout-shared-no-feature-import-packages-i18n",
  "layout-shared-no-feature-import-packages-leak-scan",
  "layout-shared-no-feature-import-packages-outbound-args",
  "layout-shared-no-feature-import-tools",
];

const ruleNames: string[] = [];

beforeAll(async () => {
  await initBaseCruiseOptions();
  const options = await extractDepcruiseOptions(join(REPO_ROOT, ".dependency-cruiser.mjs"));
  for (const rule of options.ruleSet?.forbidden ?? []) {
    if (rule.name !== undefined) ruleNames.push(rule.name);
  }
});

const HOST_RUNTIME_IMPORTS = [
  { module: "node:child_process", what: "starting a subprocess", source: 'import { spawn } from "node:child_process";\nexport const run = spawn;\n', target: /(?:^|:)child_process$/u },
  { module: "node:http", what: "networking", source: 'import { request } from "node:http";\nexport const send = request;\n', target: /(?:^|:)http$/u },
  { module: "node:sqlite", what: "opening a database", source: 'import { DatabaseSync } from "node:sqlite";\nexport const open = (file: string) => new DatabaseSync(file);\n', target: /(?:^|:)sqlite$/u },
] as const;

describe("criterion 6 (guard): check:deps still blocks host-runtime from subprocess, network and database modules", () => {
  it.each(HOST_RUNTIME_IMPORTS)("criterion 6: a host-runtime source file importing $module ($what) is reported by check:deps", async ({ source, target }) => {
    const file = "packages/host-runtime/src/config/uses-forbidden-capability.ts";
    const outcome = await cruiseTempWorkspace({ [file]: source });
    const fromFile = outcome.result.summary.violations.filter((violation) => violation.from === file);
    expect({
      failed: outcome.exitCode !== 0,
      reportsTheModule: fromFile.some((violation) => target.test(violation.to)),
      printed: outcome.errLongOutput.includes(file),
    }).toEqual({ failed: true, reportsTheModule: true, printed: true });
  });
});

it("criterion 6 (guard): every .dependency-cruiser.mjs rule that was not part of the hub boundary check is still there", () => {
  expect(ruleNames.length).toBeGreaterThan(0);
  expect(KEPT_RULE_NAMES.filter((name) => !ruleNames.includes(name))).toEqual([]);
});
