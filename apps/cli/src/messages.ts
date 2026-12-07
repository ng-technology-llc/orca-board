import {
  AI_HINT_I18N_KEYS,
  ERROR_MESSAGE_I18N_KEYS,
  type AiHintCode,
  type AiHintI18nKey,
  type ApiError,
  type ErrorCode,
  type ErrorMessageI18nKey,
  type ErrorParams,
} from "@orca-board/contract";
import { mapErrorCodeToExitCode, type CliExitCode } from "./exit-codes.ts";

/**
 * Explicit CLI i18n keys aligned with #47 (`<feature>.<segment>...`).
 * Until #47 merges, the default translator renders machine keys and params
 * so zero localized copy is hardcoded in source.
 */
export const CLI_DETAIL_I18N_KEYS = {
  USAGE_HEADER: "cli.help.usage_header",
  COMMANDS_HEADING: "cli.help.commands_heading",
  BUILTIN_COMMANDS_HEADING: "cli.help.builtin_commands_heading",
  GLOBAL_OPTIONS_HEADING: "cli.help.global_options_heading",
  OPTIONS_HEADING: "cli.help.options_heading",
  COMMAND_OPEN_SUMMARY: "cli.help.command.open",
  COMMAND_SERVE_SUMMARY: "cli.help.command.serve",
  BACKEND_NOT_RUNNING: "cli.error.backend_not_running",
  CREDENTIAL_MISSING: "cli.error.credential_missing",
  CREDENTIAL_INVALID: "cli.error.credential_invalid",
  RESTRICTED_TERMINAL_CREDENTIAL_REQUIRED:
    "cli.error.restricted_terminal_credential_required",
  RESTRICTED_TERMINAL_OWNER_FILE_BLOCKED:
    "cli.error.restricted_terminal_owner_file_blocked",
  SERVE_DISALLOWED_IN_TERMINAL: "cli.error.serve_disallowed_in_terminal",
  SERVER_ENTRY_NOT_FOUND: "cli.error.server_entry_not_found",
  UNKNOWN_COMMAND: "cli.error.unknown_command",
  INVALID_OPTION: "cli.error.invalid_option",
  INVALID_CONFIG: "cli.error.invalid_config",
  BROWSER_OPEN_FAILED: "cli.error.browser_open_failed",
} as const;

export type CliDetailKey =
  (typeof CLI_DETAIL_I18N_KEYS)[keyof typeof CLI_DETAIL_I18N_KEYS];

export type CliMessageKey =
  | ErrorMessageI18nKey
  | AiHintI18nKey
  | CliDetailKey;

export type CliTranslator = (
  key: CliMessageKey,
  params?: ErrorParams,
) => string;

export function defaultCliTranslator(
  key: CliMessageKey,
  params?: ErrorParams,
): string {
  if (params === undefined) {
    return key;
  }
  const entries = Object.entries(params).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (entries.length === 0) {
    return key;
  }
  const rendered = entries.map(([k, v]) => `${k}=${String(v)}`).join(", ");
  return `${key} (${rendered})`;
}

export interface CliErrorEnvelope {
  readonly error: ApiError & {
    readonly messageKey: ErrorMessageI18nKey;
    readonly message: string;
    readonly aiHintKey: AiHintI18nKey;
    readonly aiHintText: string;
    readonly detailKey?: CliDetailKey;
    readonly detail?: string;
  };
}

export interface CliFailure {
  readonly exitCode: CliExitCode;
  readonly envelope: CliErrorEnvelope;
}

export interface BuildCliFailureOptions {
  readonly code: ErrorCode;
  readonly params: ErrorParams;
  readonly retryable: boolean;
  readonly aiHint: AiHintCode;
  readonly detailKey?: CliDetailKey;
  readonly translator?: CliTranslator;
}

export function buildCliFailure(options: BuildCliFailureOptions): CliFailure {
  const translate = options.translator ?? defaultCliTranslator;
  const messageKey = ERROR_MESSAGE_I18N_KEYS[options.code];
  const aiHintKey = AI_HINT_I18N_KEYS[options.aiHint];
  return {
    exitCode: mapErrorCodeToExitCode(options.code),
    envelope: {
      error: {
        code: options.code,
        messageKey,
        message: translate(messageKey, options.params),
        params: options.params,
        retryable: options.retryable,
        aiHint: options.aiHint,
        aiHintKey,
        aiHintText: translate(aiHintKey, options.params),
        ...(options.detailKey !== undefined
          ? {
              detailKey: options.detailKey,
              detail: translate(options.detailKey, options.params),
            }
          : {}),
      },
    },
  };
}
