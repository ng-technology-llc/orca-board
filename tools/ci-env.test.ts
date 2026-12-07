import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  CI_CHECK_ENV,
  CI_CHECK_STEP_SCRIPTS,
  CI_ENV_NOTICE,
  CI_ENV_WRAPPER_PREFIX,
  CI_WRAPPED_SCRIPT_NAMES,
  buildCiCheckEnv,
  findCiEnvConfigViolations,
} from "./ci-env.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");

const PackageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()),
});

function buildValidPackageScripts(): Record<string, string> {
  const scripts: Record<string, string> = {};
  for (const name of CI_WRAPPED_SCRIPT_NAMES) {
    scripts[name] = `${CI_ENV_WRAPPER_PREFIX}echo ${name}`;
  }
  scripts["check"] = CI_CHECK_STEP_SCRIPTS.map((name) => `pnpm run ${name}`).join(" && ");
  return scripts;
}

function buildValidWorkflowYaml(): string {
  return CI_CHECK_STEP_SCRIPTS.map((name) => `      - run: pnpm run ${name}`).join("\n");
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

it("findCiEnvConfigViolations 拦下裸跑脚本、漏包 && 后半段及 CI 漏步，全对齐时放行", () => {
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
  };
  const badYaml = validYaml.replace("pnpm run test", "pnpm exec vitest run");
  const violations = findCiEnvConfigViolations({
    packageScripts: badScripts,
    ciWorkflowYaml: badYaml,
  });
  expect(violations.some((msg) => msg.includes('"test"'))).toBe(true);
  expect(violations.some((msg) => msg.includes('"typecheck"'))).toBe(true);
  expect(violations.some((msg) => msg.includes(".github/workflows/ci.yml"))).toBe(true);
  expect(violations.some((msg) => msg.includes("请勿为了本地方便去掉"))).toBe(true);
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
