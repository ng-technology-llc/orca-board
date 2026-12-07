import type { ErrorCode } from "@orca-board/contract";

/**
 * Coarse-grained CLI exit codes per ADR 0010.
 * Fine-grained machine error codes are emitted in structured stderr JSON.
 */
export const CLI_EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  AUTH: 3,
  VERSION_MISMATCH: 4,
  BACKEND_UNAVAILABLE: 5,
  BACKEND_ERROR: 6,
} as const;

export type CliExitCode = (typeof CLI_EXIT_CODES)[keyof typeof CLI_EXIT_CODES];

export function mapErrorCodeToExitCode(code: ErrorCode): CliExitCode {
  switch (code) {
    case "INVALID_INPUT":
      return CLI_EXIT_CODES.USAGE;
    case "UNAUTHORIZED":
    case "FORBIDDEN":
    case "INVALID_ONE_TIME_CODE":
      return CLI_EXIT_CODES.AUTH;
    case "CONTRACT_VERSION_MISMATCH":
      return CLI_EXIT_CODES.VERSION_MISMATCH;
    case "BACKEND_UNAVAILABLE":
      return CLI_EXIT_CODES.BACKEND_UNAVAILABLE;
    case "INTERNAL_ERROR":
      return CLI_EXIT_CODES.BACKEND_ERROR;
    case "AGENT_NOT_FOUND":
      return CLI_EXIT_CODES.ERROR;
  }
}
