import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  CI_CHECK_ENV,
  CI_ENV_NOTICE,
  CI_ENV_WRAPPER_PREFIX,
  buildCiCheckEnv,
  findCiEnvConfigViolations,
} from "./ci-env.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

const PackageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()),
});

const SAMPLE_CHECK_STEPS = ["typecheck", "lint", "test", "check:glossary"] as const;

function buildValidPackageScripts(): Record<string, string> {
  const scripts: Record<string, string> = {
    prepare: "git config core.hooksPath .githooks",
    "test:coverage": `${CI_ENV_WRAPPER_PREFIX}vitest run --coverage`,
  };
  for (const name of SAMPLE_CHECK_STEPS) {
    scripts[name] = `${CI_ENV_WRAPPER_PREFIX}echo ${name}`;
  }
  scripts["check"] = SAMPLE_CHECK_STEPS.map((name) => `pnpm run ${name}`).join(" && ");
  return scripts;
}

function buildValidWorkflowYaml(): string {
  return [
    "# 顶部注释说明里提到 pnpm run check:commented 也不应被当作已执行步骤",
    "jobs:",
    "  check:",
    "    steps:",
    ...SAMPLE_CHECK_STEPS.map((name) => `      - name: Run ${name}\n        run: pnpm run ${name}`),
    "",
  ].join("\n");
}

it("buildCiCheckEnv 强制覆盖 CI 与 GITHUB_ACTIONS 为 true，同时保留其他环境变量", () => {
  const fromEmpty = buildCiCheckEnv({ PATH: "/usr/bin" });
  expect(fromEmpty["CI"]).toBe("true");
  expect(fromEmpty["GITHUB_ACTIONS"]).toBe("true");
  expect(fromEmpty["PATH"]).toBe("/usr/bin");

  const fromFalse = buildCiCheckEnv({
    CI: "false",
    GITHUB_ACTIONS: "0",
    CUSTOM_FLAG: "keep",
  });
  expect(fromFalse["CI"]).toBe("true");
  expect(fromFalse["GITHUB_ACTIONS"]).toBe("true");
  expect(fromFalse["CUSTOM_FLAG"]).toBe("keep");
  expect(CI_CHECK_ENV).toEqual({ CI: "true", GITHUB_ACTIONS: "true" });
  expect(CI_ENV_NOTICE).toContain("CI=true GITHUB_ACTIONS=true");
  expect(CI_ENV_NOTICE).toContain("请勿为了本地方便去掉");
});

it("findCiEnvConfigViolations 拦下裸跑脚本、漏包 && 后半段及新建未包装脚本，全对齐时放行", () => {
  const validScripts = buildValidPackageScripts();
  const validYaml = buildValidWorkflowYaml();
  expect(
    findCiEnvConfigViolations({
      packageScripts: validScripts,
      ciWorkflowYaml: validYaml,
    }),
  ).toEqual([]);

  const badScripts: Record<string, string> = {
    ...validScripts,
    test: "vitest run",
    typecheck: `${CI_ENV_WRAPPER_PREFIX}tsc --noEmit && tsc -p apps/board/tsconfig.json --noEmit`,
    "check:i18n": "node tools/check-i18n.ts",
  };
  const violations = findCiEnvConfigViolations({
    packageScripts: badScripts,
    ciWorkflowYaml: validYaml,
  });
  expect(violations.some((msg) => msg.includes('"test"'))).toBe(true);
  expect(violations.some((msg) => msg.includes('"typecheck"'))).toBe(true);
  expect(violations.some((msg) => msg.includes('"check:i18n"'))).toBe(true);
  expect(violations.some((msg) => msg.includes("请勿为了本地方便去掉"))).toBe(true);
});

it("findCiEnvConfigViolations 双向校验本地 check 与 ci.yml 的 pnpm run 步骤集合完全一致", () => {
  const validScripts = buildValidPackageScripts();
  const validYaml = buildValidWorkflowYaml();

  const localExtraScripts: Record<string, string> = {
    ...validScripts,
    "check:docs": `${CI_ENV_WRAPPER_PREFIX}node tools/check-docs.ts`,
    check: `${validScripts["check"] ?? ""} && pnpm run check:docs`,
  };
  const localOnlyViolations = findCiEnvConfigViolations({
    packageScripts: localExtraScripts,
    ciWorkflowYaml: validYaml,
  });
  expect(
    localOnlyViolations.some(
      (msg) => msg.includes("check:docs") && msg.includes(".github/workflows/ci.yml"),
    ),
  ).toBe(true);

  const ciExtraScripts: Record<string, string> = {
    ...validScripts,
    "check:docs": `${CI_ENV_WRAPPER_PREFIX}node tools/check-docs.ts`,
  };
  const ciExtraYaml = `${validYaml}      - name: Check docs\n        run: pnpm run check:docs\n`;
  const ciOnlyViolations = findCiEnvConfigViolations({
    packageScripts: ciExtraScripts,
    ciWorkflowYaml: ciExtraYaml,
  });
  expect(
    ciOnlyViolations.some(
      (msg) => msg.includes("check:docs") && msg.includes('"check"'),
    ),
  ).toBe(true);
});

it("findCiEnvConfigViolations 解析 ci.yml 时剥除 # 注释且只认 run: 里的命令，同时支持多行 run: |", () => {
  const validScripts = buildValidPackageScripts();

  const commentedStepYaml = [
    "jobs:",
    "  check:",
    "    steps:",
    "      - name: Typecheck",
    "        run: pnpm run typecheck",
    "      - name: Lint",
    "        run: pnpm run lint",
    "      - name: Test",
    "        run: pnpm run test",
    "      # - name: Check glossary",
    "      #   run: pnpm run check:glossary",
    "",
  ].join("\n");
  const commentedViolations = findCiEnvConfigViolations({
    packageScripts: validScripts,
    ciWorkflowYaml: commentedStepYaml,
  });
  expect(
    commentedViolations.some((msg) => msg.includes("check:glossary")),
  ).toBe(true);

  const inNameOnlyYaml = [
    "jobs:",
    "  check:",
    "    steps:",
    "      - name: Run pnpm run check:glossary",
    "        run: |",
    "          pnpm run typecheck",
    "          pnpm run lint",
    "          pnpm run test",
    "          # pnpm run check:glossary",
    "",
  ].join("\n");
  const inNameOnlyViolations = findCiEnvConfigViolations({
    packageScripts: validScripts,
    ciWorkflowYaml: inNameOnlyYaml,
  });
  expect(
    inNameOnlyViolations.some((msg) => msg.includes("check:glossary")),
  ).toBe(true);

  const multiLineValidYaml = [
    "jobs:",
    "  check:",
    "    steps:",
    "      - name: Run all checks",
    "        run: |",
    "          pnpm run typecheck",
    "          pnpm run lint # 行内注释",
    "          pnpm run test && pnpm run check:glossary",
    "",
  ].join("\n");
  expect(
    findCiEnvConfigViolations({
      packageScripts: validScripts,
      ciWorkflowYaml: multiLineValidYaml,
    }),
  ).toEqual([]);
});

it("真实仓库 package.json 与 .github/workflows/ci.yml 全部接入同一套 CI 环境变量", async () => {
  const packageJsonRaw = await readFile(join(REPO_ROOT, "package.json"), "utf8");
  const parsedPackage = parseJson(packageJsonRaw, PackageJsonSchema);
  const ciWorkflowYaml = await readFile(
    join(REPO_ROOT, ".github", "workflows", "ci.yml"),
    "utf8",
  );
  expect(
    findCiEnvConfigViolations({
      packageScripts: parsedPackage.scripts,
      ciWorkflowYaml,
    }),
  ).toEqual([]);
});
