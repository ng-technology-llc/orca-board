import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  formatUnknownError,
  isEnoentError,
  runCliIfMain,
  runCommandBuffer,
} from "../../quality/check-shared.ts";
import { checkDecisions, type DecisionViolation } from "./decisions-format.ts";

const DECISIONS_REL_PATH = "docs/decisions.md";
const ZERO_SHA_RE = /^0{40,}$/u;
const USAGE_HINT = "用法：node tools/docs/decisions/check-decisions.ts [--base <git 提交>]";

interface ParsedCliOptions {
  readonly base?: string;
}

function consumeBaseFlag(
  argv: readonly string[],
  idx: number,
): { readonly value: string; readonly step: number } {
  const token = argv[idx] ?? "";
  if (token.startsWith("--base=")) {
    return { value: token.slice("--base=".length), step: 0 };
  }
  const next = argv[idx + 1];
  if (next === undefined) {
    throw new Error(`参数 --base 缺少取值；${USAGE_HINT}`);
  }
  return { value: next, step: 1 };
}

function parseCliArgs(argv: readonly string[]): ParsedCliOptions {
  let base: string | undefined;
  for (let idx = 0; idx < argv.length; idx += 1) {
    const token = argv[idx];
    if (token === "--") continue;
    if (token === "--base" || (token !== undefined && token.startsWith("--base="))) {
      if (base !== undefined) throw new Error(`参数 --base 重复传入；${USAGE_HINT}`);
      const consumed = consumeBaseFlag(argv, idx);
      base = consumed.value;
      idx += consumed.step;
      continue;
    }
    throw new Error(`未识别参数 "${token ?? ""}"；${USAGE_HINT}`);
  }
  return base !== undefined ? { base } : {};
}

async function resolveExplicitBase(cwd: string, rawBase: string): Promise<string> {
  const trimmed = rawBase.trim();
  if (trimmed.length === 0) {
    throw new Error(
      "参数 --base 不能为空，已拒绝回退到 merge-base；请传入有效的 git 提交或引用。",
    );
  }
  if (ZERO_SHA_RE.test(trimmed)) {
    throw new Error(
      `参数 --base 为全 0 提交哈希（${trimmed}），不能作为比较基准，已拒绝回退到 merge-base；请传入有效提交，或省略 --base 以使用 git merge-base HEAD origin/main。`,
    );
  }
  if (trimmed.startsWith("-")) {
    throw new Error(`参数 --base 取值不合法（不能以 "-" 开头）："${trimmed}"。`);
  }
  try {
    const stdout = await runCommandBuffer(
      "git",
      ["rev-parse", "--verify", "--quiet", `${trimmed}^{commit}`],
      cwd,
    );
    const sha = new TextDecoder("utf-8", { fatal: true }).decode(stdout).trim();
    if (sha.length === 0) throw new Error("返回了空提交哈希");
    return sha;
  } catch (err: unknown) {
    throw new Error(
      `无法解析 --base 指定的提交 "${trimmed}"（${formatUnknownError(err)}），已拒绝回退到 merge-base；请确认该提交存在且已拉取完整历史。`,
      { cause: err },
    );
  }
}

async function resolveDefaultBase(cwd: string): Promise<string> {
  try {
    const stdout = await runCommandBuffer("git", ["merge-base", "HEAD", "origin/main"], cwd);
    const sha = new TextDecoder("utf-8", { fatal: true }).decode(stdout).trim();
    if (sha.length === 0) throw new Error("merge-base 返回空结果");
    return sha;
  } catch (err: unknown) {
    throw new Error(
      `无法通过 git merge-base HEAD origin/main 确定比较基准（${formatUnknownError(err)}）。请先拉取 origin/main，或显式传入 --base <git 提交>（例如：node tools/docs/decisions/check-decisions.ts --base HEAD）。`,
      { cause: err },
    );
  }
}

async function readBaseDecisions(cwd: string, baseCommit: string): Promise<string | null> {
  const listedBuf = await runCommandBuffer(
    "git",
    ["ls-tree", "--name-only", baseCommit, "--", DECISIONS_REL_PATH],
    cwd,
  );
  const listed = new TextDecoder("utf-8", { fatal: true }).decode(listedBuf).trim();
  if (listed.length === 0) return null;
  const contentBuf = await runCommandBuffer(
    "git",
    ["show", `${baseCommit}:${DECISIONS_REL_PATH}`],
    cwd,
  );
  return new TextDecoder("utf-8", { fatal: true }).decode(contentBuf);
}

async function readHeadDecisions(cwd: string): Promise<string> {
  const fullPath = join(cwd, DECISIONS_REL_PATH);
  try {
    const buf = await readFile(fullPath);
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch (err: unknown) {
    if (isEnoentError(err)) {
      throw new Error(`工作区缺少 ${DECISIONS_REL_PATH}，无法执行决定清单格式检查。`, {
        cause: err,
      });
    }
    throw new Error(`读取 ${DECISIONS_REL_PATH} 失败：${formatUnknownError(err)}`, {
      cause: err,
    });
  }
}

function formatViolation(violation: DecisionViolation): string {
  const loc =
    violation.entry !== null
      ? `第 ${String(violation.entry)} 条`
      : `第 ${String(violation.line ?? 0)} 行`;
  return `${DECISIONS_REL_PATH} ${loc}（规则 ${String(violation.rule)}）：${violation.message}。改法：${violation.fix}`;
}

async function runCli(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  const cwd = process.cwd();
  const baseCommit =
    options.base !== undefined
      ? await resolveExplicitBase(cwd, options.base)
      : await resolveDefaultBase(cwd);
  const [baseText, headText] = await Promise.all([
    readBaseDecisions(cwd, baseCommit),
    readHeadDecisions(cwd),
  ]);
  const violations = checkDecisions({ base: baseText, head: headText });
  if (violations.length > 0) {
    const lines = violations.map(formatViolation).join("\n");
    process.stderr.write(
      `决定清单格式检查未通过（比较基准 ${baseCommit.slice(0, 7)}），共 ${String(violations.length)} 处问题：\n${lines}\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`决定清单格式检查通过（比较基准 ${baseCommit.slice(0, 7)}）。\n`);
}

runCliIfMain(import.meta.url, "决定清单格式检查", runCli);
