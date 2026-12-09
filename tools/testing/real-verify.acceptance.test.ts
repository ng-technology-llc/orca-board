// #215 验收测试（单元，不起子进程）：verify:real 登记在 NON_WRAPPED_SCRIPTS 里、不包 CI 变量的包装器（4）；
// AGENTS.md 里有那一句（6）。跑起来时环境里没有 CI、GITHUB_ACTIONS 的那一条在 real-verify.acceptance.e2e.test.ts。
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import { CI_ENV_WRAPPER_PREFIX, findCiEnvConfigViolations } from "../ci-env.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const ENTRY_FILE = "tools/testing/real-verify.ts";

async function repoScripts(): Promise<Record<string, string>> {
  const text = await readFile(join(REPO_ROOT, "package.json"), "utf8");
  return parseJson(text, z.object({ scripts: z.record(z.string(), z.string()) })).scripts;
}

function ciWorkflowYaml(): Promise<string> {
  return readFile(join(REPO_ROOT, ".github", "workflows", "ci.yml"), "utf8");
}

it("#215 4 根 package.json 有 verify:real：跑 tools/testing/real-verify.ts，不经 CI 变量的包装器", async () => {
  const script = (await repoScripts())["verify:real"];
  expect(script).toBeDefined();
  expect(script).toContain(ENTRY_FILE);
  expect(script).not.toContain(CI_ENV_WRAPPER_PREFIX.trim());
});

it("#215 4 verify:real 在 NON_WRAPPED_SCRIPTS 里：仓库现在的脚本整体不违规；同样不包装的别的脚本照样算违规", async () => {
  const scripts = await repoScripts();
  const yaml = await ciWorkflowYaml();
  expect(findCiEnvConfigViolations({ packageScripts: scripts, ciWorkflowYaml: yaml })).toEqual([]);

  const unwrappedEntry = { ...scripts, "verify:real": `node ${ENTRY_FILE}` };
  expect(findCiEnvConfigViolations({ packageScripts: unwrappedEntry, ciWorkflowYaml: yaml })).toEqual([]);

  const control = { ...unwrappedEntry, "verify:real-control": `node ${ENTRY_FILE}` };
  const violations = findCiEnvConfigViolations({ packageScripts: control, ciWorkflowYaml: yaml });
  expect(violations.join("\n")).toContain('"verify:real-control"');
  expect(violations.join("\n")).not.toContain('"verify:real"');
});

it("#215 6 AGENTS.md 有一句：真机验证只走 pnpm run verify:real，不在工作目录里直接 orca service install、orca serve，用完跑 --clean", async () => {
  const text = await readFile(join(REPO_ROOT, "AGENTS.md"), "utf8");
  const blocks = text.split(/\n\s*\n|\n(?=\s*[-*] )/u);
  const sentence = blocks.find((block) =>
    ["真机验证", "pnpm run verify:real", "orca service install", "orca serve", "--clean"].every((needle) => block.includes(needle)),
  );
  expect(sentence, "AGENTS.md 里没有同时提到 真机验证、pnpm run verify:real、orca service install、orca serve、--clean 的一句").toBeDefined();
});
