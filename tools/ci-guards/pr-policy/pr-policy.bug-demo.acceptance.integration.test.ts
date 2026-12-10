// #315（239-4）验收预写：第 2 条（integration 项目：用 typescript 解析源码，不起子进程）。主干上就该过，守的是提速改了以后不退。
// 「端到端演示：修 bug 的测试缺测试或在旧代码上没失败时被拦，旧代码上真实失败时通过并输出验收明细」：
// - 测试名不变，仍是 tools 下某个 *.e2e.test.ts 里的一条普通 it/test：没改成跳过、待写、only、concurrent、fails，
//   没加第三个参数（单条时限）或 options，外层 describe 也一样；
// - 各场景的断言跟改前（主干 c7deb65）逐条对得上：按「哪条演示分支跑出的结果、哪个字段、哪个 matcher、期望什么值」比，
//   不按变量名和排版比（改成 Promise.all 解构并行跑也认）。改前是：
//     缺测试（fix/no-test）：退出码 1，stderr 含「未新增或修改任何测试文件」；
//     旧代码上没失败（fix/weak-test）：退出码 1，stderr 含「在合并基准的旧代码上全部通过，未能复现 bug」；
//     旧代码上真实失败（fix/real-test）：退出码 0，stdout（验收明细）含那条测试名和 AssertionError；
//     新建辅助模块配恒过断言（fix/helper-bypass）：退出码 1，stderr 同 fix/weak-test。
// - 场景本身没换：演示分支上写进去的文件内容（有 bug / 修好的 clampPort、只测正常端口的弱测试、钳位到 1 的真测试、
//   恒过断言配辅助模块）一字不差地还在这条测试所在文件或它直接引的本地模块里。
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const TEST_NAME = "端到端演示：修 bug 的测试缺测试或在旧代码上没失败时被拦，旧代码上真实失败时通过并输出验收明细";
const NOT_REPRODUCED = "在合并基准的旧代码上全部通过，未能复现 bug";

/** 改前的断言：演示分支 结果字段 matcher(期望值)。expect 的第二个参数（失败时的提示）不比。 */
const BEFORE_ASSERTIONS: readonly string[] = [
  "fix/no-test code toBe(1)",
  `fix/no-test stderr toContain(${JSON.stringify("未新增或修改任何测试文件")})`,
  "fix/weak-test code toBe(1)",
  `fix/weak-test stderr toContain(${JSON.stringify(NOT_REPRODUCED)})`,
  "fix/real-test code toBe(0)",
  `fix/real-test stdout toContain(${JSON.stringify("复现 #999：非正端口必须钳位到 1")})`,
  `fix/real-test stdout toContain(${JSON.stringify("AssertionError")})`,
  "fix/helper-bypass code toBe(1)",
  `fix/helper-bypass stderr toContain(${JSON.stringify(NOT_REPRODUCED)})`,
];

/** 演示分支上写进去的文件内容（场景本身）。 */
const SCENARIO_FILE_CONTENTS: readonly string[] = [
  "export function clampPort(port: number): number {\n  return port;\n}\n",
  "export function clampPort(port: number): number {\n  return port <= 0 ? 1 : port;\n}\n",
  'import { expect, it } from "vitest";\nimport { clampPort } from "./demo-bug-repro.ts";\nit("只测正常端口", () => {\n  expect(clampPort(8080)).toBe(8080);\n});\n',
  'import { expect, it } from "vitest";\nimport { clampPort } from "./demo-bug-repro.ts";\nit("复现 #999：非正端口必须钳位到 1", () => {\n  expect(clampPort(0)).toBe(1);\n});\n',
  "export const HELPER_VAL = 2;\n",
  'import { expect, it } from "vitest";\nimport { HELPER_VAL } from "./trivial.integration-helper.ts";\nit("恒过断言配新建辅助模块", () => {\n  expect(1 + 1).toBe(HELPER_VAL);\n});\n',
];

interface FoundTest {
  readonly file: string;
  readonly source: ts.SourceFile;
  readonly call: ts.CallExpression;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => {
    walk(child, visit);
  });
}

function parse(relPath: string): ts.SourceFile {
  return ts.createSourceFile(relPath, readFileSync(join(REPO_ROOT, relPath), "utf8"), ts.ScriptTarget.Latest, true);
}

function findTestCalls(): FoundTest[] {
  const found: FoundTest[] = [];
  const files = readdirSync(join(REPO_ROOT, "tools"), { recursive: true, encoding: "utf8" })
    .filter((rel) => rel.endsWith(".test.ts"))
    .map((rel) => join("tools", rel));
  for (const file of files) {
    if (!readFileSync(join(REPO_ROOT, file), "utf8").includes(TEST_NAME)) continue;
    const source = parse(file);
    walk(source, (node) => {
      const first = ts.isCallExpression(node) ? node.arguments[0] : undefined;
      if (ts.isCallExpression(node) && first !== undefined && ts.isStringLiteralLike(first) && first.text === TEST_NAME) {
        found.push({ file, source, call: node });
      }
    });
  }
  return found;
}

function theTest(): FoundTest {
  const found = findTestCalls();
  expect(found.map((hit) => hit.file), `「${TEST_NAME}」应在 tools 下恰好出现一次`).toHaveLength(1);
  const [hit] = found;
  if (hit === undefined) throw new Error("unreachable");
  return hit;
}

function testBody(hit: FoundTest): ts.Node {
  const fn = hit.call.arguments[1];
  if (fn === undefined || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
    throw new Error(`「${TEST_NAME}」的第二个参数不是函数：${fn?.getText(hit.source) ?? "（没有）"}`);
  }
  return fn.body;
}

/** 字面量取值；引用同文件里的字符串常量也认。 */
function valueText(node: ts.Expression, source: ts.SourceFile): string {
  if (ts.isStringLiteralLike(node)) return JSON.stringify(node.text);
  if (ts.isNumericLiteral(node)) return node.text;
  if (ts.isIdentifier(node)) {
    let constant: string | undefined;
    walk(source, (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === node.text) {
        const init = n.initializer;
        if (init !== undefined && ts.isStringLiteralLike(init)) constant = JSON.stringify(init.text);
      }
    });
    if (constant !== undefined) return constant;
  }
  return node.getText(source).replace(/\s+/gu, "");
}

/** 表达式里出现的唯一一个演示分支名（fix/…）。 */
function branchIn(node: ts.Node): string | undefined {
  const names = new Set<string>();
  walk(node, (n) => {
    if (ts.isStringLiteralLike(n) && n.text.startsWith("fix/")) names.add(n.text);
  });
  return names.size === 1 ? [...names][0] : undefined;
}

function unwrapAwait(node: ts.Expression): ts.Expression {
  return ts.isAwaitExpression(node) ? node.expression : node;
}

/** 变量名 → 它装的是哪条演示分支的结果：`const x = …"fix/…"…`，或 `const [a, b] = await Promise.all([…, …])` 按位置。 */
function resultBindings(body: ts.Node): Map<string, string> {
  const bindings = new Map<string, string>();
  walk(body, (node) => {
    if (!ts.isVariableDeclaration(node) || node.initializer === undefined) return;
    if (ts.isIdentifier(node.name)) {
      const branch = branchIn(node.initializer);
      if (branch !== undefined) bindings.set(node.name.text, branch);
      return;
    }
    const init = unwrapAwait(node.initializer);
    const list = ts.isCallExpression(init) ? init.arguments[0] : undefined;
    if (!ts.isArrayBindingPattern(node.name) || list === undefined || !ts.isArrayLiteralExpression(list)) return;
    node.name.elements.forEach((element, index) => {
      const item = list.elements[index];
      const branch = item === undefined ? undefined : branchIn(item);
      if (ts.isBindingElement(element) && ts.isIdentifier(element.name) && branch !== undefined) {
        bindings.set(element.name.text, branch);
      }
    });
  });
  return bindings;
}

/** 测试体里每条 expect(结果.字段).matcher(值)，写成「演示分支 字段 matcher(值)」。 */
function assertionsIn(hit: FoundTest): string[] {
  const body = testBody(hit);
  const bindings = resultBindings(body);
  const out: string[] = [];
  walk(body, (node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const matcher: string[] = [];
    let target: ts.Expression = node.expression;
    while (ts.isPropertyAccessExpression(target)) {
      matcher.unshift(target.name.text);
      target = target.expression;
    }
    if (!ts.isCallExpression(target) || !ts.isIdentifier(target.expression) || target.expression.text !== "expect") return;
    const subject = target.arguments[0];
    const args = node.arguments.map((arg) => valueText(arg, hit.source)).join(", ");
    if (subject !== undefined && ts.isPropertyAccessExpression(subject) && ts.isIdentifier(subject.expression)) {
      const owner = bindings.get(subject.expression.text) ?? `（${subject.expression.text}：看不出是哪条演示分支）`;
      out.push(`${owner} ${subject.name.text} ${matcher.join(".")}(${args})`);
    } else {
      out.push(`（${subject?.getText(hit.source) ?? ""}） ${matcher.join(".")}(${args})`);
    }
  });
  return out;
}

/** 本文件和它直接引的本地模块里的全部字符串字面量。 */
function stringLiteralsNear(hit: FoundTest): Set<string> {
  const sources = [hit.source];
  for (const statement of hit.source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const spec = statement.moduleSpecifier.text;
    if (spec.startsWith(".")) sources.push(parse(relative(REPO_ROOT, resolve(REPO_ROOT, dirname(hit.file), spec))));
  }
  const literals = new Set<string>();
  for (const source of sources) {
    walk(source, (node) => {
      if (ts.isStringLiteralLike(node)) literals.add(node.text);
    });
  }
  return literals;
}

it("#315 标准 2/3：bug 回归演示那条 e2e 测试名不变、仍在 *.e2e.test.ts、是普通 it/test，没加单条时限、options、skip/todo/only", () => {
  const hit = theTest();
  expect(hit.file).toMatch(/\.e2e\.test\.ts$/u);
  expect(hit.call.expression.getText(hit.source)).toMatch(/^(?:it|test)$/u);
  expect(hit.call.arguments.map((arg) => ts.SyntaxKind[arg.kind])).toEqual([
    "StringLiteral",
    expect.stringMatching(/^(?:ArrowFunction|FunctionExpression)$/u),
  ]);
  const wrappers: string[] = [];
  for (let parent: ts.Node = hit.call.parent; !ts.isSourceFile(parent); parent = parent.parent) {
    if (ts.isCallExpression(parent)) wrappers.push(`${parent.expression.getText(hit.source)}/${String(parent.arguments.length)}`);
  }
  expect(wrappers.filter((wrapper) => wrapper !== "describe/2"), "外层只许普通的 describe(名字, 函数)").toEqual([]);
});

it("#315 标准 2：缺测试、旧代码上没失败、辅助模块恒过被拦，旧代码上真实失败通过并输出明细——断言跟改前逐条对得上", () => {
  const hit = theTest();
  const remaining = assertionsIn(hit);
  const missing: string[] = [];
  for (const wanted of BEFORE_ASSERTIONS) {
    const at = remaining.indexOf(wanted);
    if (at === -1) missing.push(wanted);
    else remaining.splice(at, 1);
  }
  expect(missing, `改后测试体里的断言：\n${assertionsIn(hit).join("\n")}`).toEqual([]);
});

it("#315 标准 2：演示分支上的几份文件内容（有 bug / 修好的 clampPort、弱测试、真测试、恒过断言配辅助模块）没换", () => {
  const literals = stringLiteralsNear(theTest());
  expect(SCENARIO_FILE_CONTENTS.filter((content) => !literals.has(content))).toEqual([]);
});
