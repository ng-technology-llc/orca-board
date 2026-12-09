// #243 验收预写：4b⑦ 封存预检。封存测试路径与工作组冻结的 allowedPaths 合并去重后超过上限（maxFiles，快车道默认 3）
// 或其中任何一个命中受保护路径（与 guard 同一套规则：*.acceptance.test.*、acceptance/ 目录、tools/、.github/ 等）就拒绝。
import { expect, it } from "vitest";
import { preflightSealedTests } from "./seal-preflight.ts";

const TEST_A = "apps/server/src/demo/widget.test.ts";
const TEST_B = "apps/server/src/demo/widget.edge.test.ts";
const IMPL_A = "apps/server/src/demo/widget.ts";
const IMPL_B = "apps/server/src/demo/widget-helper.ts";

function preflight(testPaths: readonly string[], allowedPaths: readonly string[]): Promise<unknown> {
  return Promise.resolve(preflightSealedTests({ testPaths, allowedPaths, maxFiles: 3 }));
}

it("#243 4b⑦ 正例：1 个封存测试 + 2 个实现文件，合并去重后正好 3 个 → 放行", async () => {
  await expect(preflight([TEST_A], [IMPL_A, IMPL_B])).resolves.toMatchObject({ ok: true });
});

it("#243 4b⑦ 正例：allowedPaths 里已含封存测试路径，去重后正好 3 个 → 放行", async () => {
  await expect(preflight([TEST_A], [TEST_A, IMPL_A, IMPL_B])).resolves.toMatchObject({ ok: true });
});

it("#243 4b⑦ 正例：2 个封存测试 + 1 个实现文件 = 3 → 放行", async () => {
  await expect(preflight([TEST_A, TEST_B], [IMPL_A])).resolves.toMatchObject({ ok: true });
});

it("#243 4b⑦ 2 个封存测试 + 2 个实现文件，合并去重后 4 个 → too_many_files", async () => {
  await expect(preflight([TEST_A, TEST_B], [IMPL_A, IMPL_B])).resolves.toMatchObject({ ok: false, code: "too_many_files" });
});

it("#243 4b⑦ allowedPaths 含其中一个测试路径，去重后仍是 4 个 → too_many_files", async () => {
  await expect(preflight([TEST_A, TEST_B], [TEST_A, IMPL_A, IMPL_B])).resolves.toMatchObject({
    ok: false,
    code: "too_many_files",
  });
});

it.each([
  "apps/server/src/demo/widget.acceptance.test.ts",
  "apps/server/src/demo/acceptance/widget.test.ts",
  "tools/demo/widget.test.ts",
])("#243 4b⑦ 封存测试路径 %s 命中受保护路径 → protected_path", async (protectedTestPath) => {
  await expect(preflight([protectedTestPath], [IMPL_A])).resolves.toMatchObject({ ok: false, code: "protected_path" });
});

it.each([".github/workflows/ci.yml", "vitest.config.ts", "package.json"])(
  "#243 4b⑦ allowedPaths 里的 %s 命中受保护路径（合并后的集合命中）→ protected_path",
  async (protectedPath) => {
    await expect(preflight([TEST_A], [protectedPath])).resolves.toMatchObject({ ok: false, code: "protected_path" });
  },
);
