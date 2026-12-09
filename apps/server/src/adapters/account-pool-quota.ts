import { execFile } from "node:child_process";
import type { ProviderQuotaPool, QuotaProbeErrorCode, QuotaProvider } from "@orca-board/contract";
import {
  buildQuotaProbeFailurePool,
  parseProviderQuotaJson,
} from "./account-pool-quota-parsers.ts";
import {
  expandLaunchCommandTemplate,
  resolveQuotaPoolKindForModel,
  selectBestAccountSlot,
} from "./account-pool-quota-selector.ts";
import {
  RemoteExecCommandDeniedError,
  assertRemoteExecCommandAllowed,
} from "./herdr-actions.ts";
import type { HerdrClientPort } from "./herdr-types.ts";

export {
  expandLaunchCommandTemplate,
  parseProviderQuotaJson,
  resolveQuotaPoolKindForModel,
  selectBestAccountSlot,
};

const DEFAULT_QUOTA_PROBE_TIMEOUT_MS = 10_000;
const MAX_QUOTA_STDOUT_BYTES = 1024 * 1024;

interface QuotaCommandExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly timedOut: boolean;
  readonly notFound: boolean;
}

export type LocalQuotaCommandRunner = (
  argv: readonly string[],
  timeoutMs: number,
) => Promise<QuotaCommandExecResult>;

interface AccountPoolQuotaProbeTarget {
  readonly machineName: string | null;
  readonly machineCode?: string;
}

export interface AccountPoolQuotaPort {
  queryProviderQuota(params: {
    readonly provider: QuotaProvider;
    readonly quotaCommand: readonly string[] | null;
    readonly target: AccountPoolQuotaProbeTarget;
    readonly blacklistedSlots: ReadonlySet<number>;
    readonly refresh?: boolean;
  }): Promise<ProviderQuotaPool>;
}

function classifyExecFailure(err: unknown): QuotaCommandExecResult {
  const rec = typeof err === "object" && err !== null ? err : null;
  const codeVal = rec !== null && "code" in rec ? rec.code : undefined;
  const killed = rec !== null && "killed" in rec && rec.killed === true;
  const signal = rec !== null && "signal" in rec ? rec.signal : undefined;
  if (codeVal === "ENOENT") {
    return { code: null, stdout: "", timedOut: false, notFound: true };
  }
  if (killed || signal === "SIGTERM" || codeVal === "ETIMEDOUT") {
    return { code: null, stdout: "", timedOut: true, notFound: false };
  }
  const numericCode = typeof codeVal === "number" ? codeVal : 1;
  return { code: numericCode, stdout: "", timedOut: false, notFound: false };
}

function defaultLocalQuotaRunner(
  argv: readonly string[],
  timeoutMs: number,
): Promise<QuotaCommandExecResult> {
  const [bin, ...args] = argv;
  if (bin === undefined) {
    return Promise.resolve({ code: 1, stdout: "", timedOut: false, notFound: true });
  }
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: MAX_QUOTA_STDOUT_BYTES,
        windowsHide: true,
      },
      (err, stdout) => {
        if (err === null) {
          resolve({ code: 0, stdout, timedOut: false, notFound: false });
          return;
        }
        resolve(classifyExecFailure(err));
      },
    );
  });
}

function appendRefreshFlag(
  provider: QuotaProvider,
  argv: readonly string[],
  refresh: boolean,
): readonly string[] {
  if (!refresh || provider !== "agy") return argv;
  if (argv.includes("--refresh")) return argv;
  return [...argv, "--refresh"];
}

function classifyCommandOutcomeError(res: QuotaCommandExecResult): QuotaProbeErrorCode {
  if (res.notFound) return "command_not_found";
  if (res.timedOut) return "timeout";
  return "command_failed";
}

function assertQuotaCommandSafe(argv: readonly string[]): boolean {
  try {
    assertRemoteExecCommandAllowed(argv);
    return true;
  } catch (err: unknown) {
    if (err instanceof RemoteExecCommandDeniedError) {
      return false;
    }
    throw err;
  }
}

export interface CreateAccountPoolQuotaAdapterOptions {
  readonly herdrClient?: HerdrClientPort;
  readonly localRunner?: LocalQuotaCommandRunner;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

async function runQuotaProbeCommand(params: {
  readonly effectiveArgv: readonly string[];
  readonly target: AccountPoolQuotaProbeTarget;
  readonly herdrClient: HerdrClientPort | undefined;
  readonly localRunner: LocalQuotaCommandRunner;
  readonly timeoutMs: number;
}): Promise<QuotaCommandExecResult> {
  try {
    if (params.target.machineName !== null && params.herdrClient !== undefined) {
      const remoteRes = await params.herdrClient.execOnMachine({
        machineName: params.target.machineName,
        ...(params.target.machineCode !== undefined
          ? { machineCode: params.target.machineCode }
          : {}),
        argv: params.effectiveArgv,
        timeoutSeconds: Math.max(1, Math.ceil(params.timeoutMs / 1000)),
      });
      return {
        code: remoteRes.code ?? null,
        stdout: remoteRes.stdout.toString("utf8"),
        timedOut: remoteRes.timed_out,
        notFound: remoteRes.code === 127,
      };
    }
    return await params.localRunner(params.effectiveArgv, params.timeoutMs);
  } catch (err: unknown) {
    const isTimeout = err instanceof Error && /timeout|timed\s*out/iu.test(err.message);
    return { code: 1, stdout: "", timedOut: isTimeout, notFound: false };
  }
}

export function createAccountPoolQuotaAdapter(
  options: CreateAccountPoolQuotaAdapterOptions = {},
): AccountPoolQuotaPort {
  const localRunner = options.localRunner ?? defaultLocalQuotaRunner;
  const timeoutMs = options.timeoutMs ?? DEFAULT_QUOTA_PROBE_TIMEOUT_MS;
  const now = options.now ?? (() => new Date());

  return {
    async queryProviderQuota(params): Promise<ProviderQuotaPool> {
      if (params.quotaCommand === null || params.quotaCommand.length === 0) {
        return buildQuotaProbeFailurePool(params.provider, false, null, null);
      }
      const checkedAtIso = now().toISOString();
      const effectiveArgv = appendRefreshFlag(
        params.provider,
        params.quotaCommand,
        params.refresh === true,
      );
      if (!assertQuotaCommandSafe(effectiveArgv)) {
        return buildQuotaProbeFailurePool(params.provider, true, checkedAtIso, "command_failed");
      }

      const execRes = await runQuotaProbeCommand({
        effectiveArgv,
        target: params.target,
        herdrClient: options.herdrClient,
        localRunner,
        timeoutMs,
      });

      if (execRes.code !== 0 || execRes.timedOut || execRes.notFound) {
        return buildQuotaProbeFailurePool(
          params.provider,
          true,
          checkedAtIso,
          classifyCommandOutcomeError(execRes),
        );
      }
      return parseProviderQuotaJson({
        provider: params.provider,
        rawStdout: execRes.stdout,
        checkedAtIso,
        blacklistedSlots: params.blacklistedSlots,
      });
    },
  };
}
