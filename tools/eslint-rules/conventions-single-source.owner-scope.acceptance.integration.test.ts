// #194 验收打回：第 2 条「除了定它的那一处、tools/guard 登记、测试和夹具，再没有放行的路径」。
// 「定它的那一处」是仓库根下的 packages/host-runtime/、packages/contract/、packages/leak-scan/ 本身；
// 别的程序或工具里碰巧有一层叫 packages/<包名>/ 的文件夹，不是定它的那一处，照样要拦。
// 哪些规则算这条检查，和第 1、2 条同一张用例表、同一种认定，见 conventions-single-source.acceptance-test-fixture.ts。
import { beforeAll, expect, it } from "vitest";
import {
  PROBES,
  collectCaseOutcomes,
  createCheckOnlyEslint,
  lintAt,
  type OwnerPackage,
} from "./conventions-single-source.acceptance-test-fixture.ts";

let checkRuleIds: ReadonlySet<string> = new Set();

beforeAll(async () => {
  ({ checkRuleIds } = await collectCaseOutcomes());
});

const NESTED_LOOKALIKES: readonly { readonly owner: OwnerPackage; readonly path: string }[] = [
  { owner: "host-runtime", path: "apps/cli/src/packages/host-runtime/conventions-sample.ts" },
  { owner: "contract", path: "tools/packages/contract/conventions-sample.ts" },
  { owner: "leak-scan", path: "apps/server/src/packages/leak-scan/conventions-sample.ts" },
];

for (const item of NESTED_LOOKALIKES) {
  it(`第 2 条：${item.path} 不是定 ${item.owner} 约定的那一处，写死它的约定照样变红`, async () => {
    expect([...checkRuleIds], "仓库 eslint 配置里找不到这条检查").not.toEqual([]);
    const eslint = createCheckOnlyEslint(checkRuleIds);
    const messages = await lintAt(eslint, PROBES[item.owner], item.path);
    expect(messages, `${item.path} 被当成了 packages/${item.owner}/ 放行`).not.toEqual([]);
  });
}
