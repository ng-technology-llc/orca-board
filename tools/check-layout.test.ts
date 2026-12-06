import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_APPS,
  ALLOWED_PACKAGES,
  ALLOWED_ROOT_DIRS,
  ALLOWED_ROOT_FILES,
  GitTrackedFilesSchema,
  checkLayout,
  createDefaultSource,
  formatViolationReport,
  type LayoutCheckSource,
} from "./check-layout.ts";

const execFileAsync = promisify(execFile);

function makeValidRepoFixture(overrides?: {
  readonly extraTrackedFiles?: readonly string[];
  readonly packageJsonOverrides?: Readonly<Record<string, string | null>>;
}): LayoutCheckSource {
  const basePackageJsons: Record<string, string> = {
    "apps/board/package.json": JSON.stringify({
      name: "@orca-board/board",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts" },
    }),
    "apps/cli/package.json": JSON.stringify({
      name: "@orca-board/cli",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts" },
    }),
    "apps/server/package.json": JSON.stringify({
      name: "@orca-board/server",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts" },
    }),
    "packages/charters/package.json": JSON.stringify({
      name: "@orca-board/charters",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts" },
    }),
    "packages/contract/package.json": JSON.stringify({
      name: "@orca-board/contract",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts" },
    }),
    "packages/i18n/package.json": JSON.stringify({
      name: "@orca-board/i18n",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts" },
    }),
  };

  const packageJsons = new Map<string, string>(
    Object.entries(basePackageJsons),
  );
  if (overrides?.packageJsonOverrides !== undefined) {
    for (const [key, value] of Object.entries(overrides.packageJsonOverrides)) {
      if (value === null) {
        packageJsons.delete(key);
      } else {
        packageJsons.set(key, value);
      }
    }
  }

  const baseFiles = [
    ".dependency-cruiser.mjs",
    ".githooks/pre-commit",
    ".github/workflows/ci.yml",
    ".gitignore",
    ".gitleaks.toml",
    ".node-version",
    "AGENTS.md",
    "CLAUDE.md",
    "GLOSSARY.md",
    "apps/board/package.json",
    "apps/board/src/index.ts",
    "apps/board/tsconfig.json",
    "apps/cli/package.json",
    "apps/cli/src/index.ts",
    "apps/server/package.json",
    "apps/server/src/index.ts",
    "docs/decisions.md",
    "eslint.config.ts",
    "package.json",
    "packages/charters/package.json",
    "packages/charters/src/index.ts",
    "packages/contract/package.json",
    "packages/contract/src/index.ts",
    "packages/i18n/package.json",
    "packages/i18n/src/index.ts",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "tools/check-layout.ts",
    "tsconfig.base.json",
    "tsconfig.json",
    "vitest.config.ts",
  ].filter((filePath) => {
    if (filePath.endsWith("/package.json")) {
      return packageJsons.has(filePath);
    }
    return true;
  });

  const allFiles = [
    ...baseFiles,
    ...(overrides?.extraTrackedFiles ?? []),
  ];

  return {
    listTrackedFiles: () => Promise.resolve(allFiles),
    readTrackedFileText: (filePath) =>
      Promise.resolve(packageJsons.get(filePath) ?? null),
  };
}

describe("check-layout", () => {
  it("白名单常量完整且无交叉冲突", () => {
    for (const dir of ALLOWED_ROOT_DIRS) {
      expect(ALLOWED_ROOT_FILES.has(dir)).toBe(false);
    }
    expect([...ALLOWED_APPS].sort()).toEqual(["board", "cli", "server"]);
    expect([...ALLOWED_PACKAGES].sort()).toEqual([
      "charters",
      "contract",
      "i18n",
    ]);
  });

  it("合规的目录骨架与 exports 配置全部放行", async () => {
    const result = await checkLayout(makeValidRepoFixture());
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.checkedFiles).toBeGreaterThan(0);
  });

  it("拦下根目录未登记的文件和目录，并写明该放哪", async () => {
    const result = await checkLayout(
      makeValidRepoFixture({
        extraTrackedFiles: [
          "stray.ts",
          "NOTES.md",
          "src/legacy.ts",
          "scripts/deploy.sh",
          "scratch/a.ts",
          "scratch/b.ts",
        ],
      }),
    );

    expect(result.ok).toBe(false);
    const report = formatViolationReport(result.violations);
    expect(report).toContain("stray.ts");
    expect(report).toContain("apps/");
    expect(report).toContain("NOTES.md");
    expect(report).toContain("docs/");
    expect(report).toContain("src/");
    expect(report).toContain("packages/");
    expect(report).toContain("scripts/");
    expect(report).toContain("tools/");
    expect(report).toContain("scratch/");
    expect(report).toContain("2 个文件");
  });

  it("拦下把已登记目录名当根目录文件，或把已登记文件名当目录", async () => {
    const result = await checkLayout(
      makeValidRepoFixture({
        extraTrackedFiles: ["apps", "README.md/nested.md"],
      }),
    );

    expect(result.ok).toBe(false);
    const report = formatViolationReport(result.violations);
    expect(report).toContain("apps");
    expect(report).toContain("README.md/");
  });

  it("拦下 apps/ 与 packages/ 下未登记的包目录或游离文件，并写明已登记清单", async () => {
    const result = await checkLayout(
      makeValidRepoFixture({
        extraTrackedFiles: [
          "apps/README.md",
          "apps/worker/src/index.ts",
          "packages/notes.md",
          "packages/utils/src/index.ts",
        ],
      }),
    );

    expect(result.ok).toBe(false);
    const report = formatViolationReport(result.violations);
    expect(report).toContain("apps/README.md");
    expect(report).toContain("apps/worker/");
    expect(report).toContain("apps/server");
    expect(report).toContain("packages/notes.md");
    expect(report).toContain("packages/utils/");
    expect(report).toContain("packages/contract");
  });

  it("拦下子包 package.json 缺少 exports、暴露多入口、使用通配符或入口文件不存在", async () => {
    const result = await checkLayout(
      makeValidRepoFixture({
        packageJsonOverrides: {
          "apps/server/package.json": JSON.stringify({
            name: "@orca-board/server",
            private: true,
            type: "module",
          }),
          "apps/cli/package.json": JSON.stringify({
            name: "@orca-board/cli",
            private: true,
            type: "module",
            exports: {
              ".": "./src/index.ts",
              "./internal": "./src/internal.ts",
            },
          }),
          "packages/contract/package.json": JSON.stringify({
            name: "@orca-board/contract",
            private: true,
            type: "module",
            exports: {
              ".": "./src/*.ts",
            },
          }),
          "packages/i18n/package.json": JSON.stringify({
            name: "@orca-board/i18n",
            private: true,
            type: "module",
            exports: {
              ".": "./src/missing.ts",
            },
          }),
        },
      }),
    );

    expect(result.ok).toBe(false);
    const report = formatViolationReport(result.violations);
    expect(report).toContain("apps/server/package.json");
    expect(report).toContain("apps/cli/package.json");
    expect(report).toContain("packages/contract/package.json");
    expect(report).toContain("packages/i18n/package.json");
    expect(report).toContain("exports");
  });

  it("GitTrackedFilesSchema 拒绝绝对路径和 .. 越界路径", () => {
    expect(() => GitTrackedFilesSchema.parse(["/etc/passwd"])).toThrow();
    expect(() => GitTrackedFilesSchema.parse(["../outside.ts"])).toThrow();
    expect(() => GitTrackedFilesSchema.parse(["apps\\server\\a.ts"])).toThrow();
  });

  it("真实临时 git 仓库端到端：越界文件被拦（先红），移回合规位置后通过", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "orca-layout-test-"));
    try {
      await execFileAsync("git", ["init", "-q"], { cwd: tempDir });
      await execFileAsync("git", ["config", "user.email", "test@example.com"], {
        cwd: tempDir,
      });
      await execFileAsync("git", ["config", "user.name", "Test"], {
        cwd: tempDir,
      });

      const packages = [
        ["apps/board", "@orca-board/board"],
        ["apps/cli", "@orca-board/cli"],
        ["apps/server", "@orca-board/server"],
        ["packages/charters", "@orca-board/charters"],
        ["packages/contract", "@orca-board/contract"],
        ["packages/i18n", "@orca-board/i18n"],
      ] as const;

      for (const [dir, pkgName] of packages) {
        await mkdir(join(tempDir, dir, "src"), { recursive: true });
        await writeFile(
          join(tempDir, dir, "package.json"),
          JSON.stringify({
            name: pkgName,
            private: true,
            type: "module",
            exports: { ".": "./src/index.ts" },
          }),
        );
        await writeFile(join(tempDir, dir, "src", "index.ts"), "export {};\n");
      }

      // 先放一个越界目录 src/orphan.ts，验证被拦（先红）
      await mkdir(join(tempDir, "src"), { recursive: true });
      await writeFile(join(tempDir, "src", "orphan.ts"), "export {};\n");
      await execFileAsync("git", ["add", "."], { cwd: tempDir });

      const redResult = await checkLayout(createDefaultSource(tempDir));
      expect(redResult.ok).toBe(false);
      expect(formatViolationReport(redResult.violations)).toContain("src/");

      // 移除越界文件后验证通过（变绿）
      await execFileAsync("git", ["rm", "-f", "-q", "src/orphan.ts"], {
        cwd: tempDir,
      });

      const greenResult = await checkLayout(createDefaultSource(tempDir));
      expect(greenResult.ok).toBe(true);
      expect(greenResult.violations).toEqual([]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
