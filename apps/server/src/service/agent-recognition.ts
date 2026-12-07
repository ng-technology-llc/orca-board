import { basename } from "node:path";
import {
  AgentProviderSchema,
  type AgentProvider,
} from "@orca-board/contract";
import type { KnownCommandRule } from "../adapters/config-schema.ts";
import type { HerdrTerminal } from "../adapters/herdr-types.ts";

const INTERACTIVE_SHELL_NAMES: ReadonlySet<string> = new Set([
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

const DEFAULT_KNOWN_COMMANDS: readonly KnownCommandRule[] = [
  {
    provider: "claude_code",
    names: ["claude", "claude-code"],
    argv_patterns: ["claude-code", "/claude", "claude"],
  },
  {
    provider: "agy",
    names: ["agy", "antigravity", "agy-swap"],
    argv_patterns: ["antigravity", "agy-swap", "/agy", "agy"],
  },
  {
    provider: "codex",
    names: ["codex"],
    argv_patterns: ["codex"],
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
  if (trimmed.length === 0) {
    return "";
  }
  const withoutLoginDash = trimmed.startsWith("-") ? trimmed.slice(1) : trimmed;
  return basename(withoutLoginDash.replaceAll("\\", "/")).toLowerCase();
}

function isPlainShellName(processName: string): boolean {
  const normalized = normalizeExecutableName(processName);
  return INTERACTIVE_SHELL_NAMES.has(normalized);
}

function mapStatusAppToProvider(
  app: string | undefined,
): AgentProvider | null {
  if (app === undefined) {
    return null;
  }
  const key = app.trim().toLowerCase();
  if (key.length === 0) {
    return null;
  }
  return APP_TO_PROVIDER[key] ?? null;
}

function matchArgvToken(token: string, pattern: string): boolean {
  const lowerToken = token.toLowerCase();
  const lowerPattern = pattern.toLowerCase();
  if (lowerPattern.startsWith("/")) {
    return (
      lowerToken.endsWith(lowerPattern) ||
      lowerToken.includes(`${lowerPattern}/`)
    );
  }
  const base = normalizeExecutableName(token);
  return base === lowerPattern || lowerToken.includes(lowerPattern);
}

function matchCommandRules(
  processName: string | null,
  argv: readonly string[],
  rules: readonly KnownCommandRule[],
): AgentProvider | null {
  const normalizedName =
    processName !== null ? normalizeExecutableName(processName) : "";
  for (const rule of rules) {
    if (
      normalizedName.length > 0 &&
      rule.names.some((name) => name.toLowerCase() === normalizedName)
    ) {
      return rule.provider;
    }
    const patterns = rule.argv_patterns ?? rule.names;
    for (const token of argv) {
      if (patterns.some((pattern) => matchArgvToken(token, pattern))) {
        return rule.provider;
      }
    }
  }
  return null;
}

function recognizeFromLabels(
  labels: Readonly<Record<string, string>>,
): AgentProvider | null {
  const explicitProvider = labels["orca.provider"];
  if (explicitProvider !== undefined) {
    const parsed = AgentProviderSchema.safeParse(explicitProvider);
    if (parsed.success) {
      return parsed.data;
    }
    return "other";
  }
  if (
    labels["orca.role"] !== undefined ||
    labels["orca.agent"] !== undefined
  ) {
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
  if (persistedProvider !== null) {
    return persistedProvider;
  }
  const fromLabels = recognizeFromLabels(terminal.labels);
  return fromLabels ?? matchCommandRules(null, terminal.argv, rules);
}

function recognizeLiveProvider(
  terminal: HerdrTerminal,
  persistedProvider: AgentProvider | null,
  rules: readonly KnownCommandRule[],
): AgentProvider | null {
  const fromStatusApp = mapStatusAppToProvider(terminal.status?.app);
  if (fromStatusApp !== null) {
    return fromStatusApp;
  }
  // Live terminal that has returned to an interactive shell is no longer an active AI.
  if (terminal.foreground !== null && terminal.foreground !== undefined) {
    if (isPlainShellName(terminal.foreground.name)) {
      return null;
    }
  }
  const fromLabels = recognizeFromLabels(terminal.labels);
  if (fromLabels !== null) {
    return fromLabels;
  }
  if (terminal.foreground !== null && terminal.foreground !== undefined) {
    const fromForeground = matchCommandRules(
      terminal.foreground.name,
      terminal.foreground.argv,
      rules,
    );
    if (fromForeground !== null) {
      return fromForeground;
    }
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
