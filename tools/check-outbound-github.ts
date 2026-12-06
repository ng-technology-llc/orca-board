import { spawn } from "node:child_process";
import { constants as fsConstants, realpathSync } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseJson } from "../src/parse-json.ts";

const DEFAULT_GITLEAKS_CONFIG_TOML = "[extend]\nuseDefault = true\n";
const GITLEAKS_LEAK_EXIT_CODE = 2;
const GITLEAKS_TIMEOUT_MS = 20_000;

export type HostKind = "claude" | "agy";

/**
 * Claude Code PreToolUse 钩子 stdin JSON 结构（snake_case）。
 * 官方文档：https://code.claude.com/docs/en/hooks
 */
export const ClaudePreToolUseSchema = z.object({
  hook_event_name: z.string().optional(),
  tool_name: z.string().min(1),
  tool_input: z.record(z.string(), z.unknown()),
  cwd: z.string().optional(),
});

/**
 * Antigravity (agy) PreToolUse 钩子 stdin JSON 结构（camelCase）。
 * 官方文档：https://antigravity.google/docs/hooks 与内建 agy-customizations 技能 docs/hooks.md
 */
export const AgyPreToolUseSchema = z.object({
  hookEventName: z.string().optional(),
  toolCall: z.object({
    id: z.string().optional(),
    name: z.string().min(1),
    args: z.record(z.string(), z.unknown()).optional(),
  }),
  cwd: z.string().optional(),
  workspacePaths: z.array(z.string()).optional(),
});

/**
 * gitleaks --report-format json 输出条目校验结构。
 */
export const GitleaksFindingSchema = z.object({
  RuleID: z.string().min(1),
  Description: z.string().optional(),
  StartLine: z.number().int().nonnegative().optional(),
  Match: z.string().optional(),
  Secret: z.string().optional(),
});

export const GitleaksReportSchema = z.array(GitleaksFindingSchema);

export type GitleaksFinding = z.infer<typeof GitleaksFindingSchema>;

export interface ParsedHookInput {
  readonly host: HostKind;
  readonly eventName: string | undefined;
  readonly toolName: string;
  readonly command: string | null;
  readonly hasInvalidCommandField: boolean;
  readonly cwd: string | undefined;
}

export type GuardDecision =
  | { readonly action: "allow" }
  | { readonly action: "deny"; readonly reason: string };

export interface HookCliOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface ShellToken {
  readonly value: string;
  readonly raw: string;
  readonly hasExpansion: boolean;
  readonly wasQuoted: boolean;
}

export interface ParsedSimpleCommand {
  readonly tokens: readonly ShellToken[];
  readonly inputRedirects: readonly ShellToken[];
  readonly hasHeredocOrHereString: boolean;
  readonly pipedFromIndex: number | null;
}

export interface ReferencedFile {
  readonly rawPath: string;
  readonly resolvedPath: string;
  readonly displayPath: string;
}

export interface OutboundAnalysis {
  readonly isOutbound: boolean;
  readonly matchedCommands: readonly string[];
  readonly fileRefs: readonly ReferencedFile[];
  readonly uninspectableReasons: readonly string[];
}

export type GitleaksScanOutcome =
  | { readonly kind: "clean" }
  | { readonly kind: "leaks"; readonly findings: readonly GitleaksFinding[] }
  | { readonly kind: "missing_binary" }
  | { readonly kind: "error"; readonly message: string };

export interface OutboundGuardDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly defaultCwd: string;
  readonly readFileBytes: (filePath: string) => Promise<Buffer>;
  readonly checkPrivateConfigReadable: (
    filePath: string,
  ) => Promise<string | null>;
  readonly runGitleaksStdin: (params: {
    readonly input: Buffer;
    readonly mode: "default" | "private";
    readonly configPath?: string;
  }) => Promise<GitleaksScanOutcome>;
}

interface PendingHeredoc {
  readonly delimiter: string;
  readonly stripTabs: boolean;
}

interface ScanFindingItem {
  readonly source: "默认密钥规则" | "本机私人词规则";
  readonly targetLabel: string;
  readonly ruleId: string;
  readonly description: string | undefined;
  readonly startLine: number | undefined;
}

function formatUnknownError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  if (err === undefined) {
    return "未知错误";
  }
  return JSON.stringify(err);
}

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = err.code;
    if (typeof code === "string") {
      return code;
    }
  }
  return undefined;
}

function redactHomePrefix(filePath: string, homeDir: string): string {
  if (homeDir.length > 0) {
    const normalizedHome = homeDir.endsWith("/")
      ? homeDir.slice(0, -1)
      : homeDir;
    if (filePath === normalizedHome) {
      return "~";
    }
    if (filePath.startsWith(`${normalizedHome}/`)) {
      return `~/${filePath.slice(normalizedHome.length + 1)}`;
    }
  }
  return filePath;
}

/**
 * 解析并校验来自 Claude Code 或 Antigravity (agy) 的 PreToolUse stdin JSON。
 */
export function parseHookPayload(rawStdin: string): ParsedHookInput {
  const trimmed = rawStdin.trim();
  if (trimmed.length === 0) {
    throw new Error("钩子标准输入为空");
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(trimmed);
  } catch (err: unknown) {
    throw new Error(`钩子输入不是合法 JSON：${formatUnknownError(err)}`, {
      cause: err,
    });
  }

  const agyResult = AgyPreToolUseSchema.safeParse(parsedUnknown);
  if (agyResult.success) {
    const data = agyResult.data;
    const args = data.toolCall.args;
    const rawCommand = args?.["CommandLine"];
    const firstWorkspace = data.workspacePaths?.[0];
    const cwdCandidate =
      data.cwd !== undefined && data.cwd.trim().length > 0
        ? data.cwd
        : firstWorkspace !== undefined && firstWorkspace.trim().length > 0
          ? firstWorkspace
          : undefined;
    const isCommandTool = data.toolCall.name === "run_command";
    return {
      host: "agy",
      eventName: data.hookEventName,
      toolName: data.toolCall.name,
      command: typeof rawCommand === "string" ? rawCommand : null,
      hasInvalidCommandField: isCommandTool && typeof rawCommand !== "string",
      cwd: cwdCandidate,
    };
  }

  const claudeResult = ClaudePreToolUseSchema.safeParse(parsedUnknown);
  if (claudeResult.success) {
    const data = claudeResult.data;
    const rawCommand = data.tool_input["command"];
    const cwdCandidate =
      data.cwd !== undefined && data.cwd.trim().length > 0
        ? data.cwd
        : undefined;
    const isCommandTool =
      data.tool_name === "Bash" || data.tool_name === "PowerShell";
    return {
      host: "claude",
      eventName: data.hook_event_name,
      toolName: data.tool_name,
      command: typeof rawCommand === "string" ? rawCommand : null,
      hasInvalidCommandField: isCommandTool && typeof rawCommand !== "string",
      cwd: cwdCandidate,
    };
  }

  throw new Error(
    "钩子输入不符合 Claude Code（tool_name/tool_input）或 agy（toolCall）的 PreToolUse 格式",
  );
}

/**
 * 按对应宿主（Claude Code / agy）的官方文档格式生成钩子 stdout/stderr 与退出码。
 */
export function formatHookOutput(
  host: HostKind,
  decision: GuardDecision,
): HookCliOutput {
  if (host === "agy") {
    if (decision.action === "allow") {
      return {
        stdout: `${JSON.stringify({ decision: "allow" })}\n`,
        stderr: "",
        exitCode: 0,
      };
    }
    return {
      stdout: `${JSON.stringify({ decision: "deny", reason: decision.reason })}\n`,
      stderr: "",
      exitCode: 0,
    };
  }

  if (decision.action === "allow") {
    // Claude Code 中返回 permissionDecision: "allow" 会跳过权限确认；
    // 空 stdout + exit 0 表示本钩子无异议，仍按常规权限流继续。
    return { stdout: "", stderr: "", exitCode: 0 };
  }
  return {
    stdout: `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: decision.reason,
      },
    })}\n`,
    stderr: "",
    exitCode: 0,
  };
}

function isHorizontalSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r";
}

function isTokenStopChar(ch: string): boolean {
  return (
    isHorizontalSpace(ch) ||
    ch === "\n" ||
    ch === ";" ||
    ch === "&" ||
    ch === "|" ||
    ch === "<" ||
    ch === ">" ||
    ch === "(" ||
    ch === ")"
  );
}

function consumeHeredocs(
  input: string,
  startPos: number,
  queue: readonly PendingHeredoc[],
): number {
  let pos = startPos;
  for (const hd of queue) {
    while (pos < input.length) {
      const nlIdx = input.indexOf("\n", pos);
      const lineEnd = nlIdx === -1 ? input.length : nlIdx;
      const rawLine = input.slice(pos, lineEnd).replace(/\r$/, "");
      pos = nlIdx === -1 ? input.length : nlIdx + 1;
      const candidate = hd.stripTabs ? rawLine.replace(/^\t+/, "") : rawLine;
      if (candidate === hd.delimiter) {
        break;
      }
    }
  }
  return pos;
}

function readBalancedCommandSubstitution(
  input: string,
  startAfterOpenParen: number,
): { readonly content: string; readonly endPos: number } {
  let pos = startAfterOpenParen;
  let depth = 1;
  const pendingHeredocs: PendingHeredoc[] = [];

  while (pos < input.length && depth > 0) {
    const ch = input[pos];
    if (ch === undefined) {
      break;
    }

    if (ch === "\n") {
      pos += 1;
      if (pendingHeredocs.length > 0) {
        pos = consumeHeredocs(input, pos, pendingHeredocs);
        pendingHeredocs.length = 0;
      }
      continue;
    }

    if (ch === "\\") {
      pos += 2;
      continue;
    }

    if (ch === "'") {
      const endSingle = input.indexOf("'", pos + 1);
      pos = endSingle === -1 ? input.length : endSingle + 1;
      continue;
    }

    if (ch === '"') {
      pos += 1;
      while (pos < input.length) {
        const inner = input[pos];
        if (inner === undefined) {
          break;
        }
        if (inner === "\\") {
          pos += 2;
          continue;
        }
        if (inner === "$" && input[pos + 1] === "(") {
          const nested = readBalancedCommandSubstitution(input, pos + 2);
          pos = nested.endPos;
          continue;
        }
        if (inner === "`") {
          pos += 1;
          while (pos < input.length) {
            if (input[pos] === "\\") {
              pos += 2;
              continue;
            }
            if (input[pos] === "`") {
              pos += 1;
              break;
            }
            pos += 1;
          }
          continue;
        }
        if (inner === '"') {
          pos += 1;
          break;
        }
        pos += 1;
      }
      continue;
    }

    if (ch === "`") {
      pos += 1;
      while (pos < input.length) {
        if (input[pos] === "\\") {
          pos += 2;
          continue;
        }
        if (input[pos] === "`") {
          pos += 1;
          break;
        }
        pos += 1;
      }
      continue;
    }

    if (ch === "<" && input[pos + 1] === "<" && input[pos + 2] !== "<") {
      pos += 2;
      let stripTabs = false;
      if (input[pos] === "-") {
        stripTabs = true;
        pos += 1;
      }
      while (pos < input.length && isHorizontalSpace(input[pos] ?? "")) {
        pos += 1;
      }
      const delim = readSimpleWord(input, pos);
      pos = delim.endPos;
      if (delim.token.value.length > 0) {
        pendingHeredocs.push({ delimiter: delim.token.value, stripTabs });
      }
      continue;
    }

    if (ch === "(") {
      depth += 1;
      pos += 1;
      continue;
    }

    if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return {
          content: input.slice(startAfterOpenParen, pos),
          endPos: pos + 1,
        };
      }
      pos += 1;
      continue;
    }

    pos += 1;
  }

  return {
    content: input.slice(startAfterOpenParen, pos),
    endPos: pos,
  };
}

function readSimpleWord(
  input: string,
  startPos: number,
  collectedSubstitutions?: string[],
): { readonly token: ShellToken; readonly endPos: number } {
  let pos = startPos;
  let value = "";
  let hasExpansion = false;
  let wasQuoted = false;

  while (pos < input.length) {
    const ch = input[pos];
    if (ch === undefined || isTokenStopChar(ch)) {
      break;
    }

    if (ch === "\\") {
      const next = input[pos + 1];
      if (next === "\n") {
        pos += 2;
        continue;
      }
      if (next === "\r" && input[pos + 2] === "\n") {
        pos += 3;
        continue;
      }
      if (next !== undefined) {
        value += next;
        pos += 2;
        continue;
      }
      value += "\\";
      pos += 1;
      continue;
    }

    if (ch === "'") {
      wasQuoted = true;
      pos += 1;
      while (pos < input.length && input[pos] !== "'") {
        value += input[pos] ?? "";
        pos += 1;
      }
      if (input[pos] === "'") {
        pos += 1;
      }
      continue;
    }

    if (ch === "$" && input[pos + 1] === "'") {
      wasQuoted = true;
      pos += 2;
      while (pos < input.length && input[pos] !== "'") {
        if (input[pos] === "\\" && pos + 1 < input.length) {
          const esc = input[pos + 1] ?? "";
          if (esc === "n") {
            value += "\n";
          } else if (esc === "t") {
            value += "\t";
          } else if (esc === "r") {
            value += "\r";
          } else {
            value += esc;
          }
          pos += 2;
          continue;
        }
        value += input[pos] ?? "";
        pos += 1;
      }
      if (input[pos] === "'") {
        pos += 1;
      }
      continue;
    }

    if (ch === '"') {
      wasQuoted = true;
      pos += 1;
      while (pos < input.length && input[pos] !== '"') {
        const inner = input[pos];
        if (inner === undefined) {
          break;
        }
        if (inner === "\\") {
          const next = input[pos + 1];
          if (next === "\n") {
            pos += 2;
            continue;
          }
          if (next === "\r" && input[pos + 2] === "\n") {
            pos += 3;
            continue;
          }
          if (
            next === '"' ||
            next === "\\" ||
            next === "$" ||
            next === "`"
          ) {
            value += next;
            pos += 2;
            continue;
          }
          value += "\\";
          pos += 1;
          continue;
        }
        if (inner === "$" && input[pos + 1] === "(") {
          hasExpansion = true;
          const nested = readBalancedCommandSubstitution(input, pos + 2);
          collectedSubstitutions?.push(nested.content);
          value += `$(${nested.content})`;
          pos = nested.endPos;
          continue;
        }
        if (inner === "`") {
          hasExpansion = true;
          pos += 1;
          const subStart = pos;
          while (pos < input.length) {
            if (input[pos] === "\\") {
              pos += 2;
              continue;
            }
            if (input[pos] === "`") {
              break;
            }
            pos += 1;
          }
          const subContent = input.slice(subStart, pos);
          collectedSubstitutions?.push(subContent);
          value += `\`${subContent}\``;
          if (input[pos] === "`") {
            pos += 1;
          }
          continue;
        }
        if (inner === "$") {
          hasExpansion = true;
        }
        value += inner;
        pos += 1;
      }
      if (input[pos] === '"') {
        pos += 1;
      }
      continue;
    }

    if (ch === "$" && input[pos + 1] === "(") {
      hasExpansion = true;
      const nested = readBalancedCommandSubstitution(input, pos + 2);
      collectedSubstitutions?.push(nested.content);
      value += `$(${nested.content})`;
      pos = nested.endPos;
      continue;
    }

    if (ch === "`") {
      hasExpansion = true;
      pos += 1;
      const subStart = pos;
      while (pos < input.length) {
        if (input[pos] === "\\") {
          pos += 2;
          continue;
        }
        if (input[pos] === "`") {
          break;
        }
        pos += 1;
      }
      const subContent = input.slice(subStart, pos);
      collectedSubstitutions?.push(subContent);
      value += `\`${subContent}\``;
      if (input[pos] === "`") {
        pos += 1;
      }
      continue;
    }

    if (ch === "$") {
      hasExpansion = true;
    }
    value += ch;
    pos += 1;
  }

  return {
    token: {
      value,
      raw: input.slice(startPos, pos),
      hasExpansion,
      wasQuoted,
    },
    endPos: pos,
  };
}

/**
 * 将一段 shell 命令行按 POSIX 词法规则拆分为简单命令列表（含 heredoc、引号、转义、管道、重定向与命令替换）。
 */
export function parseShellCommands(
  input: string,
  maxDepth = 4,
): readonly ParsedSimpleCommand[] {
  const commands: ParsedSimpleCommand[] = [];
  const substitutions: string[] = [];
  const pendingHeredocs: PendingHeredoc[] = [];

  let currentTokens: ShellToken[] = [];
  let currentInputRedirects: ShellToken[] = [];
  let currentHasHeredoc = false;
  let currentPipedFrom: number | null = null;
  let expectPipeNext = false;

  const flushCurrent = (nextPiped: boolean): boolean => {
    if (
      currentTokens.length > 0 ||
      currentInputRedirects.length > 0 ||
      currentHasHeredoc
    ) {
      const idx = commands.length;
      commands.push({
        tokens: currentTokens,
        inputRedirects: currentInputRedirects,
        hasHeredocOrHereString: currentHasHeredoc,
        pipedFromIndex: currentPipedFrom,
      });
      currentTokens = [];
      currentInputRedirects = [];
      currentHasHeredoc = false;
      currentPipedFrom = nextPiped ? idx : null;
      return nextPiped;
    }
    if (!nextPiped) {
      currentPipedFrom = null;
    }
    return nextPiped;
  };

  let pos = 0;
  while (pos < input.length) {
    const ch = input[pos];
    if (ch === undefined) {
      break;
    }

    if (isHorizontalSpace(ch)) {
      pos += 1;
      continue;
    }

    // 行尾续行
    if (ch === "\\" && input[pos + 1] === "\n") {
      pos += 2;
      continue;
    }
    if (ch === "\\" && input[pos + 1] === "\r" && input[pos + 2] === "\n") {
      pos += 3;
      continue;
    }

    // 注释：仅在词首生效
    if (ch === "#") {
      const nlIdx = input.indexOf("\n", pos);
      pos = nlIdx === -1 ? input.length : nlIdx;
      continue;
    }

    if (ch === "\n") {
      pos += 1;
      if (pendingHeredocs.length > 0) {
        pos = consumeHeredocs(input, pos, pendingHeredocs);
        pendingHeredocs.length = 0;
      }
      if (!expectPipeNext) {
        flushCurrent(false);
      }
      continue;
    }

    // 控制操作符：&&, ||, |&, |, ;, &, (, )
    if (ch === ";" || ch === "(" || ch === ")") {
      expectPipeNext = false;
      flushCurrent(false);
      pos += 1;
      continue;
    }

    if (ch === "&") {
      if (input[pos + 1] === ">") {
        // &> 或 &>> 重定向
        pos += input[pos + 2] === ">" ? 3 : 2;
        while (pos < input.length && isHorizontalSpace(input[pos] ?? "")) {
          pos += 1;
        }
        const target = readSimpleWord(input, pos, substitutions);
        pos = target.endPos;
        continue;
      }
      expectPipeNext = false;
      flushCurrent(false);
      pos += input[pos + 1] === "&" ? 2 : 1;
      continue;
    }

    if (ch === "|") {
      if (input[pos + 1] === "|") {
        expectPipeNext = flushCurrent(false);
        pos += 2;
        continue;
      }
      if (input[pos + 1] === "&") {
        expectPipeNext = flushCurrent(true);
        pos += 2;
        continue;
      }
      expectPipeNext = flushCurrent(true);
      pos += 1;
      continue;
    }

    // 可选文件描述符前缀的重定向，如 2>&1、0<file
    let redirPos = pos;
    if (ch >= "0" && ch <= "9") {
      let digitEnd = pos;
      while (
        digitEnd < input.length &&
        (input[digitEnd] ?? "") >= "0" &&
        (input[digitEnd] ?? "") <= "9"
      ) {
        digitEnd += 1;
      }
      const afterDigits = input[digitEnd];
      if (afterDigits === "<" || afterDigits === ">") {
        redirPos = digitEnd;
      }
    }

    const redirCh = input[redirPos];
    if (redirCh === "<" || redirCh === ">") {
      const fdPrefix = input.slice(pos, redirPos);
      pos = redirPos;
      if (redirCh === "<" && input[pos + 1] === "<") {
        if (input[pos + 2] === "<") {
          // <<< here-string
          currentHasHeredoc = true;
          pos += 3;
          while (pos < input.length && isHorizontalSpace(input[pos] ?? "")) {
            pos += 1;
          }
          const hs = readSimpleWord(input, pos, substitutions);
          pos = hs.endPos;
          continue;
        }
        // << 或 <<- heredoc
        currentHasHeredoc = true;
        pos += 2;
        let stripTabs = false;
        if (input[pos] === "-") {
          stripTabs = true;
          pos += 1;
        }
        while (pos < input.length && isHorizontalSpace(input[pos] ?? "")) {
          pos += 1;
        }
        const delim = readSimpleWord(input, pos);
        pos = delim.endPos;
        if (delim.token.value.length > 0) {
          pendingHeredocs.push({ delimiter: delim.token.value, stripTabs });
        }
        continue;
      }

      if (redirCh === "<" && input[pos + 1] === "&") {
        pos += 2;
        while (pos < input.length && isHorizontalSpace(input[pos] ?? "")) {
          pos += 1;
        }
        const target = readSimpleWord(input, pos, substitutions);
        pos = target.endPos;
        continue;
      }

      if (redirCh === "<" && input[pos + 1] === ">") {
        pos += 2;
        while (pos < input.length && isHorizontalSpace(input[pos] ?? "")) {
          pos += 1;
        }
        const target = readSimpleWord(input, pos, substitutions);
        pos = target.endPos;
        if (fdPrefix === "" || fdPrefix === "0") {
          currentInputRedirects.push(target.token);
        }
        continue;
      }

      if (redirCh === "<") {
        pos += 1;
        while (pos < input.length && isHorizontalSpace(input[pos] ?? "")) {
          pos += 1;
        }
        const target = readSimpleWord(input, pos, substitutions);
        pos = target.endPos;
        if (
          (fdPrefix === "" || fdPrefix === "0") &&
          target.token.raw.length > 0
        ) {
          currentInputRedirects.push(target.token);
        }
        continue;
      }

      // 输出重定向：>, >>, >|, >&
      if (
        input[pos + 1] === ">" ||
        input[pos + 1] === "|" ||
        input[pos + 1] === "&"
      ) {
        pos += 2;
      } else {
        pos += 1;
      }
      while (pos < input.length && isHorizontalSpace(input[pos] ?? "")) {
        pos += 1;
      }
      const target = readSimpleWord(input, pos, substitutions);
      pos = target.endPos;
      continue;
    }

    expectPipeNext = false;
    const word = readSimpleWord(input, pos, substitutions);
    if (word.endPos === pos) {
      pos += 1;
      continue;
    }
    currentTokens.push(word.token);
    pos = word.endPos;
  }

  flushCurrent(false);

  if (maxDepth > 0 && substitutions.length > 0) {
    for (const sub of substitutions) {
      commands.push(...parseShellCommands(sub, maxDepth - 1));
    }
  }

  return commands;
}

const SHELL_KEYWORDS = new Set([
  "!",
  "time",
  "then",
  "do",
  "else",
  "elif",
  "if",
  "while",
  "until",
  "{",
  "}",
]);

function isEnvAssignmentToken(token: ShellToken): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token.raw);
}

/**
 * 剥离命令前导的 shell 关键字、环境变量赋值以及常见包装命令（env/command/exec/nohup/nice/timeout/sudo/stdbuf）。
 * 返回可执行命令及其参数；若不是可执行命令（如 command -v gh），返回空数组。
 */
function unwrapCommandTokens(
  tokens: readonly ShellToken[],
): readonly ShellToken[] {
  let idx = 0;

  while (idx < tokens.length) {
    const token = tokens[idx];
    if (token === undefined) {
      break;
    }
    if (!token.wasQuoted && SHELL_KEYWORDS.has(token.value)) {
      idx += 1;
      continue;
    }
    if (isEnvAssignmentToken(token)) {
      idx += 1;
      continue;
    }

    const base = basename(token.value);

    if (base === "env") {
      idx += 1;
      while (idx < tokens.length) {
        const arg = tokens[idx];
        if (arg === undefined) {
          break;
        }
        if (arg.value === "--") {
          idx += 1;
          break;
        }
        if (arg.value === "-u" || arg.value === "--unset" || arg.value === "-C" || arg.value === "--chdir" || arg.value === "-S" || arg.value === "--split-string") {
          idx += 2;
          continue;
        }
        if (arg.value.startsWith("-")) {
          idx += 1;
          continue;
        }
        if (isEnvAssignmentToken(arg)) {
          idx += 1;
          continue;
        }
        break;
      }
      continue;
    }

    if (base === "command") {
      idx += 1;
      while (idx < tokens.length) {
        const arg = tokens[idx];
        if (arg === undefined) {
          break;
        }
        if (arg.value === "--") {
          idx += 1;
          break;
        }
        if (arg.value === "-v" || arg.value === "-V") {
          // command -v/-V 只查路径，不执行
          return [];
        }
        if (arg.value.startsWith("-")) {
          idx += 1;
          continue;
        }
        break;
      }
      continue;
    }

    if (base === "exec") {
      idx += 1;
      while (idx < tokens.length) {
        const arg = tokens[idx];
        if (arg === undefined) {
          break;
        }
        if (arg.value === "--") {
          idx += 1;
          break;
        }
        if (arg.value === "-a") {
          idx += 2;
          continue;
        }
        if (arg.value.startsWith("-")) {
          idx += 1;
          continue;
        }
        break;
      }
      continue;
    }

    if (base === "nohup") {
      idx += 1;
      continue;
    }

    if (base === "nice") {
      idx += 1;
      const next = tokens[idx];
      if (next !== undefined && (next.value === "-n" || next.value === "--adjustment")) {
        idx += 2;
      } else if (next !== undefined && /^-[0-9]+$/.test(next.value)) {
        idx += 1;
      }
      continue;
    }

    if (base === "timeout") {
      idx += 1;
      while (idx < tokens.length) {
        const arg = tokens[idx];
        if (arg === undefined) {
          break;
        }
        if (arg.value === "--") {
          idx += 1;
          break;
        }
        if (arg.value === "-k" || arg.value === "-s" || arg.value === "--kill-after" || arg.value === "--signal") {
          idx += 2;
          continue;
        }
        if (arg.value.startsWith("-")) {
          idx += 1;
          continue;
        }
        // 第一个非选项参数是超时时间
        idx += 1;
        break;
      }
      continue;
    }

    if (base === "sudo") {
      idx += 1;
      while (idx < tokens.length) {
        const arg = tokens[idx];
        if (arg === undefined) {
          break;
        }
        if (arg.value === "--") {
          idx += 1;
          break;
        }
        if (arg.value === "-u" || arg.value === "-g" || arg.value === "-C" || arg.value === "-p") {
          idx += 2;
          continue;
        }
        if (arg.value.startsWith("-")) {
          idx += 1;
          continue;
        }
        if (isEnvAssignmentToken(arg)) {
          idx += 1;
          continue;
        }
        break;
      }
      continue;
    }

    if (base === "stdbuf") {
      idx += 1;
      while (idx < tokens.length) {
        const arg = tokens[idx];
        if (arg === undefined) {
          break;
        }
        if (arg.value === "--") {
          idx += 1;
          break;
        }
        if (arg.value === "-i" || arg.value === "-o" || arg.value === "-e") {
          idx += 2;
          continue;
        }
        if (arg.value.startsWith("-")) {
          idx += 1;
          continue;
        }
        break;
      }
      continue;
    }

    break;
  }

  return tokens.slice(idx);
}

interface ExtractedFileArg {
  readonly pathText: string;
  readonly rawToken: string;
  readonly hasExpansion: boolean;
  readonly allowTildeExpansion: boolean;
}

interface GhCommandInspection {
  readonly isOutbound: boolean;
  readonly summary: string;
  readonly fileArgs: readonly ExtractedFileArg[];
  readonly readsStdin: boolean;
}

const GH_API_READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function hasHelpFlag(args: readonly ShellToken[]): boolean {
  for (const arg of args) {
    if (arg.value === "--") {
      return false;
    }
    if (arg.value === "--help" || arg.value === "-h") {
      return true;
    }
  }
  return false;
}

function extractValueFlag(
  args: readonly ShellToken[],
  index: number,
  longNames: readonly string[],
  shortChars: readonly string[],
): {
  readonly matched: boolean;
  readonly value: string;
  readonly token: ShellToken;
  readonly nextIndex: number;
  readonly attached: boolean;
} | null {
  const tok = args[index];
  if (tok === undefined) {
    return null;
  }
  const v = tok.value;

  for (const longName of longNames) {
    if (v === longName) {
      const next = args[index + 1];
      if (next !== undefined) {
        return {
          matched: true,
          value: next.value,
          token: next,
          nextIndex: index + 2,
          attached: false,
        };
      }
      return {
        matched: true,
        value: "",
        token: tok,
        nextIndex: index + 1,
        attached: false,
      };
    }
    if (v.startsWith(`${longName}=`)) {
      return {
        matched: true,
        value: v.slice(longName.length + 1),
        token: tok,
        nextIndex: index + 1,
        attached: true,
      };
    }
  }

  if (v.startsWith("-") && !v.startsWith("--") && v.length >= 2) {
    for (const sc of shortChars) {
      if (v === `-${sc}`) {
        const next = args[index + 1];
        if (next !== undefined) {
          return {
            matched: true,
            value: next.value,
            token: next,
            nextIndex: index + 2,
            attached: false,
          };
        }
        return {
          matched: true,
          value: "",
          token: tok,
          nextIndex: index + 1,
          attached: false,
        };
      }
      if (v.startsWith(`-${sc}=`)) {
        return {
          matched: true,
          value: v.slice(3),
          token: tok,
          nextIndex: index + 1,
          attached: true,
        };
      }
      if (v.startsWith(`-${sc}`) && v.length > 2) {
        return {
          matched: true,
          value: v.slice(2),
          token: tok,
          nextIndex: index + 1,
          attached: true,
        };
      }
    }
  }

  return null;
}

function inspectGhApi(args: readonly ShellToken[]): GhCommandInspection {
  let explicitMethod: string | undefined;
  let hasWritePayload = false;
  const fileArgs: ExtractedFileArg[] = [];
  let readsStdin = false;

  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === undefined) {
      break;
    }
    if (arg.value === "--") {
      break;
    }

    const methodMatch = extractValueFlag(args, i, ["--method"], ["X"]);
    if (methodMatch !== null) {
      explicitMethod = methodMatch.value.trim().toUpperCase();
      i = methodMatch.nextIndex;
      continue;
    }

    const inputMatch = extractValueFlag(args, i, ["--input"], []);
    if (inputMatch !== null) {
      hasWritePayload = true;
      if (inputMatch.value === "-") {
        readsStdin = true;
      } else if (inputMatch.value.length > 0) {
        fileArgs.push({
          pathText: inputMatch.value,
          rawToken: inputMatch.token.raw,
          hasExpansion: inputMatch.token.hasExpansion,
          allowTildeExpansion:
            !inputMatch.attached && !inputMatch.token.wasQuoted,
        });
      }
      i = inputMatch.nextIndex;
      continue;
    }

    const fieldMatch = extractValueFlag(args, i, ["--field"], ["F"]);
    if (fieldMatch !== null) {
      hasWritePayload = true;
      const val = fieldMatch.value;
      const eqIdx = val.indexOf("=");
      const fieldValue = eqIdx === -1 ? val : val.slice(eqIdx + 1);
      if (fieldValue.startsWith("@")) {
        const fileTarget = fieldValue.slice(1);
        if (fileTarget === "-") {
          readsStdin = true;
        } else if (fileTarget.length > 0) {
          fileArgs.push({
            pathText: fileTarget,
            rawToken: fieldMatch.token.raw,
            hasExpansion: fieldMatch.token.hasExpansion,
            allowTildeExpansion: false,
          });
        }
      }
      i = fieldMatch.nextIndex;
      continue;
    }

    const rawFieldMatch = extractValueFlag(args, i, ["--raw-field"], ["f"]);
    if (rawFieldMatch !== null) {
      hasWritePayload = true;
      i = rawFieldMatch.nextIndex;
      continue;
    }

    // 跳过其余带值参数，避免把参数值误认作开关
    const otherValueMatch = extractValueFlag(
      args,
      i,
      ["--cache", "--header", "--hostname", "--jq", "--preview", "--template"],
      ["H", "q", "p", "t"],
    );
    if (otherValueMatch !== null) {
      i = otherValueMatch.nextIndex;
      continue;
    }

    i += 1;
  }

  const effectiveMethod =
    explicitMethod !== undefined && explicitMethod.length > 0
      ? explicitMethod
      : hasWritePayload
        ? "POST"
        : "GET";

  if (GH_API_READ_METHODS.has(effectiveMethod)) {
    return {
      isOutbound: false,
      summary: "gh api",
      fileArgs: [],
      readsStdin: false,
    };
  }

  return {
    isOutbound: true,
    summary: `gh api (${effectiveMethod})`,
    fileArgs,
    readsStdin,
  };
}

function collectFileFlagArgs(
  args: readonly ShellToken[],
  longFlag: string,
  shortChar: string,
): {
  readonly fileArgs: readonly ExtractedFileArg[];
  readonly readsStdin: boolean;
} {
  const fileArgs: ExtractedFileArg[] = [];
  let readsStdin = false;
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === undefined || arg.value === "--") {
      break;
    }
    const match = extractValueFlag(args, i, [longFlag], [shortChar]);
    if (match !== null) {
      if (match.value === "-") {
        readsStdin = true;
      } else if (match.value.length > 0) {
        fileArgs.push({
          pathText: match.value,
          rawToken: match.token.raw,
          hasExpansion: match.token.hasExpansion,
          allowTildeExpansion: !match.attached && !match.token.wasQuoted,
        });
      }
      i = match.nextIndex;
      continue;
    }
    // 支持组合短选项如 -dF body.md（-F 位于组合短选项末尾）
    if (
      arg.value.startsWith("-") &&
      !arg.value.startsWith("--") &&
      arg.value.length > 2 &&
      arg.value.endsWith(shortChar) &&
      !arg.value.includes("=") &&
      /^[A-Za-z]+$/.test(arg.value.slice(1))
    ) {
      const next = args[i + 1];
      if (next !== undefined) {
        if (next.value === "-") {
          readsStdin = true;
        } else if (next.value.length > 0) {
          fileArgs.push({
            pathText: next.value,
            rawToken: next.raw,
            hasExpansion: next.hasExpansion,
            allowTildeExpansion: !next.wasQuoted,
          });
        }
        i += 2;
        continue;
      }
    }
    i += 1;
  }
  return { fileArgs, readsStdin };
}

function hasAnyFlag(
  args: readonly ShellToken[],
  longNames: readonly string[],
  shortChars: readonly string[],
): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined || arg.value === "--") {
      break;
    }
    if (extractValueFlag(args, i, longNames, shortChars) !== null) {
      return true;
    }
  }
  return false;
}

function inspectGhGist(
  action: "create" | "new" | "edit",
  args: readonly ShellToken[],
): GhCommandInspection {
  const fileArgs: ExtractedFileArg[] = [];
  let readsStdin = false;
  const positionals: ShellToken[] = [];
  let afterDoubleDash = false;

  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === undefined) {
      break;
    }
    if (!afterDoubleDash && arg.value === "--") {
      afterDoubleDash = true;
      i += 1;
      continue;
    }
    if (!afterDoubleDash) {
      if (action === "edit") {
        const addMatch = extractValueFlag(args, i, ["--add"], ["a"]);
        if (addMatch !== null) {
          if (addMatch.value === "-") {
            readsStdin = true;
          } else if (addMatch.value.length > 0) {
            fileArgs.push({
              pathText: addMatch.value,
              rawToken: addMatch.token.raw,
              hasExpansion: addMatch.token.hasExpansion,
              allowTildeExpansion:
                !addMatch.attached && !addMatch.token.wasQuoted,
            });
          }
          i = addMatch.nextIndex;
          continue;
        }
      }
      const skipValue = extractValueFlag(
        args,
        i,
        ["--desc", "--filename", "--remove"],
        ["d", "f", "r"],
      );
      if (skipValue !== null) {
        i = skipValue.nextIndex;
        continue;
      }
      if (arg.value.startsWith("-") && arg.value !== "-") {
        i += 1;
        continue;
      }
    }
    positionals.push(arg);
    i += 1;
  }

  if (action === "create" || action === "new") {
    if (positionals.length === 0) {
      readsStdin = true;
    } else {
      for (const posArg of positionals) {
        if (posArg.value === "-") {
          readsStdin = true;
        } else if (posArg.value.length > 0) {
          fileArgs.push({
            pathText: posArg.value,
            rawToken: posArg.raw,
            hasExpansion: posArg.hasExpansion,
            allowTildeExpansion: !posArg.wasQuoted,
          });
        }
      }
    }
  } else {
    // gh gist edit <id|url> [<filename>]
    const filePos = positionals[1];
    if (filePos !== undefined) {
      if (filePos.value === "-") {
        readsStdin = true;
      } else if (filePos.value.length > 0) {
        fileArgs.push({
          pathText: filePos.value,
          rawToken: filePos.raw,
          hasExpansion: filePos.hasExpansion,
          allowTildeExpansion: !filePos.wasQuoted,
        });
      }
    }
  }

  return {
    isOutbound: true,
    summary: `gh gist ${action}`,
    fileArgs,
    readsStdin,
  };
}

function inspectGhInvocation(
  argv: readonly ShellToken[],
): GhCommandInspection | null {
  const cmd = argv[0];
  if (cmd === undefined) {
    return null;
  }
  const exe = basename(cmd.value).toLowerCase();
  if (exe !== "gh" && exe !== "gh.exe") {
    return null;
  }

  const rest = argv.slice(1);
  if (hasHelpFlag(rest)) {
    return null;
  }

  // 跳过可能写在子命令之前的 -R/--repo 等全局标志，定位主子命令
  let groupIdx = 0;
  while (groupIdx < rest.length) {
    const tok = rest[groupIdx];
    if (tok === undefined) {
      return null;
    }
    if (tok.value === "--") {
      return null;
    }
    const repoFlag = extractValueFlag(rest, groupIdx, ["--repo"], ["R"]);
    if (repoFlag !== null) {
      groupIdx = repoFlag.nextIndex;
      continue;
    }
    if (tok.value.startsWith("-")) {
      groupIdx += 1;
      continue;
    }
    break;
  }

  const group = rest[groupIdx]?.value;
  if (group === undefined) {
    return null;
  }

  const afterGroup = rest.slice(groupIdx + 1);
  if (group === "api") {
    return inspectGhApi(afterGroup);
  }

  // 定位二级动作（跳过写在二级动作前的 -R/--repo）
  let actionIdx = 0;
  while (actionIdx < afterGroup.length) {
    const tok = afterGroup[actionIdx];
    if (tok === undefined || tok.value === "--") {
      return null;
    }
    const repoFlag = extractValueFlag(afterGroup, actionIdx, ["--repo"], ["R"]);
    if (repoFlag !== null) {
      actionIdx = repoFlag.nextIndex;
      continue;
    }
    if (tok.value.startsWith("-")) {
      actionIdx += 1;
      continue;
    }
    break;
  }

  const action = afterGroup[actionIdx]?.value;
  if (action === undefined) {
    return null;
  }
  const actionArgs = afterGroup.slice(actionIdx + 1);

  if (group === "issue") {
    if (action === "create" || action === "comment" || action === "edit") {
      const files = collectFileFlagArgs(actionArgs, "--body-file", "F");
      return {
        isOutbound: true,
        summary: `gh issue ${action}`,
        fileArgs: files.fileArgs,
        readsStdin: files.readsStdin,
      };
    }
    if (action === "close" || action === "reopen") {
      if (hasAnyFlag(actionArgs, ["--comment"], ["c"])) {
        return {
          isOutbound: true,
          summary: `gh issue ${action} --comment`,
          fileArgs: [],
          readsStdin: false,
        };
      }
    }
    return null;
  }

  if (group === "pr") {
    if (
      action === "create" ||
      action === "comment" ||
      action === "edit" ||
      action === "review"
    ) {
      const files = collectFileFlagArgs(actionArgs, "--body-file", "F");
      return {
        isOutbound: true,
        summary: `gh pr ${action}`,
        fileArgs: files.fileArgs,
        readsStdin: files.readsStdin,
      };
    }
    if (action === "close" || action === "reopen") {
      if (hasAnyFlag(actionArgs, ["--comment"], ["c"])) {
        return {
          isOutbound: true,
          summary: `gh pr ${action} --comment`,
          fileArgs: [],
          readsStdin: false,
        };
      }
    }
    if (action === "merge") {
      if (
        hasAnyFlag(
          actionArgs,
          ["--body", "--body-file", "--subject"],
          ["b", "F", "t"],
        )
      ) {
        const files = collectFileFlagArgs(actionArgs, "--body-file", "F");
        return {
          isOutbound: true,
          summary: "gh pr merge",
          fileArgs: files.fileArgs,
          readsStdin: files.readsStdin,
        };
      }
    }
    return null;
  }

  if (group === "release") {
    if (action === "create" || action === "new" || action === "edit") {
      const files = collectFileFlagArgs(actionArgs, "--notes-file", "F");
      return {
        isOutbound: true,
        summary: `gh release ${action}`,
        fileArgs: files.fileArgs,
        readsStdin: files.readsStdin,
      };
    }
    return null;
  }

  if (group === "gist") {
    if (action === "create" || action === "new" || action === "edit") {
      return inspectGhGist(action, actionArgs);
    }
    return null;
  }

  return null;
}

function resolveUserFilePath(
  fileArg: ExtractedFileArg,
  cwd: string,
  homeDir: string,
): { readonly ok: true; readonly ref: ReferencedFile } | { readonly ok: false; readonly reason: string } {
  if (fileArg.hasExpansion) {
    return {
      ok: false,
      reason: `无法在执行前静态读取引用的文件（路径含变量或命令替换：${fileArg.rawToken}），请先落盘为确定路径的文件或改用 heredoc 传入正文`,
    };
  }

  let expanded = fileArg.pathText;
  if (fileArg.allowTildeExpansion) {
    if (expanded === "~") {
      expanded = homeDir;
    } else if (expanded.startsWith("~/")) {
      expanded = join(homeDir, expanded.slice(2));
    }
  }

  const resolvedPath = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
  const displayPath = redactHomePrefix(fileArg.pathText, homeDir);
  return {
    ok: true,
    ref: {
      rawPath: fileArg.pathText,
      resolvedPath,
      displayPath,
    },
  };
}

function inspectShellWrapperScript(
  argv: readonly ShellToken[],
): string | null {
  const first = argv[0];
  if (first === undefined) {
    return null;
  }
  const exe = basename(first.value).toLowerCase();
  if (exe !== "sh" && exe !== "bash" && exe !== "zsh" && exe !== "dash") {
    return null;
  }
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      break;
    }
    if (arg.value === "--") {
      break;
    }
    if (
      arg.value === "-c" ||
      (arg.value.startsWith("-") &&
        !arg.value.startsWith("--") &&
        arg.value.includes("c"))
    ) {
      const scriptTok = argv[i + 1];
      if (scriptTok !== undefined && scriptTok.value.length > 0) {
        return scriptTok.value;
      }
      break;
    }
  }
  return null;
}

/**
 * 分析整条 shell 命令行，判断是否包含「往 GitHub 发文字」的命令，并收集所有需要一并扫描的引用文件。
 */
export function analyzeOutboundGitHubCommand(
  command: string,
  initialCwd: string,
  homeDir: string,
  maxDepth = 3,
): OutboundAnalysis {
  const simpleCommands = parseShellCommands(command);
  const matchedCommands: string[] = [];
  const fileRefs: ReferencedFile[] = [];
  const seenResolvedPaths = new Set<string>();
  const uninspectableReasons: string[] = [];

  const addFileArg = (fileArg: ExtractedFileArg, cwd: string): void => {
    const resolved = resolveUserFilePath(fileArg, cwd, homeDir);
    if (!resolved.ok) {
      uninspectableReasons.push(resolved.reason);
      return;
    }
    if (!seenResolvedPaths.has(resolved.ref.resolvedPath)) {
      seenResolvedPaths.add(resolved.ref.resolvedPath);
      fileRefs.push(resolved.ref);
    }
  };

  let effectiveCwd = initialCwd;

  for (const simple of simpleCommands) {
    const argv = unwrapCommandTokens(simple.tokens);
    const first = argv[0];
    if (first === undefined) {
      continue;
    }

    // 跟踪同条命令里的字面量 cd 切换，便于正确解析后续相对路径文件
    if (first.value === "cd") {
      const target = argv[1];
      if (target === undefined) {
        effectiveCwd = homeDir;
      } else if (!target.hasExpansion && target.value !== "-") {
        const expanded = target.value.startsWith("~/")
          ? join(homeDir, target.value.slice(2))
          : target.value === "~"
            ? homeDir
            : target.value;
        effectiveCwd = isAbsolute(expanded)
          ? expanded
          : resolve(effectiveCwd, expanded);
      }
      continue;
    }

    // 递归拆解 sh -c / bash -c 包裹的脚本
    if (maxDepth > 0) {
      const nestedScript = inspectShellWrapperScript(argv);
      if (nestedScript !== null) {
        const nested = analyzeOutboundGitHubCommand(
          nestedScript,
          effectiveCwd,
          homeDir,
          maxDepth - 1,
        );
        if (nested.isOutbound) {
          matchedCommands.push(...nested.matchedCommands);
          for (const ref of nested.fileRefs) {
            if (!seenResolvedPaths.has(ref.resolvedPath)) {
              seenResolvedPaths.add(ref.resolvedPath);
              fileRefs.push(ref);
            }
          }
          uninspectableReasons.push(...nested.uninspectableReasons);
        }
        continue;
      }
    }

    const inspection = inspectGhInvocation(argv);
    if (inspection === null || !inspection.isOutbound) {
      continue;
    }

    matchedCommands.push(inspection.summary);

    for (const fileArg of inspection.fileArgs) {
      addFileArg(fileArg, effectiveCwd);
    }

    for (const redir of simple.inputRedirects) {
      addFileArg(
        {
          pathText: redir.value,
          rawToken: redir.raw,
          hasExpansion: redir.hasExpansion,
          allowTildeExpansion: !redir.wasQuoted,
        },
        effectiveCwd,
      );
    }

    // 若通过 stdin ("-") 读取正文，核查上游管道是否产生无法静态扫描的内容
    if (
      inspection.readsStdin &&
      !simple.hasHeredocOrHereString &&
      simple.inputRedirects.length === 0 &&
      simple.pipedFromIndex !== null
    ) {
      const upstream = simpleCommands[simple.pipedFromIndex];
      if (upstream !== undefined) {
        const upArgv = unwrapCommandTokens(upstream.tokens);
        const upExe = basename(upArgv[0]?.value ?? "");
        if (upExe === "echo" || upExe === "printf") {
          const hasDynamicArg = upArgv.slice(1).some((tok) => tok.hasExpansion);
          if (hasDynamicArg) {
            uninspectableReasons.push(
              `无法在执行前静态检查管道上游（${upExe} 含未展开变量或命令替换）输出给 ${inspection.summary} 的内容，请先写入文件再通过 --body-file / --input 发送，或改用 heredoc`,
            );
          }
        } else if (upExe === "cat") {
          const catFiles = upArgv
            .slice(1)
            .filter((tok) => tok.value !== "-" && !tok.value.startsWith("-"));
          if (catFiles.length > 0) {
            for (const f of catFiles) {
              addFileArg(
                {
                  pathText: f.value,
                  rawToken: f.raw,
                  hasExpansion: f.hasExpansion,
                  allowTildeExpansion: !f.wasQuoted,
                },
                effectiveCwd,
              );
            }
          } else if (
            !upstream.hasHeredocOrHereString &&
            upstream.inputRedirects.length === 0
          ) {
            uninspectableReasons.push(
              `无法在执行前检查管道上游 cat 传给 ${inspection.summary} 的内容，请先写入文件再发送，或改用 heredoc`,
            );
          } else {
            for (const redir of upstream.inputRedirects) {
              addFileArg(
                {
                  pathText: redir.value,
                  rawToken: redir.raw,
                  hasExpansion: redir.hasExpansion,
                  allowTildeExpansion: !redir.wasQuoted,
                },
                effectiveCwd,
              );
            }
          }
        } else {
          uninspectableReasons.push(
            `无法在执行前检查管道上游（${upExe || "未知命令"}）输出给 ${inspection.summary} 的内容，请先写入文件再通过 --body-file / --input 发送，或改用 heredoc`,
          );
        }
      }
    }
  }

  return {
    isOutbound: matchedCommands.length > 0,
    matchedCommands,
    fileRefs,
    uninspectableReasons,
  };
}

/**
 * 解析本机私人词配置路径，规则与 .githooks/lib.sh 一致：
 * 优先 ORCA_BOARD_PRIVATE_GITLEAKS（非空），否则 ~/.config/orca-board/gitleaks-private.toml。
 */
export function resolvePrivateConfigPath(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
): string {
  const fromEnv = env["ORCA_BOARD_PRIVATE_GITLEAKS"];
  if (fromEnv !== undefined && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  return join(homeDir, ".config", "orca-board", "gitleaks-private.toml");
}

function runGitleaksStdinProcess(params: {
  readonly input: Buffer;
  readonly mode: "default" | "private";
  readonly configPath?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin?: string;
}): Promise<GitleaksScanOutcome> {
  const binary = params.gitleaksBin ?? "gitleaks";
  const args: string[] = [
    "stdin",
    "--redact",
    "--no-banner",
    "--exit-code",
    String(GITLEAKS_LEAK_EXIT_CODE),
    "--report-format",
    "json",
    "--report-path",
    "-",
  ];

  const childEnv: Record<string, string | undefined> = { ...params.env };
  delete childEnv["GITLEAKS_CONFIG"];
  delete childEnv["GITLEAKS_CONFIG_TOML"];

  if (params.mode === "default") {
    childEnv["GITLEAKS_CONFIG_TOML"] = DEFAULT_GITLEAKS_CONFIG_TOML;
  } else {
    if (params.configPath === undefined || params.configPath.length === 0) {
      return Promise.resolve({
        kind: "error",
        message: "缺少本机私人词配置路径",
      });
    }
    args.push("--config", params.configPath);
  }

  return new Promise<GitleaksScanOutcome>((resolvePromise) => {
    let settled = false;
    const finish = (outcome: GitleaksScanOutcome): void => {
      if (!settled) {
        settled = true;
        resolvePromise(outcome);
      }
    };

    const child = spawn(binary, args, {
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({
        kind: "error",
        message: `gitleaks 扫描超时（超过 ${String(GITLEAKS_TIMEOUT_MS / 1000)} 秒）`,
      });
    }, GITLEAKS_TIMEOUT_MS);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    child.on("error", (err: unknown) => {
      clearTimeout(timer);
      if (getErrorCode(err) === "ENOENT") {
        finish({ kind: "missing_binary" });
        return;
      }
      finish({
        kind: "error",
        message: `调用 gitleaks 失败：${formatUnknownError(err)}`,
      });
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (settled) {
        return;
      }
      if (code === 0) {
        finish({ kind: "clean" });
        return;
      }
      const stdoutText = Buffer.concat(stdoutChunks).toString("utf8").trim();
      if (code === GITLEAKS_LEAK_EXIT_CODE) {
        try {
          const findings = parseJson(stdoutText, GitleaksReportSchema);
          if (findings.length === 0) {
            finish({
              kind: "error",
              message: "gitleaks 报告命中但返回空列表，为防泄露已拦下",
            });
            return;
          }
          finish({ kind: "leaks", findings });
        } catch (err: unknown) {
          finish({
            kind: "error",
            message: `gitleaks 报告命中，但解析 JSON 结果失败（${formatUnknownError(err)}），为防泄露已拦下`,
          });
        }
        return;
      }
      const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
      const detail =
        stderrText.length > 0
          ? stderrText.replace(/\r?\n/g, " | ").slice(0, 300)
          : signal !== null
            ? `收到信号 ${signal}`
            : `退出码 ${String(code)}`;
      finish({
        kind: "error",
        message: `gitleaks 执行异常（${detail}）`,
      });
    });

    child.stdin.on("error", () => {
      // 子进程提前退出时忽略 EPIPE，由 close/error 事件统一处理
    });
    child.stdin.end(params.input);
  });
}

export function createDefaultDeps(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly defaultCwd?: string;
  readonly gitleaksBin?: string;
}): OutboundGuardDeps {
  const env = options?.env ?? process.env;
  const resolvedHome = options?.homeDir ?? env["HOME"] ?? homedir();
  const resolvedCwd = options?.defaultCwd ?? process.cwd();
  const gitleaksBin = options?.gitleaksBin;

  return {
    env,
    homeDir: resolvedHome,
    defaultCwd: resolvedCwd,
    readFileBytes: (filePath) => readFile(filePath),
    checkPrivateConfigReadable: async (filePath) => {
      let info;
      try {
        info = await stat(filePath);
      } catch (err: unknown) {
        if (getErrorCode(err) === "ENOENT") {
          return "文件不存在";
        }
        return formatUnknownError(err);
      }
      if (!info.isFile()) {
        return "路径不是普通文件";
      }
      try {
        await access(filePath, fsConstants.R_OK);
      } catch (err: unknown) {
        return `文件不可读（${formatUnknownError(err)}）`;
      }
      return null;
    },
    runGitleaksStdin: (params) => {
      const callParams: {
        readonly input: Buffer;
        readonly mode: "default" | "private";
        readonly configPath?: string;
        readonly env: Readonly<Record<string, string | undefined>>;
        readonly gitleaksBin?: string;
      } = {
        input: params.input,
        mode: params.mode,
        env,
        ...(params.configPath !== undefined
          ? { configPath: params.configPath }
          : {}),
        ...(gitleaksBin !== undefined ? { gitleaksBin } : {}),
      };
      return runGitleaksStdinProcess(callParams);
    },
  };
}

function formatFindingsReason(findings: readonly ScanFindingItem[]): string {
  const uniqueLines: string[] = [];
  const seen = new Set<string>();

  for (const item of findings) {
    const linePart =
      item.startLine !== undefined && item.startLine > 0
        ? `第 ${String(item.startLine)} 行`
        : "行号未知";
    const descPart =
      item.description !== undefined && item.description.trim().length > 0
        ? `（${item.description.trim()}）`
        : "";
    const entry = `- [${item.source}] 规则 ${item.ruleId}${descPart}，位置：${item.targetLabel} ${linePart}（匹配内容已打码）`;
    if (!seen.has(entry)) {
      seen.add(entry);
      uniqueLines.push(entry);
    }
  }

  return [
    `已拦下往 GitHub 发送文字的命令：gitleaks 检出 ${String(uniqueLines.length)} 处疑似密钥或隐私，请修改内容后再发：`,
    ...uniqueLines,
  ].join("\n");
}

/**
 * 评估一次钩子调用是否允许放行。
 */
export async function evaluateOutboundGuard(
  hookInput: ParsedHookInput,
  deps: OutboundGuardDeps,
): Promise<GuardDecision> {
  // 若传入了明确的事件名且不是 PreToolUse，直接放行
  if (
    hookInput.eventName !== undefined &&
    hookInput.eventName !== "PreToolUse"
  ) {
    return { action: "allow" };
  }

  const isShellTool =
    hookInput.host === "agy"
      ? hookInput.toolName === "run_command"
      : hookInput.toolName === "Bash" || hookInput.toolName === "PowerShell";

  if (!isShellTool) {
    return { action: "allow" };
  }

  if (hookInput.hasInvalidCommandField || hookInput.command === null) {
    return {
      action: "deny",
      reason:
        "无法从钩子输入中读取待执行的命令文本，为防泄露已拦下本次工具调用",
    };
  }

  const effectiveCwd = hookInput.cwd ?? deps.defaultCwd;
  const analysis = analyzeOutboundGitHubCommand(
    hookInput.command,
    effectiveCwd,
    deps.homeDir,
  );

  if (!analysis.isOutbound) {
    return { action: "allow" };
  }

  if (analysis.uninspectableReasons.length > 0) {
    return {
      action: "deny",
      reason: [
        "已拦下往 GitHub 发送文字的命令：存在无法在执行前检查的输入来源：",
        ...analysis.uninspectableReasons.map((r) => `- ${r}`),
      ].join("\n"),
    };
  }

  const privateConfigPath = resolvePrivateConfigPath(deps.env, deps.homeDir);
  const privateConfigErr =
    await deps.checkPrivateConfigReadable(privateConfigPath);
  if (privateConfigErr !== null) {
    const shownPath = redactHomePrefix(privateConfigPath, deps.homeDir);
    return {
      action: "deny",
      reason: `已拦下往 GitHub 发送文字的命令：缺本机私人词配置（${shownPath}：${privateConfigErr}），无法检查隐私。请按 docs/privacy-words.md 配置后再发。`,
    };
  }

  const targets: Array<{ readonly label: string; readonly bytes: Buffer }> = [
    { label: "命令文本", bytes: Buffer.from(hookInput.command, "utf8") },
  ];

  for (const ref of analysis.fileRefs) {
    let bytes: Buffer;
    try {
      bytes = await deps.readFileBytes(ref.resolvedPath);
    } catch (err: unknown) {
      return {
        action: "deny",
        reason: `已拦下往 GitHub 发送文字的命令：无法读取命令引用的文件 ${ref.displayPath}（${formatUnknownError(err)}）。请确认文件已存在且可读后再发，或改用 heredoc 传入正文。`,
      };
    }
    targets.push({ label: `引用文件 ${ref.displayPath}`, bytes });
  }

  const allFindings: ScanFindingItem[] = [];

  for (const target of targets) {
    const [defaultOutcome, privateOutcome] = await Promise.all([
      deps.runGitleaksStdin({ input: target.bytes, mode: "default" }),
      deps.runGitleaksStdin({
        input: target.bytes,
        mode: "private",
        configPath: privateConfigPath,
      }),
    ]);

    const checks: ReadonlyArray<{
      readonly source: "默认密钥规则" | "本机私人词规则";
      readonly outcome: GitleaksScanOutcome;
    }> = [
      { source: "默认密钥规则", outcome: defaultOutcome },
      { source: "本机私人词规则", outcome: privateOutcome },
    ];

    for (const check of checks) {
      switch (check.outcome.kind) {
        case "clean":
          break;
        case "missing_binary":
          return {
            action: "deny",
            reason:
              "已拦下往 GitHub 发送文字的命令：未找到 gitleaks，无法检查密钥和隐私。请先运行 tools/install-gitleaks.sh 安装后再发。",
          };
        case "error":
          return {
            action: "deny",
            reason: `已拦下往 GitHub 发送文字的命令：${check.source}扫描未能完成（${check.outcome.message}），不能查就不发。`,
          };
        case "leaks":
          for (const f of check.outcome.findings) {
            allFindings.push({
              source: check.source,
              targetLabel: target.label,
              ruleId: f.RuleID,
              description: f.Description,
              startLine: f.StartLine,
            });
          }
          break;
      }
    }
  }

  if (allFindings.length > 0) {
    return {
      action: "deny",
      reason: formatFindingsReason(allFindings),
    };
  }

  return { action: "allow" };
}

function parseOptionalHostFlag(argv: readonly string[]): HostKind | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--host") {
      const val = argv[i + 1];
      if (val === "claude" || val === "agy") {
        return val;
      }
      throw new Error(`--host 参数仅支持 claude 或 agy，收到：${String(val)}`);
    }
    if (arg?.startsWith("--host=")) {
      const val = arg.slice("--host=".length);
      if (val === "claude" || val === "agy") {
        return val;
      }
      throw new Error(`--host 参数仅支持 claude 或 agy，收到：${val}`);
    }
  }
  return undefined;
}

async function readStdinUtf8(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    if (Buffer.isBuffer(chunk)) {
      chunks.push(chunk);
    } else if (typeof chunk === "string") {
      chunks.push(Buffer.from(chunk, "utf8"));
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function runHookFromRawInput(
  rawStdin: string,
  deps: OutboundGuardDeps,
  fallbackHost?: HostKind,
): Promise<HookCliOutput> {
  let parsed: ParsedHookInput;
  try {
    parsed = parseHookPayload(rawStdin);
  } catch (err: unknown) {
    const reason = `防泄露钩子无法解析输入（${formatUnknownError(err)}），为防泄露已拦下`;
    if (fallbackHost !== undefined) {
      return formatHookOutput(fallbackHost, { action: "deny", reason });
    }
    return { stdout: "", stderr: `${reason}\n`, exitCode: 2 };
  }

  const decision = await evaluateOutboundGuard(parsed, deps);
  return formatHookOutput(parsed.host, decision);
}

async function runCli(): Promise<void> {
  const fallbackHost = parseOptionalHostFlag(process.argv.slice(2));
  const rawStdin = await readStdinUtf8();
  const output = await runHookFromRawInput(
    rawStdin,
    createDefaultDeps(),
    fallbackHost,
  );
  if (output.stdout.length > 0) {
    process.stdout.write(output.stdout);
  }
  if (output.stderr.length > 0) {
    process.stderr.write(output.stderr);
  }
  process.exitCode = output.exitCode;
}

const entryArg = process.argv[1];
if (
  entryArg !== undefined &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entryArg)
) {
  runCli().catch((err: unknown) => {
    process.stderr.write(
      `防泄露钩子执行失败：${formatUnknownError(err)}\n`,
    );
    process.exitCode = 2;
  });
}
