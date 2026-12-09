// #194 验收预写：第 1、2 条「约定只在一处定」检查。
// 不绑规则名：同一路径下「违规写法」比「对照写法」多报出来的规则，就当作这条检查；
// 照仓库现有 lint 规则测试的做法，用仓库真实的 eslint.config.ts、不带类型信息跑。
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import eslintReact from "@eslint-react/eslint-plugin";
import * as contractExports from "@orca-board/contract";
import { parseJson } from "@orca-board/contract";
import * as hostRuntimeExports from "@orca-board/host-runtime";
import * as leakScanExports from "@orca-board/leak-scan";
import { ESLint, type Linter } from "eslint";
import tseslint from "typescript-eslint";
import { beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { REPO_ROOT, createSyntaxOnlyRepoEslint } from "../eslint-test-helpers.ts";

type OwnerPackage = "host-runtime" | "contract" | "leak-scan";

interface ViolationCase {
  readonly name: string;
  readonly path: string;
  readonly violation: string;
  readonly control: string;
  readonly owner: OwnerPackage;
}

const PRELUDE = [
  "declare const env: Readonly<Record<string, string | undefined>>;",
  "declare const home: string;",
  "declare function join(...parts: readonly string[]): string;",
  "declare function readNonEmptyEnv(source: Readonly<Record<string, string | undefined>>, key: string): string | undefined;",
].join("\n");

function sample(expr: string): string {
  return `${PRELUDE}\nexport const value = ${expr};\n`;
}

function c(name: string, path: string, owner: OwnerPackage, violation: string, control: string): ViolationCase {
  return { name, path, owner, violation: sample(violation), control: sample(control) };
}

const CASES: readonly ViolationCase[] = [
  c("第 1 条：命令工具里读 ORCA_HOME（process.env.ORCA_HOME）", "apps/cli/src/conventions-sample.ts", "host-runtime", "process.env.ORCA_HOME", "process.env.ORCA_OTHER_VALUE"),
  c('第 1 条：命令工具里读 ORCA_HOME（process.env["ORCA_HOME"]）', "apps/cli/src/conventions-sample.ts", "host-runtime", 'process.env["ORCA_HOME"]', 'process.env["ORCA_OTHER_VALUE"]'),
  c('第 1 条：命令工具里读 ORCA_HOME（readNonEmptyEnv(env, "ORCA_HOME")，同 service-command.ts 现有写法）', "apps/cli/src/conventions-sample.ts", "host-runtime", 'readNonEmptyEnv(env, "ORCA_HOME")', 'readNonEmptyEnv(env, "ORCA_OTHER_VALUE")'),
  c('第 1 条：后台里写 "config.toml"', "apps/server/src/conventions-sample.ts", "host-runtime", '"config.toml"', '"settings.toml"'),
  c("第 1 条：tools 里写 47821", "tools/conventions-sample.ts", "host-runtime", "47821", "47822"),
  c('第 1 条：看板里写 "/api"', "apps/board/src/conventions-sample.ts", "contract", '"/api"', '"/apx"'),
  c("第 1 条：字符串里写 $HOME/.config/orca-board", "apps/cli/src/conventions-sample.ts", "host-runtime", `'mkdir -p "$HOME/.config/orca-board"'`, `'mkdir -p "$HOME/.config/other-app"'`),
  c('第 1 条：leak-scan 里读 XDG_STATE_HOME（process.env["XDG_STATE_HOME"]）', "packages/leak-scan/src/conventions-sample.ts", "host-runtime", 'process.env["XDG_STATE_HOME"]', 'process.env["XDG_OTHER_HOME"]'),
  c("第 1 条：leak-scan 里读 XDG_STATE_HOME（process.env.XDG_STATE_HOME）", "packages/leak-scan/src/conventions-sample.ts", "host-runtime", "process.env.XDG_STATE_HOME", "process.env.XDG_OTHER_HOME"),
  c('第 1 条：后台里写 "owner-credential.json"', "apps/server/src/conventions-sample.ts", "host-runtime", '"owner-credential.json"', '"owner-settings.json"'),
  c('第 1 条：后台里写 "check-adjustment"', "apps/server/src/conventions-sample.ts", "leak-scan", '"check-adjustment"', '"check-unrelated"'),
  c("第 1 条（环境变量类）：后台里读 ORCA_DATA_DIR", "apps/server/src/conventions-sample.ts", "host-runtime", 'process.env["ORCA_DATA_DIR"]', 'process.env["ORCA_OTHER_DIR"]'),
  c("第 1 条（环境变量类）：tools 里读 ORCA_STATE_DIR", "tools/conventions-sample.ts", "host-runtime", 'process.env["ORCA_STATE_DIR"]', 'process.env["ORCA_OTHER_DIR"]'),
  c("第 1 条（环境变量类）：命令工具里读 ORCA_LOG_DIR", "apps/cli/src/conventions-sample.ts", "host-runtime", 'process.env["ORCA_LOG_DIR"]', 'process.env["ORCA_OTHER_DIR"]'),
  c("第 1 条（环境变量类）：后台里读 ORCA_PORT", "apps/server/src/conventions-sample.ts", "host-runtime", 'process.env["ORCA_PORT"]', 'process.env["ORCA_OTHER_PORT"]'),
  c('第 1 条（环境变量类）：tools 里读 XDG_CONFIG_HOME（env["XDG_CONFIG_HOME"]，同 sign-ops.ts 现有写法）', "tools/release/conventions-sample.ts", "host-runtime", 'env["XDG_CONFIG_HOME"]', 'env["XDG_OTHER_HOME"]'),
  c('第 1 条（环境变量类）：命令工具里读 XDG_DATA_HOME（readNonEmptyEnv，同 practice/paths.ts 现有写法）', "apps/cli/src/practice/conventions-sample.ts", "host-runtime", 'readNonEmptyEnv(env, "XDG_DATA_HOME")', 'readNonEmptyEnv(env, "XDG_OTHER_HOME")'),
  c('第 1 条（文件名类）：后台里写 "gitleaks-private.toml"', "apps/server/src/conventions-sample.ts", "host-runtime", '"gitleaks-private.toml"', '"gitleaks-public.toml"'),
  c("第 1 条（目录类）：后台字符串里写 $HOME/.local/state/orca-board", "apps/server/src/conventions-sample.ts", "host-runtime", `'mkdir -p "$HOME/.local/state/orca-board"'`, `'mkdir -p "$HOME/.local/state/other-app"'`),
  c("第 1 条（目录类）：命令工具模板字符串拼 .local/share/orca-board", "apps/cli/src/conventions-sample.ts", "host-runtime", "`${home}/.local/share/orca-board`", "`${home}/.local/share/other-app`"),
  c('第 1 条（目录类）：leak-scan 里 join(home, ".config", "orca-board")', "packages/leak-scan/src/conventions-sample.ts", "host-runtime", 'join(home, ".config", "orca-board")', 'join(home, ".config", "other-app")'),
  c('第 1 条（目录类）：tools 里 join(home, ".local", "state", "orca-board")', "tools/conventions-sample.ts", "host-runtime", 'join(home, ".local", "state", "orca-board")', 'join(home, ".local", "state", "other-app")'),
  c("第 1 条（端口类）：词典里示例地址写死 127.0.0.1:47821", "packages/i18n/en/conventions-sample.ts", "host-runtime", '"Set ORCA_URL to an address such as http://127.0.0.1:47821."', '"Set ORCA_URL to an address such as http://127.0.0.1:47822."'),
  c('第 1 条（接口前缀类）：后台里写 "/api/events"', "apps/server/src/conventions-sample.ts", "contract", '"/api/events"', '"/apx/events"'),
];

interface CaseOutcome {
  readonly checkMessages: readonly Linter.LintMessage[];
}

const PROBES: Readonly<Record<OwnerPackage, string>> = {
  "host-runtime": sample('process.env["ORCA_HOME"]'),
  contract: sample('"/api"'),
  "leak-scan": sample('"check-adjustment"'),
};

const OWNER_DIRS: Readonly<Record<OwnerPackage, string>> = {
  "host-runtime": "packages/host-runtime/",
  contract: "packages/contract/",
  "leak-scan": "packages/leak-scan/",
};

const outcomes = new Map<string, CaseOutcome>();
const checkRuleIds = new Set<string>();
let repoMessages: readonly string[] = [];

async function lintAt(eslint: ESLint, code: string, path: string): Promise<readonly Linter.LintMessage[]> {
  const results = await eslint.lintText(code, { filePath: join(REPO_ROOT, path) });
  return results.flatMap((r) => r.messages);
}

function createCheckOnlyEslint(ruleIds: ReadonlySet<string>): ESLint {
  return new ESLint({
    cwd: REPO_ROOT,
    ruleFilter: ({ ruleId }) => ruleIds.has(ruleId),
    overrideConfig: [
      tseslint.configs.disableTypeChecked,
      { files: ["apps/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}"], rules: { "orca/no-hardcoded-jsx-text": "off" } },
      { files: ["apps/board/**/*.{ts,tsx}"], ...eslintReact.configs["disable-type-checked"] },
    ],
  });
}

const OWNER_MODULES: Readonly<Record<OwnerPackage, object>> = {
  "host-runtime": hostRuntimeExports,
  contract: contractExports,
  "leak-scan": leakScanExports,
};

function exportedValueNames(owner: OwnerPackage): readonly string[] {
  return Object.keys(OWNER_MODULES[owner]).filter((name) => name.length >= 4 && !owner.includes(name.toLowerCase()));
}

beforeAll(async () => {
  const eslint = createSyntaxOnlyRepoEslint();
  for (const item of CASES) {
    const bad = await lintAt(eslint, item.violation, item.path);
    const controlRules = new Set((await lintAt(eslint, item.control, item.path)).map((m) => m.ruleId ?? "fatal"));
    const checkMessages = bad.filter((m) => !controlRules.has(m.ruleId ?? "fatal"));
    checkMessages.forEach((m) => checkRuleIds.add(m.ruleId ?? "fatal"));
    outcomes.set(item.name, { checkMessages });
  }
  if (checkRuleIds.size > 0) {
    const results = await createCheckOnlyEslint(checkRuleIds).lintFiles(["apps", "packages", "tools"]);
    repoMessages = results.flatMap((r) =>
      r.messages.map((m) => `${relative(REPO_ROOT, r.filePath)}:${String(m.line)} ${m.ruleId ?? "fatal"} ${m.message}`),
    );
  }
});

function mentionsExport(message: string, names: readonly string[]): boolean {
  return names.some((name) => new RegExp(`(?:^|[^A-Za-z0-9_$])${name}(?:[^A-Za-z0-9_$]|$)`, "u").test(message));
}

for (const item of CASES) {
  it(`${item.name}：变红，报错写明该引 ${item.owner} 的哪个导出`, () => {
    const messages = (outcomes.get(item.name)?.checkMessages ?? []).map((m) => m.message);
    expect(messages, "这一处违规没有被任何检查拦下").not.toEqual([]);
    const names = exportedValueNames(item.owner);
    const pointing = messages.filter((m) => m.includes(item.owner) && mentionsExport(m, names));
    expect(pointing, `报错里没写明 @orca-board/${item.owner} 的导出：${messages.join(" | ")}`).not.toEqual([]);
  });
}

it("第 1 条：检查跑在 pnpm run check 里（check 跑 lint，lint 用仓库 eslint.config.ts 查全仓）", () => {
  const pkg = parseJson(
    readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
    z.object({ scripts: z.record(z.string(), z.string()) }),
  );
  expect(pkg.scripts["check"]?.split("&&").map((s) => s.trim())).toContain("pnpm run lint");
  expect(pkg.scripts["lint"]).toMatch(/\beslint\b.*\s\.$/u);
  expect([...checkRuleIds], "仓库 eslint 配置里找不到这条检查").not.toEqual([]);
});

it("第 2 条：在本仓库上跑这条检查零报错", () => {
  expect([...checkRuleIds], "仓库 eslint 配置里找不到这条检查").not.toEqual([]);
  expect(repoMessages, `仍有这些地方被拦：\n${repoMessages.join("\n")}`).toEqual([]);
});

function listSourceFiles(dir: string): string[] {
  return readdirSync(join(REPO_ROOT, dir), { recursive: true, encoding: "utf8" })
    .map((rel) => `${dir}/${rel}`)
    .filter((rel) => /\.tsx?$/u.test(rel) && !/(?:^|\/)(?:node_modules|dist|coverage)\//u.test(rel));
}

function isTestOrFixture(rel: string): boolean {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  return (
    /\.test\.tsx?$/u.test(base) ||
    /(?:^|[-.])(?:test-fixture|fixture|test-helpers?|test-utils|integration-helper|e2e-helper)\.tsx?$/u.test(base) ||
    rel === "tools/eslint-rules/rule-tester.ts" ||
    /(?:^|\/)(?:testing|acceptance)\//u.test(rel) ||
    /\/hub\/sim\//u.test(rel)
  );
}

it("第 2 条：除了定它的那一处、tools/guard 登记、测试和夹具，仓库里每个源码文件都受这条检查管", async () => {
  expect([...checkRuleIds], "仓库 eslint 配置里找不到这条检查").not.toEqual([]);
  const eslint = createCheckOnlyEslint(checkRuleIds);
  const files = ["apps", "packages", "tools"]
    .flatMap(listSourceFiles)
    .filter((rel) => !rel.startsWith("tools/guard/") && !isTestOrFixture(rel));
  const unchecked: string[] = [];
  for (const rel of files) {
    for (const owner of ["host-runtime", "contract", "leak-scan"] as const) {
      if (rel.startsWith(OWNER_DIRS[owner])) continue;
      const messages = await lintAt(eslint, PROBES[owner], rel);
      if (messages.length === 0) unchecked.push(`${rel}（${owner} 的约定）`);
    }
  }
  expect(files.length).toBeGreaterThan(100);
  expect(unchecked, `这些文件不受这条检查管：\n${unchecked.join("\n")}`).toEqual([]);
});
