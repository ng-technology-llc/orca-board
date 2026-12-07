import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatBuiltinCommandHelp,
  parseStrictStringFlags,
} from "./arg-router.ts";
import type { ResolvedCliConfig } from "./config.ts";
import { isInsideHerdrTerminal } from "./credentials.ts";
import { CLI_EXIT_CODES, type CliExitCode } from "./exit-codes.ts";
import { defaultFileExists } from "./fs-defaults.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  defaultCliTranslator,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";

export interface ServerLaunchSpec {
  readonly entryPath: string;
  readonly host: string;
  readonly port: number;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export type ServerLauncher = (spec: ServerLaunchSpec) => Promise<number>;

export type ServeCommandArgsResult =
  | { readonly ok: true; readonly help: true }
  | {
      readonly ok: true;
      readonly help: false;
      readonly hostOverride?: string;
      readonly portOverride?: string;
      readonly orcaHomeOverride?: string;
    }
  | { readonly ok: false; readonly failure: CliFailure };

export function parseServeCommandArgs(
  args: readonly string[],
  translator?: CliTranslator,
): ServeCommandArgsResult {
  const parsed = parseStrictStringFlags(
    args,
    ["host", "port", "orca-home"],
    translator,
  );
  if (!parsed.ok || parsed.help) {
    return parsed;
  }
  const hostOverride = parsed.values["host"];
  const portOverride = parsed.values["port"];
  const orcaHomeOverride = parsed.values["orca-home"];
  return {
    ok: true,
    help: false,
    ...(hostOverride !== undefined ? { hostOverride } : {}),
    ...(portOverride !== undefined ? { portOverride } : {}),
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
  };
}

export function formatServeHelp(
  contractVersion: string,
  translator: CliTranslator = defaultCliTranslator,
): string {
  return formatBuiltinCommandHelp(
    "serve",
    CLI_DETAIL_I18N_KEYS.COMMAND_SERVE_SUMMARY,
    [
      "  --host <host>      Listen host (default: 127.0.0.1, env: ORCA_HOST)",
      "  --port <port>      Listen port (default: 47130, env: ORCA_PORT)",
      "  --orca-home <dir>  Isolate paths and port (env: ORCA_HOME)",
    ],
    contractVersion,
    translator,
  );
}

export async function resolveServerEntryPath(
  env: Readonly<Record<string, string | undefined>>,
  fileExists: (filePath: string) => Promise<boolean> = defaultFileExists,
): Promise<string | null> {
  const explicit = env["ORCA_SERVER_ENTRY"]?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    const resolved = resolve(explicit);
    return (await fileExists(resolved)) ? resolved : null;
  }
  const cliDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(cliDir, "../../server/dist/index.js"),
    resolve(cliDir, "../../server/src/index.ts"),
  ];
  for (const candidate of candidates) {
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function createDefaultServerLauncher(): ServerLauncher {
  return (spec: ServerLaunchSpec) =>
    new Promise<number>((resolvePromise, rejectPromise) => {
      const child = spawn(process.execPath, [spec.entryPath], {
        stdio: "inherit",
        env: { ...spec.env },
      });
      const forwardSigint = (): void => {
        child.kill("SIGINT");
      };
      const forwardSigterm = (): void => {
        child.kill("SIGTERM");
      };
      process.on("SIGINT", forwardSigint);
      process.on("SIGTERM", forwardSigterm);
      const cleanup = (): void => {
        process.off("SIGINT", forwardSigint);
        process.off("SIGTERM", forwardSigterm);
      };
      child.once("error", (err: Error) => {
        cleanup();
        rejectPromise(err);
      });
      child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup();
        if (signal !== null) {
          resolvePromise(128);
        } else {
          resolvePromise(code ?? 0);
        }
      });
    });
}

function normalizeServerExitCode(code: number): CliExitCode {
  if (code === 0) return CLI_EXIT_CODES.OK;
  if (code === 2) return CLI_EXIT_CODES.USAGE;
  if (code === 3) return CLI_EXIT_CODES.AUTH;
  if (code === 4) return CLI_EXIT_CODES.VERSION_MISMATCH;
  if (code === 5) return CLI_EXIT_CODES.BACKEND_UNAVAILABLE;
  if (code === 6) return CLI_EXIT_CODES.BACKEND_ERROR;
  return CLI_EXIT_CODES.ERROR;
}

export interface ExecuteServeCommandOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly config: ResolvedCliConfig;
  readonly orcaHomeOverride?: string;
  readonly fileExists?: (filePath: string) => Promise<boolean>;
  readonly launchServer: ServerLauncher;
  readonly translator?: CliTranslator;
}

function buildServeLaunchEnv(
  options: ExecuteServeCommandOptions,
): Readonly<Record<string, string | undefined>> {
  const apiPrefix =
    options.config.apiPrefix.length > 0 ? options.config.apiPrefix : "/";
  return {
    ...options.env,
    ORCA_HOST: options.config.host,
    ORCA_PORT: String(options.config.port),
    ORCA_API_PREFIX: apiPrefix,
    ...(options.orcaHomeOverride !== undefined
      ? { ORCA_HOME: options.orcaHomeOverride }
      : {}),
  };
}

export async function executeServeCommand(
  options: ExecuteServeCommandOptions,
): Promise<
  | { readonly ok: true; readonly exitCode: CliExitCode }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  const translatorOpt =
    options.translator !== undefined ? { translator: options.translator } : {};
  if (isInsideHerdrTerminal(options.env)) {
    return {
      ok: false,
      failure: buildCliFailure({
        code: "FORBIDDEN",
        params: { identity: "standalone_agent", procedure: "orca.serve" },
        retryable: false,
        aiHint: "request_owner_action",
        detailKey: CLI_DETAIL_I18N_KEYS.SERVE_DISALLOWED_IN_TERMINAL,
        ...translatorOpt,
      }),
    };
  }

  const entryPath = await resolveServerEntryPath(
    options.env,
    options.fileExists ?? defaultFileExists,
  );
  if (entryPath === null) {
    return {
      ok: false,
      failure: buildCliFailure({
        code: "BACKEND_UNAVAILABLE",
        params: { startCommand: "orca serve" },
        retryable: false,
        aiHint: "report_internal_error",
        detailKey: CLI_DETAIL_I18N_KEYS.SERVER_ENTRY_NOT_FOUND,
        ...translatorOpt,
      }),
    };
  }

  try {
    const rawCode = await options.launchServer({
      entryPath,
      host: options.config.host,
      port: options.config.port,
      env: buildServeLaunchEnv(options),
    });
    return { ok: true, exitCode: normalizeServerExitCode(rawCode) };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      failure: buildCliFailure({
        code: "BACKEND_UNAVAILABLE",
        params: { startCommand: "orca serve", reason },
        retryable: false,
        aiHint: "report_internal_error",
        ...translatorOpt,
      }),
    };
  }
}
