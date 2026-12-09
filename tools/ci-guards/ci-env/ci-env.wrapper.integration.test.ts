import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { CI_ENV_NOTICE } from "./ci-env.ts";
import { spawnCommand } from "../../testing/fixtures/guard-runner.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const WRAPPER_PATH = join(REPO_ROOT, "tools", "run-with-ci-env.ts");
const tempDirs: string[] = [];

const ProbeOutputSchema = z.object({
  memoryDetected: z.boolean(),
  diskDetected: z.boolean(),
});

const PR53_PROBE_SCRIPT = [
  'import { writeFile } from "node:fs/promises";',
  'import { join } from "node:path";',
  'import { ESLint } from "eslint";',
  'import tseslint from "typescript-eslint";',
  "const dir = process.argv[2];",
  'const samplePath = join(dir, "sample.ts");',
  'const tsconfigPath = join(dir, "tsconfig.json");',
  'const badCode = "export function f(s: string): number { if (s) { return 1; } return 0; }\\n";',
  'const rule = "@typescript-eslint/strict-boolean-expressions";',
  "const eslint = new ESLint({",
  "  cwd: dir,",
  "  overrideConfigFile: true,",
  "  overrideConfig: [{",
  '    files: ["**/*.ts"],',
  "    languageOptions: {",
  "      parser: tseslint.parser,",
  "      parserOptions: { projectService: false, project: [tsconfigPath], tsconfigRootDir: dir },",
  "    },",
  '    plugins: { "@typescript-eslint": tseslint.plugin },',
  '    rules: { [rule]: ["error", { allowString: false }] },',
  "  }],",
  "});",
  "const memRes = await eslint.lintText(badCode, { filePath: samplePath });",
  "const memoryDetected = memRes.flatMap((r) => r.messages.map((m) => m.ruleId)).includes(rule);",
  'await writeFile(samplePath, badCode, "utf8");',
  "const diskRes = await eslint.lintFiles([samplePath]);",
  "const diskDetected = diskRes.flatMap((r) => r.messages.map((m) => m.ruleId)).includes(rule);",
  "process.stdout.write(JSON.stringify({ memoryDetected, diskDetected }));",
  'if (!memoryDetected) { process.stderr.write("memory lintText 未检出错误\\n"); process.exit(1); }',
  "",
].join("\n");

function buildNonCiHostEnv(): Record<string, string | undefined> {
  const clean: Record<string, string | undefined> = { ...process.env };
  delete clean["CI"];
  delete clean["GITHUB_ACTIONS"];
  delete clean["TSESTREE_SINGLE_RUN"];
  return clean;
}

async function createPr53ReproFixture(): Promise<{
  readonly dir: string;
  readonly probeScriptPath: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), "orca-ci-env-repro-"));
  tempDirs.push(dir);
  await symlink(join(REPO_ROOT, "node_modules"), join(dir, "node_modules"));
  await writeFile(join(dir, "sample.ts"), "", "utf8");
  await writeFile(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        lib: ["ES5"],
        types: [],
      },
      include: ["sample.ts"],
    }),
    "utf8",
  );
  const probeScriptPath = join(dir, "probe.mjs");
  await writeFile(probeScriptPath, PR53_PROBE_SCRIPT, "utf8");
  return { dir, probeScriptPath };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

it("复现 PR #53（改动前）：未设 CI 时 lintText 内存样例侥幸通过", async () => {
  const fixture = await createPr53ReproFixture();
  const withoutCi = await spawnCommand({
    bin: process.execPath,
    args: [fixture.probeScriptPath, fixture.dir],
    cwd: REPO_ROOT,
    env: buildNonCiHostEnv(),
  });
  expect(withoutCi.code, withoutCi.stderr).toBe(0);
  expect(parseJson(withoutCi.stdout, ProbeOutputSchema)).toEqual({
    memoryDetected: true,
    diskDetected: true,
  });
});

it("复现 PR #53（改动后）：经 run-with-ci-env.ts 注入 CI 变量后本地立刻暴露，写实文件修复后通过", async () => {
  const fixture = await createPr53ReproFixture();
  const withCiWrapper = await spawnCommand({
    bin: process.execPath,
    args: [WRAPPER_PATH, process.execPath, fixture.probeScriptPath, fixture.dir],
    cwd: REPO_ROOT,
    env: buildNonCiHostEnv(),
  });
  expect(withCiWrapper.code).not.toBe(0);
  expect(parseJson(withCiWrapper.stdout, ProbeOutputSchema)).toEqual({
    memoryDetected: false,
    diskDetected: true,
  });
  expect(withCiWrapper.stderr).toContain(CI_ENV_NOTICE);
});

it("run-with-ci-env.ts 强制覆盖本机 CI=false 并在缺参时报错", async () => {
  const res = await spawnCommand({
    bin: process.execPath,
    args: [
      WRAPPER_PATH,
      process.execPath,
      "-e",
      'process.stdout.write(`${process.env.CI ?? ""}|${process.env.GITHUB_ACTIONS ?? ""}`);',
    ],
    cwd: REPO_ROOT,
    env: { ...buildNonCiHostEnv(), CI: "false", GITHUB_ACTIONS: "false" },
  });
  expect(res.code, res.stderr).toBe(0);
  expect(res.stdout).toBe("true|true");

  const missingArgs = await spawnCommand({
    bin: process.execPath,
    args: [WRAPPER_PATH],
    cwd: REPO_ROOT,
    env: buildNonCiHostEnv(),
  });
  expect(missingArgs.code).toBe(1);
  expect(missingArgs.stderr).toContain("用法错误");
});
