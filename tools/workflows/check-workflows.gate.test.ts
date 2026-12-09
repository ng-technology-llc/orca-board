import { access, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";

const REPO_ROOT = resolve(import.meta.dirname, "../..");

const RootPackageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()),
});

it("复现 #91 门禁缺失：根 package.json 与 ci.yml 必须纳入 check:workflows 与固定版本 actionlint", async () => {
  const rawPkg = await readFile(join(REPO_ROOT, "package.json"), "utf8");
  const pkg = parseJson(rawPkg, RootPackageJsonSchema);
  expect(pkg.scripts["check:workflows"]).toBe(
    "node tools/run-with-ci-env.ts node tools/workflows/check-workflows.ts",
  );
  expect(pkg.scripts["check"]).toContain("pnpm run check:workflows");

  const ciYaml = await readFile(
    join(REPO_ROOT, ".github", "workflows", "ci.yml"),
    "utf8",
  );
  expect(ciYaml).toContain("tools/install-actionlint.sh");
  expect(ciYaml).toContain("pnpm run check:workflows");
});

it("固定版本 actionlint 安装脚本与工作流检查入口均已就位，且不污染家目录全局路径", async () => {
  const installerPath = join(REPO_ROOT, "tools", "install-actionlint.sh");
  const checkerPath = join(REPO_ROOT, "tools", "workflows", "check-workflows.ts");
  await expect(access(installerPath)).resolves.toBeUndefined();
  await expect(access(checkerPath)).resolves.toBeUndefined();

  const installerScript = await readFile(installerPath, "utf8");
  expect(installerScript).toMatch(/^VERSION=\d+\.\d+\.\d+$/mu);
  expect(installerScript).toContain("sha256");
  expect(installerScript).toContain("node_modules/.cache/orca-board/bin");
  expect(installerScript).not.toContain("$HOME/.local/bin");
});
