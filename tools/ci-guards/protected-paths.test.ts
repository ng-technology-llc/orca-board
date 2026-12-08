import { expect, it } from "vitest";
import {
  CHECK_ADJUSTMENT_LABEL,
  checkPackageJsonScriptsChange,
  classifyProtectedPath,
} from "./protected-paths.ts";

it("classifyProtectedPath 精确覆盖 ADR 0012 受保护文件及 .gitignore/.gitattributes，且不误拦源码与 lockfile", () => {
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
    ".gitignore",
    "apps/server/.gitignore",
    ".gitattributes",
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

it("checkPackageJsonScriptsChange 放行子包 catalog:/workspace:* 依赖，拦下 scripts/pnpm/overrides 改动与坏 JSON", () => {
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

  const pnpmFieldAdded = checkPackageJsonScriptsChange({
    path: "apps/server/package.json",
    baseContent: baseServer,
    headContent: '{"name":"@orca-board/server","pnpm":{"overrides":{"eslint":"1.0.0"}}}',
  });
  expect(pnpmFieldAdded?.message).toContain("pnpm");

  const overridesAdded = checkPackageJsonScriptsChange({
    path: "apps/server/package.json",
    baseContent: baseServer,
    headContent: '{"name":"@orca-board/server","overrides":{"eslint":"1.0.0"}}',
  });
  expect(overridesAdded?.message).toContain("overrides");

  const broken = checkPackageJsonScriptsChange({
    path: "apps/cli/package.json",
    baseContent: baseServer,
    headContent: "{ bad-json",
  });
  expect(broken?.message).toContain("解析失败");
});

it("checkPackageJsonScriptsChange 对子包依赖采用白名单，拦下相对路径、本地协议、URL、Git、npm 别名与直接版本号", () => {
  const baseServer = '{"name":"@orca-board/server","private":true}';
  const bypassSpecs = [
    ["file:../fake-eslint", "dependencies"],
    ["link:./local-pkg", "devDependencies"],
    ["./foo.tgz", "dependencies"],
    ["../local-pkg", "dependencies"],
    ["https://example.com/pkg.tgz", "dependencies"],
    ["git+https://github.com/org/repo.git", "devDependencies"],
    ["github:org/repo", "dependencies"],
    ["npm:other@1.0.0", "dependencies"],
    ["0.0.1", "dependencies"],
    ["^4.0.0", "optionalDependencies"],
  ] as const;

  for (const [spec, section] of bypassSpecs) {
    const res = checkPackageJsonScriptsChange({
      path: "apps/server/package.json",
      baseContent: baseServer,
      headContent: JSON.stringify({ name: "@orca-board/server", [section]: { evil: spec } }),
    });
    expect(res, `${section}=${spec}`).not.toBeNull();
    expect(res?.message, `${section}=${spec}`).toContain("catalog:");
  }
});

it("发版验签公钥与防泄露扫描核心包路径属于整文件受保护路径，普通 PR 禁止改动", () => {
  expect(
    classifyProtectedPath("apps/cli/src/release/release-signing.pub.pem"),
  ).toMatchObject({ kind: "full" });
  expect(
    classifyProtectedPath("packages/leak-scan/src/index.ts"),
  ).toMatchObject({ kind: "full" });
  expect(
    classifyProtectedPath("packages/leak-scan/package.json"),
  ).toMatchObject({ kind: "full" });
  expect(
    classifyProtectedPath("packages/outbound-args/src/index.ts"),
  ).toMatchObject({ kind: "full" });
  expect(
    classifyProtectedPath("packages/outbound-args/package.json"),
  ).toMatchObject({ kind: "full" });
});
