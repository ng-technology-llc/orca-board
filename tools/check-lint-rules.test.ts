import { resolve } from "node:path";
import { ESLint } from "eslint";
import { expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "..");

function createRepoEslint(): ESLint {
  return new ESLint({ cwd: REPO_ROOT });
}

async function lintSnippet(
  eslint: ESLint,
  code: string,
  relativePath: string,
): Promise<readonly string[]> {
  const results = await eslint.lintText(code, {
    filePath: resolve(REPO_ROOT, relativePath),
  });
  return results.flatMap((res) =>
    res.messages.map((msg) => msg.ruleId ?? "fatal"),
  );
}

it("复现调研坑 1：只写注释的空 catch 能过内置 no-empty，但会被本仓规则拦下", async () => {
  const jsCode = "export function f() { try { Math.random(); } catch { /* 忽略 */ } }\n";
  const tsCode = "export function f(): void { try { Math.random(); } catch { /* 忽略 */ } }\n";

  const plainNoEmpty = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.js"],
        rules: { "no-empty": "error" },
      },
    ],
  });
  const plainResults = await plainNoEmpty.lintText(jsCode, { filePath: "sample.js" });
  expect(plainResults.flatMap((r) => r.messages)).toEqual([]);

  const repoEslint = createRepoEslint();
  const repoRules = await lintSnippet(repoEslint, tsCode, "packages/contract/src/index.ts");
  expect(repoRules).toContain("orca/no-swallowed-error");
});

it("类型类规则：拦下 switch 漏分支、隐式布尔转换、变量遮蔽、==、导出函数漏返回类型", async () => {
  const eslint = createRepoEslint();
  const badCode = [
    'type Kind = "a" | "b";',
    "const outer = 1;",
    "export function check(kind: Kind, text: string, n: number) {",
    "  const outer = 2;",
    "  if (text) {",
    "    if (n == outer) {",
    "      switch (kind) {",
    '        case "a":',
    "          return 1;",
    "      }",
    "    }",
    "  }",
    "  return 0;",
    "}",
    "",
  ].join("\n");

  const rules = await lintSnippet(eslint, badCode, "packages/contract/src/index.ts");
  expect(rules).toContain("@typescript-eslint/switch-exhaustiveness-check");
  expect(rules).toContain("@typescript-eslint/strict-boolean-expressions");
  expect(rules).toContain("@typescript-eslint/no-shadow");
  expect(rules).toContain("eqeqeq");
  expect(rules).toContain("@typescript-eslint/explicit-module-boundary-types");

  const goodCode = [
    'type Kind = "a" | "b";',
    "export function check(kind: Kind, text: string, n: number): number {",
    "  if (text.length === 0 || n !== 2) {",
    "    return 0;",
    "  }",
    "  switch (kind) {",
    '    case "a":',
    "      return 1;",
    '    case "b":',
    "      return 2;",
    "  }",
    "}",
    "",
  ].join("\n");
  expect(await lintSnippet(eslint, goodCode, "packages/contract/src/index.ts")).toEqual([]);
});

it("测试类规则：拦下 skip、only、无断言测试、条件断言、固定等待、mock 自身模块、retry", async () => {
  const eslint = createRepoEslint();
  const badTest = [
    'import { expect, it, vi } from "vitest";',
    'vi.mock("./parse-json.ts");',
    'it.skip("skipped", () => { expect(1).toBe(1); });',
    'it.only("focused", () => { expect(1).toBe(1); });',
    'it("empty", () => { Math.random(); });',
    'it("cond", () => { if (Math.random() > 0) { expect(1).toBe(1); } });',
    'it("sleep", { retry: 2 }, () => { setTimeout(() => { Math.random(); }, 10); expect(1).toBe(1); });',
    "",
  ].join("\n");

  const rules = await lintSnippet(eslint, badTest, "packages/contract/src/parse-json.test.ts");
  expect(rules).toContain("vitest/no-disabled-tests");
  expect(rules).toContain("vitest/no-focused-tests");
  expect(rules).toContain("vitest/expect-expect");
  expect(rules).toContain("vitest/no-conditional-expect");
  expect(rules).toContain("orca/no-fixed-sleep-in-test");
  expect(rules).toContain("orca/no-mock-own-modules");
  expect(rules).toContain("orca/no-test-retry");
});

it("复杂度与体积规则：拦下嵌套超过 3 层、高认知复杂度、单函数超过 60 行、单文件超过 300 行", async () => {
  const eslint = createRepoEslint();
  const deepCode = [
    "export function deep(a: boolean, b: boolean, c: boolean, d: boolean): number {",
    "  let total = 0;",
    "  if (a) {",
    "    if (b) {",
    "      if (c) {",
    "        if (d) {",
    "          total += 1;",
    "        }",
    "      }",
    "    }",
    "  }",
    "  if (a) { if (b) { if (c) { total += 2; } } }",
    "  if (a) { if (b) { if (d) { total += 3; } } }",
    "  return total;",
    "}",
    "",
  ].join("\n");

  const deepRules = await lintSnippet(eslint, deepCode, "packages/contract/src/index.ts");
  expect(deepRules).toContain("max-depth");
  expect(deepRules).toContain("sonarjs/cognitive-complexity");

  const longFnLines: string[] = [];
  for (let idx = 0; idx < 62; idx += 1) {
    longFnLines.push(`  total += ${String(idx)};`);
  }
  const longFnCode = `export function longFn(): number {\n  let total = 0;\n${longFnLines.join("\n")}\n  return total;\n}\n`;
  expect(await lintSnippet(eslint, longFnCode, "packages/contract/src/index.ts")).toContain(
    "max-lines-per-function",
  );

  const longFileLines: string[] = [];
  for (let idx = 0; idx < 305; idx += 1) {
    longFileLines.push(`export const c${String(idx)} = ${String(idx)};`);
  }
  expect(
    await lintSnippet(eslint, `${longFileLines.join("\n")}\n`, "packages/contract/src/index.ts"),
  ).toContain("max-lines");
});

it("看板 React 规则：在 apps/board/ 下启用 @eslint-react 与 react-hooks，拦下越界写法", async () => {
  const eslint = createRepoEslint();
  const badBoardCode = [
    "declare function useState<T>(init: T): [T, (v: T) => void];",
    "declare function useEffect(fn: () => void, deps: readonly unknown[]): void;",
    "export function usePlain(x: number): number { return x + 1; }",
    "export function Panel(props: { readonly ready: boolean; readonly count: number }): number {",
    "  if (props.ready) {",
    "    const [v] = useState(0);",
    "    return v;",
    "  }",
    "  useEffect(() => {",
    "    void props.count;",
    "  }, []);",
    "  return props.count;",
    "}",
    "",
  ].join("\n");

  const rules = await lintSnippet(eslint, badBoardCode, "apps/board/src/index.ts");
  expect(rules).toContain("react-hooks/rules-of-hooks");
  expect(rules).toContain("react-hooks/exhaustive-deps");
  expect(rules).toContain("@eslint-react/no-unnecessary-use-prefix");

  const goodBoardCode = [
    "declare function useState<T>(init: T): [T, (v: T) => void];",
    "export function useCounter(): number {",
    "  const [value] = useState(0);",
    "  return value;",
    "}",
    "",
  ].join("\n");
  expect(await lintSnippet(eslint, goodBoardCode, "apps/board/src/index.ts")).toEqual([]);
});
