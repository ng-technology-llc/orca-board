import { spawn } from "node:child_process";
import {
  CreateOneTimeCodeOutputSchema,
  type AnyContractRouter,
  type BearerToken,
} from "@orca-board/contract";
import {
  formatBuiltinCommandHelp,
  parseStrictStringFlags,
} from "./arg-router.ts";
import { callContractProcedure, type CliFetchFn } from "./client.ts";
import { isInsideHerdrTerminal } from "./credentials.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  defaultCliTranslator,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";

export interface BrowserOpenOutcome {
  readonly opened: boolean;
  readonly reason?: string;
}

export type BrowserOpener = (url: string) => Promise<BrowserOpenOutcome>;

export interface OpenCommandOutput {
  readonly url: string;
  readonly expiresAt: string;
  readonly ttlSeconds: number;
  readonly opened: boolean;
  readonly warningKey?: typeof CLI_DETAIL_I18N_KEYS.BROWSER_OPEN_FAILED;
}

export type OpenCommandArgsResult =
  | { readonly ok: true; readonly help: true }
  | {
      readonly ok: true;
      readonly help: false;
      readonly urlOverride?: string;
      readonly orcaHomeOverride?: string;
    }
  | { readonly ok: false; readonly failure: CliFailure };

export function parseOpenCommandArgs(
  args: readonly string[],
  translator?: CliTranslator,
): OpenCommandArgsResult {
  const parsed = parseStrictStringFlags(args, ["url", "orca-home"], translator);
  if (!parsed.ok || parsed.help) {
    return parsed;
  }
  const urlOverride = parsed.values["url"];
  const orcaHomeOverride = parsed.values["orca-home"];
  return {
    ok: true,
    help: false,
    ...(urlOverride !== undefined ? { urlOverride } : {}),
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
  };
}

export function formatOpenHelp(
  contractVersion: string,
  translator: CliTranslator = defaultCliTranslator,
): string {
  return formatBuiltinCommandHelp(
    "open",
    CLI_DETAIL_I18N_KEYS.COMMAND_OPEN_SUMMARY,
    [
      `  --url <url>        ${translator(CLI_DETAIL_I18N_KEYS.OPTION_URL)}`,
      `  --orca-home <dir>  ${translator(CLI_DETAIL_I18N_KEYS.OPTION_ORCA_HOME)}`,
    ],
    contractVersion,
    translator,
  );
}

export function buildBoardOpenUrl(baseUrl: string, oneTimeCode: string): string {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  return `${normalizedBase}/#code=${encodeURIComponent(oneTimeCode)}`;
}

export function resolveBrowserCommand(
  platform: NodeJS.Platform,
  url: string,
): { readonly command: string; readonly args: readonly string[] } {
  if (platform === "darwin") {
    return { command: "open", args: [url] };
  }
  if (platform === "win32") {
    return { command: "cmd", args: ["/c", "start", "", url] };
  }
  return { command: "xdg-open", args: [url] };
}

export function createDefaultBrowserOpener(
  platform: NodeJS.Platform = process.platform,
): BrowserOpener {
  return (url: string) =>
    new Promise<BrowserOpenOutcome>((resolvePromise) => {
      const spec = resolveBrowserCommand(platform, url);
      const child = spawn(spec.command, [...spec.args], {
        stdio: "ignore",
        detached: true,
      });
      child.once("error", (err: Error) => {
        resolvePromise({ opened: false, reason: err.message });
      });
      child.once("spawn", () => {
        child.unref();
        resolvePromise({ opened: true });
      });
    });
}

export function checkOpenTerminalGuard(
  env: Readonly<Record<string, string | undefined>>,
  translator?: CliTranslator,
): CliFailure | null {
  if (!isInsideHerdrTerminal(env)) {
    return null;
  }
  return buildCliFailure({
    code: "FORBIDDEN",
    params: { identity: "standalone_agent", procedure: "orca.open" },
    retryable: false,
    aiHint: "request_owner_action",
    detailKey: CLI_DETAIL_I18N_KEYS.OPEN_DISALLOWED_IN_TERMINAL,
    ...(translator !== undefined ? { translator } : {}),
  });
}

export interface ExecuteOpenCommandOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly router: AnyContractRouter;
  readonly baseUrl: string;
  readonly apiBaseUrl: string;
  readonly token: BearerToken;
  readonly contractVersion?: string;
  readonly fetchImpl?: CliFetchFn;
  readonly openBrowser: BrowserOpener;
  readonly translator?: CliTranslator;
}

export async function executeOpenCommand(
  options: ExecuteOpenCommandOptions,
): Promise<
  | { readonly ok: true; readonly output: OpenCommandOutput }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  if (options.env !== undefined) {
    const blocked = checkOpenTerminalGuard(options.env, options.translator);
    if (blocked !== null) {
      return { ok: false, failure: blocked };
    }
  }

  const rpcResult = await callContractProcedure(
    {
      router: options.router,
      apiBaseUrl: options.apiBaseUrl,
      token: options.token,
      ...(options.contractVersion !== undefined
        ? { contractVersion: options.contractVersion }
        : {}),
      ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.translator !== undefined ? { translator: options.translator } : {}),
    },
    ["auth", "createOneTimeCode"],
    undefined,
  );
  if (!rpcResult.ok) {
    return rpcResult;
  }

  const parsed = CreateOneTimeCodeOutputSchema.safeParse(rpcResult.data);
  if (!parsed.success) {
    return {
      ok: false,
      failure: buildCliFailure({
        code: "INTERNAL_ERROR",
        params: {},
        retryable: false,
        aiHint: "report_internal_error",
        ...(options.translator !== undefined
          ? { translator: options.translator }
          : {}),
      }),
    };
  }

  const url = buildBoardOpenUrl(options.baseUrl, parsed.data.code);
  const browserOutcome = await options.openBrowser(url);
  return {
    ok: true,
    output: {
      url,
      expiresAt: parsed.data.expiresAt,
      ttlSeconds: parsed.data.ttlSeconds,
      opened: browserOutcome.opened,
      ...(!browserOutcome.opened
        ? { warningKey: CLI_DETAIL_I18N_KEYS.BROWSER_OPEN_FAILED }
        : {}),
    },
  };
}
