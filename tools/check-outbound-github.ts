import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCliIfMain } from "./check-shared.ts";
import { analyzeGhArgs, type OutboundCommandPlan } from "./guard/gh-args.ts";
import {
  readLocalGitFillMessages,
  spawnRealGhProcess,
  type RealGhResult,
} from "./guard/gh-exec.ts";
import {
  buildScanPayload,
  checkPrivateConfigReadable,
  findRealBinary,
  formatUnknownError,
  MAX_WRAPPER_DEPTH,
  readStreamToBuffer,
  redactHomePrefix,
  resolvePrivateConfigPath,
  runGitleaksStdin,
  type GitleaksFinding,
  type GitleaksScanOutcome,
  type ScanSourceLine,
} from "./guard-shared.ts";

export { analyzeGhArgs, resolvePrivateConfigPath, type OutboundCommandPlan };

const SELF_SCRIPT_BASENAME = basename(fileURLToPath(import.meta.url));

export type GuardResult =
  | { readonly action: "allow"; readonly stdinBytes: Buffer | null }
  | { readonly action: "deny"; readonly reason: string };

export interface GuardDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly cwd: string;
  readonly stdinIsTTY: boolean;
  readonly readStdinBytes: () => Promise<Buffer>;
  readonly readFileBytes: (filePath: string) => Promise<Buffer>;
  readonly readGitFillMessages?: (baseBranch?: string) => Promise<string>;
  readonly checkPrivateConfigReadable: (filePath: string) => Promise<string | null>;
  readonly runGitleaksStdin: (params: {
    readonly input: Buffer;
    readonly mode: "default" | "private";
    readonly configPath?: string;
  }) => Promise<GitleaksScanOutcome>;
  readonly findRealGh: () => Promise<string | null>;
  readonly execRealGh: (params: {
    readonly binary: string;
    readonly args: readonly string[];
    readonly stdinBytes: Buffer | null;
  }) => Promise<RealGhResult>;
}

interface TextPart {
  readonly label: string;
  readonly text: string;
}

export async function findRealGhBinary(params: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly selfScriptPath?: string;
}): Promise<string | null> {
  return findRealBinary({
    binaryName: "gh",
    env: params.env,
    shimEnvVar: "ORCA_BOARD_GH_SHIM",
    realEnvVar: "ORCA_BOARD_REAL_GH",
    selfPaths: [params.selfScriptPath ?? fileURLToPath(import.meta.url)],
    wrapperMarkers: [SELF_SCRIPT_BASENAME],
  });
}

function assembleScanPayload(parts: readonly TextPart[]): {
  readonly buffer: Buffer;
  readonly locate: (line: number | undefined) => string;
} {
  const lines: ScanSourceLine[] = [];
  for (const part of parts) {
    if (part.text.length === 0) continue;
    const rawLines = part.text.endsWith("\n")
      ? part.text.slice(0, -1).split("\n")
      : part.text.split("\n");
    for (const [idx, text] of rawLines.entries()) {
      lines.push({ location: `${part.label} 第 ${String(idx + 1)} 行`, text });
    }
  }
  return buildScanPayload(lines);
}

async function collectOutboundParts(
  plan: OutboundCommandPlan,
  deps: GuardDeps,
): Promise<
  | { readonly ok: true; readonly parts: readonly TextPart[]; readonly stdinBytes: Buffer | null }
  | { readonly ok: false; readonly reason: string }
> {
  const parts: TextPart[] = plan.inlineTexts.map((item) => ({ label: item.label, text: item.text }));

  for (const ref of plan.fileRefs) {
    const resolvedPath = isAbsolute(ref.pathText) ? ref.pathText : resolve(deps.cwd, ref.pathText);
    try {
      const bytes = await deps.readFileBytes(resolvedPath);
      parts.push({
        label: `引用文件 ${redactHomePrefix(ref.pathText, deps.homeDir)}`,
        text: bytes.toString("utf8"),
      });
    } catch (err: unknown) {
      return {
        ok: false,
        reason: `已拦下 ${plan.summary}：无法读取引用文件 ${redactHomePrefix(ref.pathText, deps.homeDir)}（${formatUnknownError(err)}），不能查就不发。`,
      };
    }
  }

  let stdinBytes: Buffer | null = null;
  if (plan.readsStdin) {
    try {
      stdinBytes = await deps.readStdinBytes();
    } catch (err: unknown) {
      return {
        ok: false,
        reason: `已拦下 ${plan.summary}：无法读取标准输入（${formatUnknownError(err)}），不能查就不发。`,
      };
    }
    parts.push({ label: "标准输入 (-)", text: stdinBytes.toString("utf8") });
  }

  if (plan.fillsFromGit === true) {
    if (deps.readGitFillMessages === undefined) {
      return {
        ok: false,
        reason: `已拦下 ${plan.summary}：使用了 --fill 但无法读取本地分支提交说明，不能查就不发。`,
      };
    }
    try {
      const fillText = await deps.readGitFillMessages(plan.baseBranch);
      if (fillText.length > 0) parts.push({ label: "--fill 提交说明", text: fillText });
    } catch (err: unknown) {
      return {
        ok: false,
        reason: `已拦下 ${plan.summary}：无法读取 --fill 对应的提交说明（${formatUnknownError(err)}），不能查就不发。`,
      };
    }
  }
  return { ok: true, parts, stdinBytes };
}

function appendFindingLines(
  source: string,
  outcomeFindings: readonly GitleaksFinding[],
  locate: (line: number | undefined) => string,
  seen: Set<string>,
  findings: string[],
): void {
  for (const finding of outcomeFindings) {
    const trimmedDesc = finding.Description?.trim() ?? "";
    const desc = trimmedDesc.length > 0 ? `（${trimmedDesc}）` : "";
    const line = `- [${source}] 规则 ${finding.RuleID}${desc}，位置：${locate(finding.StartLine)}（匹配内容已打码）`;
    if (!seen.has(line)) {
      seen.add(line);
      findings.push(line);
    }
  }
}

function evaluateScanOutcomes(
  planSummary: string,
  outcomes: ReadonlyArray<readonly [string, GitleaksScanOutcome]>,
  locate: (line: number | undefined) => string,
): string | null {
  const findings: string[] = [];
  const seen = new Set<string>();
  for (const [source, outcome] of outcomes) {
    if (outcome.kind === "clean") continue;
    if (outcome.kind === "missing_binary") {
      return `已拦下 ${planSummary}：未找到 gitleaks，无法检查密钥和隐私。请先运行 tools/install-gitleaks.sh 安装后再发。`;
    }
    if (outcome.kind === "error") {
      return `已拦下 ${planSummary}：${source}扫描失败（${outcome.message}），不能查就不发。`;
    }
    appendFindingLines(source, outcome.findings, locate, seen, findings);
  }
  if (findings.length > 0) {
    return [
      `已拦下 ${planSummary}：gitleaks 检出 ${String(findings.length)} 处疑似密钥或隐私，请修改后再发：`,
      ...findings,
    ].join("\n");
  }
  return null;
}

export async function checkGhInvocation(
  args: readonly string[],
  deps: GuardDeps,
): Promise<GuardResult> {
  const plan = analyzeGhArgs(args, deps.stdinIsTTY);
  if (!plan.isOutbound) return { action: "allow", stdinBytes: null };

  const privateConfigPath = resolvePrivateConfigPath(deps.env, deps.homeDir);
  const privateConfigErr = await deps.checkPrivateConfigReadable(privateConfigPath);
  if (privateConfigErr !== null) {
    const shown = redactHomePrefix(privateConfigPath, deps.homeDir);
    return {
      action: "deny",
      reason: `已拦下 ${plan.summary}：缺本机私人词配置（${shown}：${privateConfigErr}），无法检查隐私。请按 docs/privacy-words.md 配置后再发。`,
    };
  }

  const collected = await collectOutboundParts(plan, deps);
  if (!collected.ok) return { action: "deny", reason: collected.reason };

  const payload = assembleScanPayload(collected.parts);
  const [defaultOutcome, privateOutcome] = await Promise.all([
    deps.runGitleaksStdin({ input: payload.buffer, mode: "default" }),
    deps.runGitleaksStdin({ input: payload.buffer, mode: "private", configPath: privateConfigPath }),
  ]);

  const denyReason = evaluateScanOutcomes(
    plan.summary,
    [
      ["默认密钥规则", defaultOutcome],
      ["本机私人词规则", privateOutcome],
    ],
    payload.locate,
  );
  return denyReason !== null
    ? { action: "deny", reason: denyReason }
    : { action: "allow", stdinBytes: collected.stdinBytes };
}

export async function runGhWrapper(
  args: readonly string[],
  deps: GuardDeps,
  writeStderr: (text: string) => void = (text) => {
    process.stderr.write(text);
  },
): Promise<number> {
  const depth = Number(deps.env["ORCA_BOARD_GH_DEPTH"] ?? "0");
  if (Number.isFinite(depth) && depth >= MAX_WRAPPER_DEPTH) {
    writeStderr("防泄露替身检测到递归调用，已中止。请检查 ~/.local/bin/gh 或设置 ORCA_BOARD_REAL_GH 指向真 gh。\n");
    return 1;
  }
  const decision = await checkGhInvocation(args, deps);
  if (decision.action === "deny") {
    writeStderr(`${decision.reason}\n`);
    return 1;
  }
  const realGh = await deps.findRealGh();
  if (realGh === null) {
    writeStderr("未在 PATH 中找到真正的 gh 可执行文件（或 ORCA_BOARD_REAL_GH 无效）。\n");
    return 127;
  }
  const result = await deps.execRealGh({ binary: realGh, args, stdinBytes: decision.stdinBytes });
  return result.signal !== null ? 128 : result.exitCode;
}

export function createDefaultDeps(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly cwd?: string;
  readonly stdinIsTTY?: boolean;
  readonly gitleaksBin?: string;
}): GuardDeps {
  const env = options?.env ?? process.env;
  const resolvedHome = options?.homeDir ?? env["HOME"] ?? homedir();
  const resolvedCwd = options?.cwd ?? process.cwd();
  const stdinIsTTY = options?.stdinIsTTY ?? process.stdin.isTTY;
  const gitleaksBin = options?.gitleaksBin;

  return {
    env,
    homeDir: resolvedHome,
    cwd: resolvedCwd,
    stdinIsTTY,
    readStdinBytes: () => readStreamToBuffer(process.stdin),
    readFileBytes: (filePath) => readFile(filePath),
    readGitFillMessages: (baseBranch) =>
      readLocalGitFillMessages({ cwd: resolvedCwd, env, ...(baseBranch !== undefined ? { baseBranch } : {}) }),
    checkPrivateConfigReadable,
    runGitleaksStdin: (params) =>
      runGitleaksStdin({
        input: params.input,
        mode: params.mode,
        env,
        ...(params.configPath !== undefined ? { configPath: params.configPath } : {}),
        ...(gitleaksBin !== undefined ? { gitleaksBin } : {}),
      }),
    findRealGh: () => findRealGhBinary({ env }),
    execRealGh: ({ binary, args, stdinBytes }) =>
      spawnRealGhProcess({ binary, args, stdinBytes, cwd: resolvedCwd, env }),
  };
}

async function runCli(): Promise<void> {
  process.exitCode = await runGhWrapper(process.argv.slice(2), createDefaultDeps());
}

runCliIfMain(import.meta.url, "gh 防泄露替身", runCli);
