import {
  formatBuiltinCommandHelp,
  invalidOptionFailure,
  parseStrictStringFlags,
} from "./arg-router.ts";
import { isInsideHerdrTerminal } from "./credentials.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  defaultCliTranslator,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";
import {
  TAILSCALE_ADMIN_DNS_URL,
  type TailscaleCheckReport,
} from "./tailscale.ts";

export type TailscaleCommandArgsResult =
  | { readonly ok: true; readonly kind: "help" }
  | { readonly ok: true; readonly kind: "check_help" }
  | {
      readonly ok: true;
      readonly kind: "check";
      readonly urlOverride?: string;
      readonly orcaHomeOverride?: string;
      readonly portOverride?: string;
    }
  | { readonly ok: false; readonly failure: CliFailure };

export function parseTailscaleCommandArgs(
  args: readonly string[],
  translator?: CliTranslator,
): TailscaleCommandArgsResult {
  const first = args[0];
  if (first === undefined || first === "-h" || first === "--help" || first === "help") {
    return { ok: true, kind: "help" };
  }
  if (first !== "check") {
    return {
      ok: false,
      failure: buildCliFailure({
        code: "INVALID_INPUT",
        params: { command: `tailscale ${first}` },
        retryable: false,
        aiHint: "fix_input",
        detailKey: CLI_DETAIL_I18N_KEYS.UNKNOWN_COMMAND,
        ...(translator !== undefined ? { translator } : {}),
      }),
    };
  }
  const parsed = parseStrictStringFlags(
    args.slice(1),
    ["url", "orca-home", "port"],
    translator,
  );
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.help) {
    return { ok: true, kind: "check_help" };
  }
  const urlOverride = parsed.values["url"];
  const orcaHomeOverride = parsed.values["orca-home"];
  const portOverride = parsed.values["port"];
  if (urlOverride !== undefined && portOverride !== undefined) {
    return {
      ok: false,
      failure: invalidOptionFailure("port", "conflicts_with_url", translator),
    };
  }
  return {
    ok: true,
    kind: "check",
    ...(urlOverride !== undefined ? { urlOverride } : {}),
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    ...(portOverride !== undefined ? { portOverride } : {}),
  };
}

export function formatTailscaleHelp(
  contractVersion: string,
  translator: CliTranslator = defaultCliTranslator,
): string {
  return `${[
    `orca tailscale (${contractVersion})`,
    translator(CLI_DETAIL_I18N_KEYS.COMMAND_TAILSCALE_SUMMARY),
    "",
    `${translator(CLI_DETAIL_I18N_KEYS.SUBCOMMANDS_HEADING)}:`,
    `  check  ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_TAILSCALE_CHECK_SUMMARY)}`,
    "",
    `${translator(CLI_DETAIL_I18N_KEYS.OPTIONS_HEADING)}:`,
    `  -h, --help         ${translator(CLI_DETAIL_I18N_KEYS.OPTION_COMMAND_HELP)}`,
  ].join("\n")}\n`;
}

export function formatTailscaleCheckHelp(
  contractVersion: string,
  defaultPort: number,
  translator: CliTranslator = defaultCliTranslator,
): string {
  return formatBuiltinCommandHelp(
    "tailscale check",
    CLI_DETAIL_I18N_KEYS.COMMAND_TAILSCALE_CHECK_SUMMARY,
    [
      `  --port <port>      ${translator(CLI_DETAIL_I18N_KEYS.OPTION_PORT, { port: defaultPort })}`,
      `  --url <url>        ${translator(CLI_DETAIL_I18N_KEYS.OPTION_URL)}`,
      `  --orca-home <dir>  ${translator(CLI_DETAIL_I18N_KEYS.OPTION_ORCA_HOME)}`,
    ],
    contractVersion,
    translator,
  );
}

export function checkTailscaleTerminalGuard(
  env: Readonly<Record<string, string | undefined>>,
  translator?: CliTranslator,
): CliFailure | null {
  if (!isInsideHerdrTerminal(env)) {
    return null;
  }
  return buildCliFailure({
    code: "FORBIDDEN",
    params: { identity: "standalone_agent", procedure: "orca.tailscale" },
    retryable: false,
    aiHint: "request_owner_action",
    detailKey: CLI_DETAIL_I18N_KEYS.TAILSCALE_DISALLOWED_IN_TERMINAL,
    ...(translator !== undefined ? { translator } : {}),
  });
}

export function buildTailscaleNotReadyFailure(
  report: TailscaleCheckReport,
  translator?: CliTranslator,
): CliFailure {
  const missingChecks = report.issues.map((issue) => issue.code).join(", ");
  const details = report.issues.map((issue) => issue.message).join(" ");
  const commands =
    report.suggestedCommands.length > 0
      ? report.suggestedCommands.join(" && ")
      : TAILSCALE_ADMIN_DNS_URL;
  return buildCliFailure({
    code: "INVALID_INPUT",
    params: { missingChecks, details, commands },
    retryable: false,
    aiHint: "fix_input",
    detailKey: CLI_DETAIL_I18N_KEYS.TAILSCALE_NOT_READY,
    ...(translator !== undefined ? { translator } : {}),
  });
}
