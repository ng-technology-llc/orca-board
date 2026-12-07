import { basename } from "node:path";
import {
  AgentProviderSchema,
  type AgentProvider,
} from "@orca-board/contract";
import type { KnownCommandRule } from "../adapters/config-schema.ts";
import type { HerdrTerminal } from "../adapters/herdr-types.ts";

const SHELL_EXECUTABLES: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ash",
  "ksh",
  "csh",
  "tcsh",
  "nu",
  "elvish",
  "pwsh",
  "powershell",
  "powershell.exe",
  "cmd",
  "cmd.exe",
]);

const RUNNER_EXECUTABLES: ReadonlySet<string> = new Set([
  "env",
  "node",
  "nodejs",
  "npx",
  "pnpm",
  "pnpx",
  "npm",
  "bun",
  "bunx",
  "deno",
  "tsx",
  "ts-node",
  "python",
  "python3",
  "uv",
  "uvx",
  "timeout",
  "nice",
  "nohup",
]);

const DEFAULT_KNOWN_COMMANDS: readonly KnownCommandRule[] = [
  {
    provider: "claude_code",
    names: ["claude", "claude-code"],
    argv_patterns: ["@anthropic-ai/claude-code", "claude-code", "claude"],
  },
  {
    provider: "agy",
    names: ["agy", "antigravity", "agy-swap"],
    argv_patterns: ["antigravity", "antigravity-cli", "agy-swap", "agy"],
  },
  {
    provider: "codex",
    names: ["codex"],
    argv_patterns: ["@openai/codex", "codex"],
  },
];

const APP_TO_PROVIDER: Readonly<Record<string, AgentProvider>> = {
  "claude-code": "claude_code",
  claude: "claude_code",
  claude_code: "claude_code",
  antigravity: "agy",
  "antigravity-cli": "agy",
  agy: "agy",
  codex: "codex",
};

function normalizeExecutableName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  const withoutLoginDash = trimmed.startsWith("-") ? trimmed.slice(1) : trimmed;
  return basename(withoutLoginDash.replaceAll("\\", "/")).toLowerCase();
}

function isShellCommandFlag(arg: string): boolean {
  return /^-[A-Za-z]*c[A-Za-z]*$/u.test(arg) || arg === "/c" || arg === "/C";
}

function isInteractiveBareShell(
  processName: string,
  argv: readonly string[],
): boolean {
  if (!SHELL_EXECUTABLES.has(normalizeExecutableName(processName))) {
    return false;
  }
  const rest = argv.slice(1);
  if (rest.length === 0) return true;
  for (const arg of rest) {
    if (isShellCommandFlag(arg)) return false;
    // A positional non-flag argument to a shell is a script file, not a bare interactive shell
    if (!arg.startsWith("-")) return false;
  }
  return true;
}

function mapStatusAppToProvider(app: string | undefined): AgentProvider | null {
  if (app === undefined) return null;
  const key = app.trim().toLowerCase();
  return key.length > 0 ? (APP_TO_PROVIDER[key] ?? null) : null;
}

function matchExactCommandToken(
  token: string,
  rules: readonly KnownCommandRule[],
): AgentProvider | null {
  const cleaned = token.trim().replace(/^['"]|['"]$/gu, "");
  if (cleaned.length === 0) return null;
  const lower = cleaned.toLowerCase();
  const base = normalizeExecutableName(cleaned);
  for (const rule of rules) {
    if (rule.names.some((name) => name.toLowerCase() === base)) {
      return rule.provider;
    }
    const patterns = rule.argv_patterns ?? rule.names;
    for (const pattern of patterns) {
      const lp = pattern.toLowerCase();
      if (base === lp || lower === lp || lower.endsWith(`/${lp}`)) {
        return rule.provider;
      }
    }
  }
  return null;
}

function extractFirstCommandFromShellLine(commandLine: string): string | null {
  const tokens = commandLine.trim().split(/\s+/u);
  for (const raw of tokens) {
    const tok = raw.replace(/^['"]|['"]$/gu, "");
    if (tok.length === 0) continue;
    if (tok === "exec" || /^[A-Za-z_][A-Za-z0-9_]*=.*$/u.test(tok)) continue;
    return tok;
  }
  return null;
}

function matchShellWrapperArgv(
  argv: readonly string[],
  rules: readonly KnownCommandRule[],
): AgentProvider | null {
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (isShellCommandFlag(arg)) {
      const cmdLine = argv[i + 1];
      if (cmdLine === undefined) return null;
      const firstCmd = extractFirstCommandFromShellLine(cmdLine);
      return firstCmd !== null ? matchExactCommandToken(firstCmd, rules) : null;
    }
    if (!arg.startsWith("-")) {
      return matchExactCommandToken(arg, rules);
    }
  }
  return null;
}

function matchRunnerArgv(
  argv: readonly string[],
  rules: readonly KnownCommandRule[],
): AgentProvider | null {
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined || arg.length === 0) continue;
    if (arg === "--" || arg.startsWith("-")) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=.*$/u.test(arg)) continue;
    if (arg === "exec" || arg === "run" || arg === "dlx") continue;
    const matched = matchExactCommandToken(arg, rules);
    if (matched !== null) return matched;
    // Stop at first resolved program token so ordinary arguments (e.g. filenames) are never scanned
    const base = normalizeExecutableName(arg);
    if (!RUNNER_EXECUTABLES.has(base)) return null;
  }
  return null;
}

function matchCommandRules(
  processName: string | null,
  argv: readonly string[],
  rules: readonly KnownCommandRule[],
): AgentProvider | null {
  if (processName !== null) {
    const directName = matchExactCommandToken(processName, rules);
    if (directName !== null) return directName;
  }
  const head = argv[0];
  if (head === undefined) return null;
  const directHead = matchExactCommandToken(head, rules);
  if (directHead !== null) return directHead;

  const headName = normalizeExecutableName(head);
  if (SHELL_EXECUTABLES.has(headName)) {
    return matchShellWrapperArgv(argv, rules);
  }
  if (RUNNER_EXECUTABLES.has(headName)) {
    return matchRunnerArgv(argv, rules);
  }
  return null;
}

function recognizeFromLabels(
  labels: Readonly<Record<string, string>>,
): AgentProvider | null {
  const explicitProvider = labels["orca.provider"];
  if (explicitProvider !== undefined) {
    const parsed = AgentProviderSchema.safeParse(explicitProvider);
    return parsed.success ? parsed.data : "other";
  }
  if (labels["orca.role"] !== undefined || labels["orca.agent"] !== undefined) {
    return "other";
  }
  return null;
}

export interface RecognizeAgentInput {
  readonly terminal: HerdrTerminal;
  readonly persistedProvider: AgentProvider | null;
  readonly extraCommands?: readonly KnownCommandRule[];
}

function recognizeFinishedProvider(
  terminal: HerdrTerminal,
  persistedProvider: AgentProvider | null,
  rules: readonly KnownCommandRule[],
): AgentProvider | null {
  if (persistedProvider !== null) return persistedProvider;
  return (
    recognizeFromLabels(terminal.labels) ??
    matchCommandRules(terminal.template ?? null, terminal.argv, rules)
  );
}

function recognizeLiveProvider(
  terminal: HerdrTerminal,
  persistedProvider: AgentProvider | null,
  rules: readonly KnownCommandRule[],
): AgentProvider | null {
  const fromStatusApp = mapStatusAppToProvider(terminal.status?.app);
  if (fromStatusApp !== null) return fromStatusApp;

  if (
    terminal.foreground !== null &&
    terminal.foreground !== undefined &&
    isInteractiveBareShell(terminal.foreground.name, terminal.foreground.argv)
  ) {
    return null;
  }

  const fromLabels = recognizeFromLabels(terminal.labels);
  if (fromLabels !== null) return fromLabels;

  if (terminal.foreground !== null && terminal.foreground !== undefined) {
    const fromForeground = matchCommandRules(
      terminal.foreground.name,
      terminal.foreground.argv,
      rules,
    );
    if (fromForeground !== null) return fromForeground;
  }

  const fromLaunch = matchCommandRules(
    terminal.template ?? null,
    terminal.argv,
    rules,
  );
  return fromLaunch ?? persistedProvider;
}

export function recognizeAgentProvider(
  input: RecognizeAgentInput,
): AgentProvider | null {
  const rules =
    input.extraCommands !== undefined && input.extraCommands.length > 0
      ? [...input.extraCommands, ...DEFAULT_KNOWN_COMMANDS]
      : DEFAULT_KNOWN_COMMANDS;
  return input.terminal.state === "finished"
    ? recognizeFinishedProvider(input.terminal, input.persistedProvider, rules)
    : recognizeLiveProvider(input.terminal, input.persistedProvider, rules);
}
