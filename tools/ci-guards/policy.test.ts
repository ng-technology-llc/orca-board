import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import {
  BUG_LABEL,
  CHECK_ADJUSTMENT_LABEL,
  checkPackageJsonScriptsChange,
  classifyProtectedPath,
  evaluatePrPolicy,
  extractClosingIssueNumbers,
  type ChangedFileEntry,
  type LinkedIssueRecord,
  type PackageJsonDiffInput,
} from "./policy.ts";

const REPO = { owner: "ng-technology-llc", repo: "orca-board" } as const;
const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

const NORMAL_OPEN: LinkedIssueRecord = {
  kind: "issue",
  number: 55,
  state: "open",
  title: "后台服务",
  labels: ["ready-for-agent"],
};

const BUG_OPEN: LinkedIssueRecord = {
  kind: "issue",
  number: 70,
  state: "open",
  title: "修复状态上报丢失",
  labels: [BUG_LABEL],
};

const ADJUST_OPEN: LinkedIssueRecord = {
  kind: "issue",
  number: 48,
  state: "open",
  title: "按 ADR 0012 改 CI",
  labels: [CHECK_ADJUSTMENT_LABEL],
};

const SERVER_NORMAL_CHANGES: readonly ChangedFileEntry[] = [
  { path: "apps/server/src/index.ts", status: "modified" },
  { path: "apps/server/package.json", status: "modified" },
  { path: "pnpm-lock.yaml", status: "modified" },
];

const SERVER_DEPS_ONLY_DIFFS: ReadonlyMap<string, PackageJsonDiffInput> = new Map([
  [
    "apps/server/package.json",
    {
      path: "apps/server/package.json",
      baseContent: '{"name":"@orca-board/server"}',
      headContent: '{"name":"@orca-board/server","dependencies":{"zod":"catalog:"}}',
    },
  ],
]);

it("classifyProtectedPath 精确覆盖 ADR 0012 受保护文件，且不误拦 apps/、packages/ 源码与 lockfile", () => {
  const fullProtected = [
    "package.json",
    "eslint.config.ts",
    "apps/board/eslint.config.mjs",
    ".eslintrc.json",
    "tsconfig.json",
    "tsconfig.base.json",
    "apps/board/tsconfig.json",
    "vitest.config.ts",
    ".npmrc",
    ".dependency-cruiser.mjs",
    ".github/workflows/ci.yml",
    ".github/workflows/pr-policy-guard.yml",
    ".githooks/pre-commit",
    ".gitleaks.toml",
    "apps/server/.gitleaksignore",
    "tools/check-layout.ts",
    "apps/server/src/status.acceptance.test.ts",
    "apps/server/acceptance/segment1.test.ts",
  ];
  for (const path of fullProtected) {
    expect(classifyProtectedPath(path).kind, path).toBe("full");
  }
  expect(classifyProtectedPath("pnpm-workspace.yaml").kind).toBe("pnpm-workspace");
  expect(classifyProtectedPath("apps/server/package.json").kind).toBe("package-json-scripts");
  expect(classifyProtectedPath("packages/contract/package.json").kind).toBe("package-json-scripts");

  const unprotected = [
    "apps/server/src/index.ts",
    "apps/server/src/service/status.test.ts",
    "apps/cli/src/main.ts",
    "apps/board/src/App.tsx",
    "packages/contract/src/index.ts",
    "packages/i18n/zh-CN/common.ts",
    "pnpm-lock.yaml",
    "docs/adr/0015-example.md",
  ];
  for (const path of unprotected) {
    expect(classifyProtectedPath(path).kind, path).toBe("none");
  }
});

it("checkPackageJsonScriptsChange 放行改子包与根 package.json 依赖，拦下改动 scripts 或坏 JSON", () => {
  const baseServer = '{"name":"@orca-board/server","private":true}';
  const headDepsOnly =
    '{"name":"@orca-board/server","private":true,"dependencies":{"@orca-board/contract":"workspace:*","hono":"catalog:"}}';
  expect(
    checkPackageJsonScriptsChange({
      path: "apps/server/package.json",
      baseContent: baseServer,
      headContent: headDepsOnly,
    }),
  ).toBeNull();

  const scriptAdded = checkPackageJsonScriptsChange({
    path: "apps/server/package.json",
    baseContent: baseServer,
    headContent: '{"name":"@orca-board/server","scripts":{"preinstall":"echo x"}}',
  });
  expect(scriptAdded?.message).toContain("preinstall");
  expect(scriptAdded?.message).toContain(CHECK_ADJUSTMENT_LABEL);

  const baseRoot = '{"name":"orca-board","scripts":{"lint":"eslint .","test":"vitest run"}}';
  expect(
    checkPackageJsonScriptsChange({
      path: "apps/cli/package.json",
      baseContent: baseRoot,
      headContent: '{"name":"orca-board","scripts":{"test":"vitest run","lint":"eslint ."},"dependencies":{"zod":"catalog:"}}',
    }),
  ).toBeNull();

  const weakened = checkPackageJsonScriptsChange({
    path: "apps/cli/package.json",
    baseContent: baseRoot,
    headContent: '{"name":"orca-board","scripts":{"lint":"true","test":"vitest run"}}',
  });
  expect(weakened?.message).toContain("lint");

  const pnpmFieldAdded = checkPackageJsonScriptsChange({
    path: "apps/server/package.json",
    baseContent: baseServer,
    headContent: '{"name":"@orca-board/server","pnpm":{"overrides":{"eslint":"1.0.0"}}}',
  });
  expect(pnpmFieldAdded?.message).toContain("pnpm");

  const broken = checkPackageJsonScriptsChange({
    path: "apps/cli/package.json",
    baseContent: baseServer,
    headContent: "{ bad-json",
  });
  expect(broken?.message).toContain("解析失败");

  const fileDep = checkPackageJsonScriptsChange({
    path: "apps/server/package.json",
    baseContent: baseServer,
    headContent: '{"name":"@orca-board/server","dependencies":{"evil":"file:../fake-eslint"}}',
  });
  expect(fileDep?.message).toContain("file:");

  const linkDep = checkPackageJsonScriptsChange({
    path: "apps/cli/package.json",
    baseContent: baseServer,
    headContent: '{"name":"@orca-board/cli","devDependencies":{"evil":"link:./local-pkg"}}',
  });
  expect(linkDep?.message).toContain("link:");
});

it("extractClosingIssueNumbers 识别全部官方关闭关键词，忽略代码块、行内代码、注释与跨仓引用", () => {
  const body = [
    "完成本单开发。",
    "Closes #55",
    "fixes: ng-technology-llc/orca-board#48",
    "Resolved https://github.com/ng-technology-llc/orca-board/issues/60",
    "重复一次 closes #55",
    "文档里举例：`Closes #999` 不应被误认",
    "<!-- Fixes #888 -->",
    "```markdown",
    "Closes #777",
    "```",
    "~~~text",
    "Resolves #666",
    "~~~",
    "跨仓引用不应算本仓：Closes other-org/other-repo#123",
  ].join("\n");

  expect(extractClosingIssueNumbers(body, REPO)).toEqual([48, 55, 60]);
});

it("evaluatePrPolicy 放行正常功能 PR 与单张 check-adjustment PR，拦下无 Closes、已关闭单与混搭单", () => {
  const normalOk = evaluatePrPolicy({
    linkedIssues: [NORMAL_OPEN],
    changedFiles: SERVER_NORMAL_CHANGES,
    packageJsonDiffs: SERVER_DEPS_ONLY_DIFFS,
    prMerged: false,
  });
  expect(normalOk.ok).toBe(true);
  expect(normalOk.mode).toBe("normal");
  expect(normalOk.isBug).toBe(false);

  const missingCloses = evaluatePrPolicy({
    linkedIssues: [],
    changedFiles: SERVER_NORMAL_CHANGES,
    packageJsonDiffs: SERVER_DEPS_ONLY_DIFFS,
    prMerged: false,
  });
  expect(missingCloses.ok).toBe(false);
  expect(missingCloses.violations.some((v) => v.code === "missing_closing_issue")).toBe(true);

  const closedReuse = evaluatePrPolicy({
    linkedIssues: [{ kind: "issue", number: 12, state: "closed", title: "旧单", labels: [CHECK_ADJUSTMENT_LABEL] }],
    changedFiles: [{ path: "eslint.config.ts", status: "modified" }],
    packageJsonDiffs: new Map(),
    prMerged: false,
  });
  expect(closedReuse.ok).toBe(false);
  expect(closedReuse.mode).toBe("normal");

  const mixedAdjustment = evaluatePrPolicy({
    linkedIssues: [ADJUST_OPEN, NORMAL_OPEN],
    changedFiles: [{ path: "tools/check-layout.ts", status: "modified" }],
    packageJsonDiffs: new Map(),
    prMerged: false,
  });
  expect(mixedAdjustment.ok).toBe(false);
  expect(mixedAdjustment.violations.some((v) => v.code === "mixed_check_adjustment")).toBe(true);
});

it("evaluatePrPolicy 处理普通 PR 碰受保护文件、单张 check-adjustment 与多单含 bug 的并集", () => {
  const normalTouchesEslint = evaluatePrPolicy({
    linkedIssues: [NORMAL_OPEN],
    changedFiles: [{ path: "eslint.config.ts", status: "modified" }],
    packageJsonDiffs: new Map(),
    prMerged: false,
  });
  expect(normalTouchesEslint.ok).toBe(false);
  expect(normalTouchesEslint.violations.some((v) => v.code === "protected_file_modified")).toBe(true);

  const cleanAdjustment = evaluatePrPolicy({
    linkedIssues: [ADJUST_OPEN],
    changedFiles: [
      { path: ".github/workflows/ci.yml", status: "modified" },
      { path: "tools/check-pr-guard.ts", status: "added" },
    ],
    packageJsonDiffs: new Map(),
    prMerged: false,
  });
  expect(cleanAdjustment.ok).toBe(true);
  expect(cleanAdjustment.mode).toBe("check-adjustment");

  const multiWithBug = evaluatePrPolicy({
    linkedIssues: [NORMAL_OPEN, BUG_OPEN],
    changedFiles: SERVER_NORMAL_CHANGES,
    packageJsonDiffs: SERVER_DEPS_ONLY_DIFFS,
    prMerged: false,
  });
  expect(multiWithBug.ok).toBe(true);
  expect(multiWithBug.mode).toBe("normal");
  expect(multiWithBug.isBug).toBe(true);

  const rootPkgTampered = evaluatePrPolicy({
    linkedIssues: [NORMAL_OPEN],
    changedFiles: [{ path: "package.json", status: "modified" }],
    packageJsonDiffs: new Map(),
    prMerged: false,
  });
  expect(rootPkgTampered.ok).toBe(false);
  expect(
    rootPkgTampered.violations.some((v) => v.code === "protected_file_modified"),
  ).toBe(true);
});

it("真实仓库工作流满足安全隔离与触发要求（pr-policy-guard 零 PR 代码检出、ci 监听 edited）", async () => {
  const [ciYml, guardYml, syncYml] = await Promise.all([
    readFile(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8"),
    readFile(join(REPO_ROOT, ".github/workflows/pr-policy-guard.yml"), "utf8"),
    readFile(join(REPO_ROOT, ".github/workflows/sync-issue-label-ci.yml"), "utf8"),
  ]);

  expect(ciYml).toContain("types: [opened, synchronize, reopened, edited]");
  expect(ciYml).toContain("evaluate-local");
  expect(ciYml).toContain("sync-base-config");
  expect(ciYml).toContain("check-bug-regression.ts");
  expect(ciYml).toContain("pnpm install --frozen-lockfile --force");
  expect(ciYml).toContain("steps.pr_guard.outputs.base_sha");
  expect(ciYml).not.toContain("github.event.pull_request.base.sha");

  expect(guardYml).toContain("pull_request_target:");
  expect(guardYml).toContain("evaluate-api");
  expect(guardYml).not.toContain("head.sha");
  expect(guardYml).not.toContain("head_ref");
  expect(guardYml).not.toContain("write");

  expect(syncYml).toContain("types: [labeled, unlabeled]");
  expect(syncYml).toContain("check-adjustment");
  expect(syncYml).toContain("check-issue-label-sync.ts");
});
