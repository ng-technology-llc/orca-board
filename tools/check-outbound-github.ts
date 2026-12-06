import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ArgvSchema,
  checkPrivateConfigReadable,
  findRealBinary,
  formatUnknownError,
  GitleaksFindingSchema,
  GitleaksReportSchema,
  MAX_WRAPPER_DEPTH,
  readStreamToBuffer,
  redactHomePrefix,
  resolvePrivateConfigPath,
  runGitleaksProcess,
  type GitleaksFinding,
  type GitleaksScanOutcome,
} from "./guard-shared.ts";

export {
  ArgvSchema,
  GitleaksFindingSchema,
  GitleaksReportSchema,
  resolvePrivateConfigPath,
  type GitleaksFinding,
  type GitleaksScanOutcome,
};

const SELF_SCRIPT_BASENAME = basename(fileURLToPath(import.meta.url));
const GH_API_READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface InlineTextItem {
  readonly label: string;
  readonly text: string;
}

export interface FileRefItem {
  readonly label: string;
  readonly pathText: string;
}

export interface OutboundCommandPlan {
  readonly isOutbound: boolean;
  readonly summary: string;
  readonly inlineTexts: readonly InlineTextItem[];
  readonly fileRefs: readonly FileRefItem[];
  readonly readsStdin: boolean;
}

export type GuardResult =
  | { readonly action: "allow"; readonly stdinBytes: Buffer | null }
  | { readonly action: "deny"; readonly reason: string };

export interface RealGhResult {
  readonly exitCode: number;
  readonly signal: NodeJS.Signals | null;
}

export interface GuardDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly cwd: string;
  readonly stdinIsTTY: boolean;
  readonly readStdinBytes: () => Promise<Buffer>;
  readonly readFileBytes: (filePath: string) => Promise<Buffer>;
  readonly checkPrivateConfigReadable: (
    filePath: string,
  ) => Promise<string | null>;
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

interface FlagSpec {
  readonly label: string;
  readonly long: readonly string[];
  readonly short: readonly string[];
}

interface SubcommandRule {
  readonly requireFlagMatch: boolean;
  readonly textFlags: readonly FlagSpec[];
  readonly fileFlag?: FlagSpec;
}

const NOT_OUTBOUND: OutboundCommandPlan = {
  isOutbound: false,
  summary: "",
  inlineTexts: [],
  fileRefs: [],
  readsStdin: false,
};

const TITLE_AND_BODY_RULE: SubcommandRule = {
  requireFlagMatch: false,
  textFlags: [
    { label: "--title", long: ["--title"], short: ["t"] },
    { label: "--body", long: ["--body"], short: ["b"] },
  ],
  fileFlag: { label: "--body-file", long: ["--body-file"], short: ["F"] },
};

const COMMENT_ONLY_RULE: SubcommandRule = {
  requireFlagMatch: true,
  textFlags: [{ label: "--comment", long: ["--comment"], short: ["c"] }],
};

const RELEASE_RULE: SubcommandRule = {
  requireFlagMatch: false,
  textFlags: [
    { label: "--title", long: ["--title"], short: ["t"] },
    { label: "--notes", long: ["--notes"], short: ["n"] },
  ],
  fileFlag: { label: "--notes-file", long: ["--notes-file"], short: ["F"] },
};

const STANDARD_RULES: Readonly<Record<string, SubcommandRule>> = {
  "issue:create": TITLE_AND_BODY_RULE,
  "issue:comment": TITLE_AND_BODY_RULE,
  "issue:edit": TITLE_AND_BODY_RULE,
  "issue:close": COMMENT_ONLY_RULE,
  "issue:reopen": COMMENT_ONLY_RULE,
  "pr:create": TITLE_AND_BODY_RULE,
  "pr:comment": TITLE_AND_BODY_RULE,
  "pr:edit": TITLE_AND_BODY_RULE,
  "pr:review": TITLE_AND_BODY_RULE,
  "pr:close": COMMENT_ONLY_RULE,
  "pr:reopen": COMMENT_ONLY_RULE,
  "pr:merge": {
    requireFlagMatch: true,
    textFlags: [
      { label: "--subject", long: ["--subject"], short: ["t"] },
      { label: "--body", long: ["--body"], short: ["b"] },
    ],
    fileFlag: { label: "--body-file", long: ["--body-file"], short: ["F"] },
  },
  "release:create": RELEASE_RULE,
  "release:new": RELEASE_RULE,
  "release:edit": RELEASE_RULE,
};

function matchValueFlag(
  args: readonly string[],
  index: number,
  longNames: readonly string[],
  shortChars: readonly string[],
  allowClusterTail = false,
): { readonly value: string; readonly nextIndex: number } | null {
  const arg = args[index];
  if (arg === undefined) return null;

  for (const name of longNames) {
    if (arg === name) return { value: args[index + 1] ?? "", nextIndex: index + 2 };
    if (arg.startsWith(`${name}=`)) return { value: arg.slice(name.length + 1), nextIndex: index + 1 };
  }

  if (arg.startsWith("-") && !arg.startsWith("--") && arg.length >= 2) {
    for (const sc of shortChars) {
      if (arg === `-${sc}`) return { value: args[index + 1] ?? "", nextIndex: index + 2 };
      if (arg.startsWith(`-${sc}=`)) return { value: arg.slice(3), nextIndex: index + 1 };
      if (arg.startsWith(`-${sc}`) && arg.length > 2) return { value: arg.slice(2), nextIndex: index + 1 };
      if (allowClusterTail && arg.length > 2 && arg.endsWith(sc) && /^[A-Za-z]+$/.test(arg.slice(1))) {
        return { value: args[index + 1] ?? "", nextIndex: index + 2 };
      }
    }
  }
  return null;
}

function hasHelpOrVersionFlag(args: readonly string[]): boolean {
  if (args[0] === "help" || args[0] === "--version") return true;
  for (const arg of args) {
    if (arg === "--") return false;
    if (arg === "--help" || arg === "-h") return true;
  }
  return false;
}

function skipLeadingGlobalFlags(args: readonly string[], start: number): number {
  let i = start;
  while (i < args.length) {
    const arg = args[i];
    if (arg === undefined || arg === "--") return args.length;
    const repo = matchValueFlag(args, i, ["--repo"], ["R"]);
    if (repo !== null) {
      i = repo.nextIndex;
      continue;
    }
    if (!arg.startsWith("-")) return i;
    i += 1;
  }
  return args.length;
}

function inspectStandardRule(
  summary: string,
  args: readonly string[],
  rule: SubcommandRule,
): OutboundCommandPlan {
  const inlineTexts: InlineTextItem[] = [];
  const fileRefs: FileRefItem[] = [];
  let readsStdin = false;
  let matchedAny = false;

  for (let i = 0; i < args.length && args[i] !== "--"; ) {
    const fileMatch =
      rule.fileFlag !== undefined
        ? matchValueFlag(args, i, rule.fileFlag.long, rule.fileFlag.short, true)
        : null;
    if (fileMatch !== null && rule.fileFlag !== undefined) {
      matchedAny = true;
      if (fileMatch.value === "-") readsStdin = true;
      else if (fileMatch.value.length > 0) fileRefs.push({ label: rule.fileFlag.label, pathText: fileMatch.value });
      i = fileMatch.nextIndex;
      continue;
    }

    let matchedText = false;
    for (const tf of rule.textFlags) {
      const m = matchValueFlag(args, i, tf.long, tf.short, true);
      if (m !== null) {
        matchedAny = true;
        if (m.value.length > 0) inlineTexts.push({ label: tf.label, text: m.value });
        i = m.nextIndex;
        matchedText = true;
        break;
      }
    }
    if (!matchedText) i += 1;
  }

  if (rule.requireFlagMatch && !matchedAny) return NOT_OUTBOUND;
  return { isOutbound: true, summary, inlineTexts, fileRefs, readsStdin };
}

function inspectGhApiArgs(args: readonly string[]): OutboundCommandPlan {
  let explicitMethod: string | undefined;
  let hasWritePayload = false;
  const inlineTexts: InlineTextItem[] = [];
  const fileRefs: FileRefItem[] = [];
  let readsStdin = false;

  for (let i = 0; i < args.length && args[i] !== "--"; ) {
    const methodFlag = matchValueFlag(args, i, ["--method"], ["X"]);
    if (methodFlag !== null) {
      explicitMethod = methodFlag.value.trim().toUpperCase();
      i = methodFlag.nextIndex;
      continue;
    }
    const inputFlag = matchValueFlag(args, i, ["--input"], []);
    if (inputFlag !== null) {
      hasWritePayload = true;
      if (inputFlag.value === "-") readsStdin = true;
      else if (inputFlag.value.length > 0) fileRefs.push({ label: "--input", pathText: inputFlag.value });
      i = inputFlag.nextIndex;
      continue;
    }
    const fieldFlag = matchValueFlag(args, i, ["--field"], ["F"]);
    if (fieldFlag !== null) {
      hasWritePayload = true;
      const eq = fieldFlag.value.indexOf("=");
      const val = eq === -1 ? fieldFlag.value : fieldFlag.value.slice(eq + 1);
      if (val.startsWith("@")) {
        const target = val.slice(1);
        if (target === "-") readsStdin = true;
        else if (target.length > 0) fileRefs.push({ label: "-F @文件", pathText: target });
      } else if (fieldFlag.value.length > 0) {
        inlineTexts.push({ label: "--field", text: fieldFlag.value });
      }
      i = fieldFlag.nextIndex;
      continue;
    }
    const rawFieldFlag = matchValueFlag(args, i, ["--raw-field"], ["f"]);
    if (rawFieldFlag !== null) {
      hasWritePayload = true;
      if (rawFieldFlag.value.length > 0) inlineTexts.push({ label: "--raw-field", text: rawFieldFlag.value });
      i = rawFieldFlag.nextIndex;
      continue;
    }
    const other = matchValueFlag(
      args,
      i,
      ["--cache", "--header", "--hostname", "--jq", "--preview", "--template"],
      ["H", "q", "p", "t"],
    );
    i = other !== null ? other.nextIndex : i + 1;
  }

  const effectiveMethod =
    explicitMethod !== undefined && explicitMethod.length > 0
      ? explicitMethod
      : hasWritePayload
        ? "POST"
        : "GET";
  if (GH_API_READ_METHODS.has(effectiveMethod)) return NOT_OUTBOUND;
  return { isOutbound: true, summary: `gh api (${effectiveMethod})`, inlineTexts, fileRefs, readsStdin };
}

function inspectGhGistArgs(
  action: "create" | "new" | "edit",
  args: readonly string[],
  stdinIsTTY: boolean,
): OutboundCommandPlan {
  const inlineTexts: InlineTextItem[] = [];
  const fileRefs: FileRefItem[] = [];
  const positionals: string[] = [];
  let readsStdin = false;
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === undefined) break;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      i += 1;
      continue;
    }
    if (!afterDoubleDash) {
      const desc = matchValueFlag(args, i, ["--desc"], ["d"]);
      if (desc !== null) {
        if (desc.value.length > 0) inlineTexts.push({ label: "--desc", text: desc.value });
        i = desc.nextIndex;
        continue;
      }
      const fname = matchValueFlag(args, i, ["--filename"], ["f"]);
      if (fname !== null) {
        if (fname.value.length > 0) inlineTexts.push({ label: "--filename", text: fname.value });
        i = fname.nextIndex;
        continue;
      }
      if (action === "edit") {
        const add = matchValueFlag(args, i, ["--add"], ["a"]);
        if (add !== null) {
          if (add.value === "-") readsStdin = true;
          else if (add.value.length > 0) fileRefs.push({ label: "--add", pathText: add.value });
          i = add.nextIndex;
          continue;
        }
        const rem = matchValueFlag(args, i, ["--remove"], ["r"]);
        if (rem !== null) {
          i = rem.nextIndex;
          continue;
        }
      }
      if (arg.startsWith("-") && arg !== "-") {
        i += 1;
        continue;
      }
    }
    positionals.push(arg);
    i += 1;
  }

  const fileTargets = action === "edit" ? positionals.slice(1, 2) : positionals;
  if (action !== "edit" && fileTargets.length === 0) {
    if (!stdinIsTTY) readsStdin = true;
  } else {
    for (const target of fileTargets) {
      if (target === "-") readsStdin = true;
      else if (target.length > 0) fileRefs.push({ label: "gist 文件", pathText: target });
    }
  }
  return { isOutbound: true, summary: `gh gist ${action}`, inlineTexts, fileRefs, readsStdin };
}

/**
 * 按 gh 参数数组判断是否属于「往 GitHub 发文字」，并提取待检查的内联文字、引用文件与标准输入标记。
 */
export function analyzeGhArgs(
  rawArgs: readonly string[],
  stdinIsTTY = true,
): OutboundCommandPlan {
  const args = ArgvSchema.parse(rawArgs);
  if (args.length === 0 || hasHelpOrVersionFlag(args)) return NOT_OUTBOUND;

  const groupIdx = skipLeadingGlobalFlags(args, 0);
  const group = args[groupIdx];
  if (group === undefined) return NOT_OUTBOUND;
  if (group === "api") return inspectGhApiArgs(args.slice(groupIdx + 1));

  const actionIdx = skipLeadingGlobalFlags(args, groupIdx + 1);
  const action = args[actionIdx];
  if (action === undefined) return NOT_OUTBOUND;
  const rest = args.slice(actionIdx + 1);

  if (group === "gist" && (action === "create" || action === "new" || action === "edit")) {
    return inspectGhGistArgs(action, rest, stdinIsTTY);
  }
  const rule = STANDARD_RULES[`${group}:${action}`];
  return rule !== undefined ? inspectStandardRule(`gh ${group} ${action}`, rest, rule) : NOT_OUTBOUND;
}

/**
 * 查找真 gh：优先 ORCA_BOARD_REAL_GH，否则在 PATH 中跳过替身自身找下一个可执行 gh。
 */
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

function assembleScanPayload(
  parts: ReadonlyArray<{ readonly label: string; readonly text: string }>,
): {
  readonly buffer: Buffer;
  readonly locate: (line: number | undefined) => string;
} {
  const chunks: string[] = [];
  const segments: Array<{ readonly label: string; readonly start: number; readonly end: number }> = [];
  let cursor = 1;
  for (const part of parts) {
    if (part.text.length === 0) continue;
    const normalized = part.text.endsWith("\n") ? part.text : `${part.text}\n`;
    const count = normalized.split("\n").length - 1;
    segments.push({ label: part.label, start: cursor, end: cursor + count - 1 });
    chunks.push(normalized);
    cursor += count;
  }
  return {
    buffer: Buffer.from(chunks.join(""), "utf8"),
    locate: (line) => {
      if (line === undefined || line <= 0) return "位置未知";
      for (const seg of segments) {
        if (line >= seg.start && line <= seg.end) {
          return `${seg.label} 第 ${String(line - seg.start + 1)} 行`;
        }
      }
      return `第 ${String(line)} 行`;
    },
  };
}

/**
 * 对一次 gh 调用执行防泄露检查；非发文字命令立刻放行，发文字命令经默认规则和本机私人词各查一遍。
 */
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

  const parts: Array<{ readonly label: string; readonly text: string }> =
    plan.inlineTexts.map((item) => ({ label: item.label, text: item.text }));

  for (const ref of plan.fileRefs) {
    const resolvedPath = isAbsolute(ref.pathText) ? ref.pathText : resolve(deps.cwd, ref.pathText);
    try {
      const bytes = await deps.readFileBytes(resolvedPath);
      parts.push({ label: `引用文件 ${redactHomePrefix(ref.pathText, deps.homeDir)}`, text: bytes.toString("utf8") });
    } catch (err: unknown) {
      return {
        action: "deny",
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
        action: "deny",
        reason: `已拦下 ${plan.summary}：无法读取标准输入（${formatUnknownError(err)}），不能查就不发。`,
      };
    }
    parts.push({ label: "标准输入 (-)", text: stdinBytes.toString("utf8") });
  }

  const payload = assembleScanPayload(parts);
  const [defaultOutcome, privateOutcome] = await Promise.all([
    deps.runGitleaksStdin({ input: payload.buffer, mode: "default" }),
    deps.runGitleaksStdin({ input: payload.buffer, mode: "private", configPath: privateConfigPath }),
  ]);

  const findings: string[] = [];
  const seen = new Set<string>();
  for (const [source, outcome] of [
    ["默认密钥规则", defaultOutcome],
    ["本机私人词规则", privateOutcome],
  ] as const) {
    if (outcome.kind === "clean") continue;
    if (outcome.kind === "missing_binary") {
      return {
        action: "deny",
        reason: `已拦下 ${plan.summary}：未找到 gitleaks，无法检查密钥和隐私。请先运行 tools/install-gitleaks.sh 安装后再发。`,
      };
    }
    if (outcome.kind === "error") {
      return {
        action: "deny",
        reason: `已拦下 ${plan.summary}：${source}扫描失败（${outcome.message}），不能查就不发。`,
      };
    }
    for (const f of outcome.findings) {
      const desc = f.Description !== undefined && f.Description.trim().length > 0 ? `（${f.Description.trim()}）` : "";
      const line = `- [${source}] 规则 ${f.RuleID}${desc}，位置：${payload.locate(f.StartLine)}（匹配内容已打码）`;
      if (!seen.has(line)) {
        seen.add(line);
        findings.push(line);
      }
    }
  }

  if (findings.length > 0) {
    return {
      action: "deny",
      reason: [
        `已拦下 ${plan.summary}：gitleaks 检出 ${String(findings.length)} 处疑似密钥或隐私，请修改后再发：`,
        ...findings,
      ].join("\n"),
    };
  }
  return { action: "allow", stdinBytes };
}

/**
 * 替身完整入口：先检查，放行则找到真 gh 并原样透传参数、输入输出与退出码。
 */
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
    checkPrivateConfigReadable,
    runGitleaksStdin: (params) =>
      runGitleaksProcess({
        subcommand: "stdin",
        input: params.input,
        mode: params.mode,
        env,
        ...(params.configPath !== undefined ? { configPath: params.configPath } : {}),
        ...(gitleaksBin !== undefined ? { gitleaksBin } : {}),
      }),
    findRealGh: () => findRealGhBinary({ env }),
    execRealGh: ({ binary, args, stdinBytes }) =>
      new Promise<RealGhResult>((resolvePromise, rejectPromise) => {
        const currentDepth = Number(env["ORCA_BOARD_GH_DEPTH"] ?? "0");
        const nextDepth = Number.isFinite(currentDepth) ? currentDepth + 1 : 1;
        const child = spawn(binary, args, {
          cwd: resolvedCwd,
          env: { ...env, ORCA_BOARD_GH_DEPTH: String(nextDepth) },
          stdio: [stdinBytes === null ? "inherit" : "pipe", "inherit", "inherit"],
        });
        child.on("error", rejectPromise);
        child.on("close", (code, signal) => {
          resolvePromise({ exitCode: code ?? 1, signal });
        });
        if (stdinBytes !== null && child.stdin !== null) {
          child.stdin.on("error", () => {
            // 真 gh 提前退出时忽略 EPIPE
          });
          child.stdin.end(stdinBytes);
        }
      }),
  };
}

const entryArg = process.argv[1];
if (
  entryArg !== undefined &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entryArg)
) {
  runGhWrapper(process.argv.slice(2), createDefaultDeps())
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      process.stderr.write(`gh 防泄露替身执行失败：${formatUnknownError(err)}\n`);
      process.exitCode = 1;
    });
}
