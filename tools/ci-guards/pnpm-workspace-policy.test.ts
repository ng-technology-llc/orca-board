import { expect, it } from "vitest";
import {
  checkPnpmWorkspaceYamlChange,
  mergeBasePnpmWorkspaceWithPrCatalog,
} from "./pnpm-workspace-policy.ts";

const BASE_WORKSPACE_YAML = [
  "packages:",
  '  - "apps/*"',
  '  - "packages/*"',
  "",
  "catalog:",
  '  "@orpc/contract": "1.16.4"',
  '  "eslint": "10.15.0"',
  '  "zod": "4.6.7"',
  "",
  "engineStrict: true",
  "minimumReleaseAge: 20160",
  "saveExact: true",
  "strictPeerDependencies: true",
  "",
].join("\n");

it("checkPnpmWorkspaceYamlChange 放行 PR #74/#76 风格仅在 catalog 新增精确 SemVer 条目", () => {
  const headYaml = [
    "packages:",
    '  - "apps/*"',
    '  - "packages/*"',
    "",
    "catalog:",
    '  "@hono/node-server": "2.1.11"',
    '  "@orpc/client": "1.16.4"',
    '  "@orpc/contract": "1.16.4"',
    '  "eslint": "10.15.0"',
    '  "hono": "4.13.20"',
    '  "smol-toml": "1.9.1"',
    '  "zod": "4.6.7"',
    "",
    "engineStrict: true",
    "minimumReleaseAge: 20160",
    "saveExact: true",
    "strictPeerDependencies: true",
    "",
  ].join("\n");

  expect(
    checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: headYaml,
    }),
  ).toBeNull();
});

it("checkPnpmWorkspaceYamlChange 拦下改删已有 catalog 条目与改动非 catalog 顶层字段", () => {
  const modifiedExisting = BASE_WORKSPACE_YAML.replace(
    '"eslint": "10.15.0"',
    '"eslint": "9.0.0"',
  );
  expect(
    checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: modifiedExisting,
    })?.message,
  ).toContain("修改已有 catalog 条目");

  const deletedExisting = BASE_WORKSPACE_YAML.replace('  "eslint": "10.15.0"\n', "");
  expect(
    checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: deletedExisting,
    })?.message,
  ).toContain("删除已有 catalog 条目");

  const weakenedAge = BASE_WORKSPACE_YAML.replace(
    "minimumReleaseAge: 20160",
    "minimumReleaseAge: 0",
  );
  expect(
    checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: weakenedAge,
    })?.message,
  ).toContain("minimumReleaseAge");

  const addedOverrides = `${BASE_WORKSPACE_YAML}overrides:\n  eslint: "1.0.0"\n`;
  expect(
    checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: addedOverrides,
    })?.message,
  ).toContain("overrides");

  const addedBuiltDeps = `${BASE_WORKSPACE_YAML}onlyBuiltDependencies:\n  - evil-pkg\n`;
  expect(
    checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: addedBuiltDeps,
    })?.message,
  ).toContain("onlyBuiltDependencies");
});

it("checkPnpmWorkspaceYamlChange 拦下非精确版本与协议条目（npm:/file:/link:/git:/URL/范围符）及 YAML 危险语法", () => {
  const badSpecs = [
    '"evil-alias": "npm:other@1.0.0"',
    '"evil-file": "file:../local"',
    '"evil-link": "link:./local"',
    '"evil-git": "git+https://github.com/org/repo.git"',
    '"evil-url": "https://example.com/pkg.tgz"',
    '"evil-range": "^1.2.3"',
    '"evil-tilde": "~1.2.3"',
    '"evil-tag": "latest"',
  ];
  for (const entry of badSpecs) {
    const head = BASE_WORKSPACE_YAML.replace(
      '  "zod": "4.6.7"',
      `  "zod": "4.6.7"\n  ${entry}`,
    );
    const violation = checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: head,
    });
    expect(violation, entry).not.toBeNull();
    expect(violation?.message, entry).toContain("新增非法 catalog 条目");
  }

  const duplicateKey = BASE_WORKSPACE_YAML.replace(
    '  "zod": "4.6.7"',
    '  "zod": "4.6.7"\n  "eslint": "1.0.0"',
  );
  expect(
    checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: duplicateKey,
    })?.message,
  ).toContain("重复键");

  const anchorAttack = `${BASE_WORKSPACE_YAML}extra: &a true\n`;
  expect(
    checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: anchorAttack,
    })?.message,
  ).toContain("不受支持的 YAML");
});

it("mergeBasePnpmWorkspaceWithPrCatalog 还原主干顶层与已有 catalog，仅合并保留合法新增精确版本条目", () => {
  const workingYaml = [
    "packages:",
    '  - "apps/*"',
    "",
    "catalog:",
    '  "@orpc/contract": "1.16.4"',
    '  "eslint": "1.0.0"',
    '  "hono": "4.13.20"',
    '  "evil": "file:../fake"',
    '  "zod": "4.6.7"',
    "",
    "engineStrict: false",
    "minimumReleaseAge: 0",
    "saveExact: true",
    "strictPeerDependencies: true",
    "",
  ].join("\n");

  const merged = mergeBasePnpmWorkspaceWithPrCatalog({
    baseContent: BASE_WORKSPACE_YAML,
    workingContent: workingYaml,
  });
  expect(merged).toContain("minimumReleaseAge: 20160");
  expect(merged).toContain("engineStrict: true");
  expect(merged).toContain('"eslint": "10.15.0"');
  expect(merged).toContain('"hono": "4.13.20"');
  expect(merged).not.toContain("evil");
  expect(
    checkPnpmWorkspaceYamlChange({
      baseContent: BASE_WORKSPACE_YAML,
      headContent: merged,
    }),
  ).toBeNull();
});
