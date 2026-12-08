import { userInfo } from "node:os";
import { join } from "node:path";
import {
  IsolationStatusOutputSchema,
  segment6Contract,
  type BearerToken,
  type IsolationStatusOutput,
} from "@orca-board/contract";
import { invalidOptionFailure } from "../arg-router.ts";
import { callParsedContractProcedure, type CliFetchFn } from "../client.ts";
import type { ResolvedCliConfig } from "../config.ts";
import { isInsideHerdrTerminal } from "../credentials.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  type CliFailure,
  type CliTranslator,
} from "../messages.ts";
import type { ServicePlatformAdapter } from "../service-platform.ts";
import {
  renderLinuxAdminSetupScript,
  renderLinuxAdminUndoScript,
} from "./admin-scripts.ts";
import {
  formatSetupHelp,
  parseSetupCommandArgs,
  type ParsedSetupOptions,
  type SetupCommandArgsResult,
} from "./setup-args.ts";
import { isValidLinuxUsername } from "./shell-validation.ts";
import {
  buildHardenedHerdrViaCommand,
  buildHcMachineAddArgv,
  renderAiAccountProvisionScript,
} from "./via-command.ts";

export {
  formatSetupHelp,
  parseSetupCommandArgs,
  type ParsedSetupOptions,
  type SetupCommandArgsResult,
};

export interface SetupCommandOutput {
  readonly platform: "linux";
  readonly aiUser: string;
  readonly ownerUser: string;
  readonly machineName: string;
  readonly setupScriptPath: string;
  readonly undoScriptPath: string;
  readonly provisionScriptPath: string;
  readonly herdrViaCommand: string;
  readonly herdrAddCommand: readonly string[];
  readonly connected: boolean;
  readonly isolationStatus: IsolationStatusOutput | null;
}

export interface ExecuteSetupCommandOptions {
  readonly options: ParsedSetupOptions;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly config: ResolvedCliConfig;
  readonly adapter: ServicePlatformAdapter;
  readonly token?: BearerToken;
  readonly contractVersion?: string;
  readonly fetchImpl?: CliFetchFn;
  readonly translator?: CliTranslator;
}

export function checkSetupTerminalGuard(
  env: Readonly<Record<string, string | undefined>>,
  translator?: CliTranslator,
): CliFailure | null {
  if (!isInsideHerdrTerminal(env)) return null;
  return buildCliFailure({
    code: "FORBIDDEN",
    params: { identity: "standalone_agent", procedure: "orca.setup" },
    retryable: false,
    aiHint: "request_owner_action",
    detailKey: CLI_DETAIL_I18N_KEYS.SETUP_DISALLOWED_IN_TERMINAL,
    ...(translator !== undefined ? { translator } : {}),
  });
}

function resolveOwnerUsername(
  explicit: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string {
  if (explicit !== undefined) return explicit;
  const fromEnv = env["USER"]?.trim();
  if (fromEnv !== undefined && isValidLinuxUsername(fromEnv)) return fromEnv;
  try {
    const info = userInfo();
    if (isValidLinuxUsername(info.username)) return info.username;
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err;
  }
  return "owner";
}

async function writeSetupScripts(params: {
  readonly adapter: ServicePlatformAdapter;
  readonly outDir: string;
  readonly opts: ParsedSetupOptions;
  readonly ownerUser: string;
  readonly config: ResolvedCliConfig;
}): Promise<{
  readonly setupScriptPath: string;
  readonly undoScriptPath: string;
  readonly provisionScriptPath: string;
}> {
  const setupScriptPath = join(params.outDir, "orca-ai-setup.sh");
  const undoScriptPath = join(params.outDir, "orca-ai-undo.sh");
  const provisionScriptPath = join(params.outDir, "orca-ai-provision.sh");
  await params.adapter.writeFileAtomic(
    setupScriptPath,
    renderLinuxAdminSetupScript({
      aiUser: params.opts.aiUser,
      ownerUser: params.ownerUser,
      backendPort: params.config.port,
      remoteHostFrontGateEndpoints: params.opts.hostFrontGateEndpoints,
      allowTailscaleDns: params.opts.allowTailscaleDns,
    }),
    0o700,
  );
  await params.adapter.writeFileAtomic(
    undoScriptPath,
    renderLinuxAdminUndoScript({ aiUser: params.opts.aiUser, ownerUser: params.ownerUser }),
    0o700,
  );
  await params.adapter.writeFileAtomic(
    provisionScriptPath,
    renderAiAccountProvisionScript({
      aiUser: params.opts.aiUser,
      orcaUrl: params.config.baseUrl,
      ...(params.opts.gitUserName !== undefined ? { gitUserName: params.opts.gitUserName } : {}),
      ...(params.opts.gitNoreplyEmail !== undefined ? { gitNoreplyEmail: params.opts.gitNoreplyEmail } : {}),
    }),
    0o700,
  );
  return { setupScriptPath, undoScriptPath, provisionScriptPath };
}

async function connectAndCheckIfRequested(params: {
  readonly exec: ExecuteSetupCommandOptions;
  readonly herdrAddArgv: readonly string[];
}): Promise<
  | { readonly ok: true; readonly connected: boolean; readonly isolationStatus: IsolationStatusOutput | null }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  const { exec, herdrAddArgv } = params;
  let connected = false;
  if (exec.options.connect) {
    const res = await exec.adapter.runCommand(exec.options.hcBin, herdrAddArgv, 15_000);
    if (res.exitCode !== 0 || res.timedOut || res.spawnErrorCode !== null) {
      const stderrDetail = res.stderr.trim();
      return {
        ok: false,
        failure: buildCliFailure({
          code: "BACKEND_UNAVAILABLE",
          params: { command: `${exec.options.hcBin} machine add`, detail: stderrDetail.length > 0 ? stderrDetail : "failed" },
          retryable: true,
          aiHint: "retry_with_backoff",
          detailKey: CLI_DETAIL_I18N_KEYS.SETUP_CONNECT_FAILED,
          ...(exec.translator !== undefined ? { translator: exec.translator } : {}),
        }),
      };
    }
    connected = true;
  }
  if (!exec.options.check || exec.token === undefined) {
    return { ok: true, connected, isolationStatus: null };
  }
  const checkRes = await callParsedContractProcedure(
    {
      router: segment6Contract,
      apiBaseUrl: exec.config.apiBaseUrl,
      token: exec.token,
      ...(exec.contractVersion !== undefined ? { contractVersion: exec.contractVersion } : {}),
      ...(exec.fetchImpl !== undefined ? { fetchImpl: exec.fetchImpl } : {}),
      ...(exec.translator !== undefined ? { translator: exec.translator } : {}),
    },
    ["isolation", "runCheck"],
    {},
    IsolationStatusOutputSchema,
  );
  if (!checkRes.ok) return checkRes;
  return { ok: true, connected, isolationStatus: checkRes.data };
}

export async function executeSetupCommand(
  params: ExecuteSetupCommandOptions,
): Promise<
  | { readonly ok: true; readonly output: SetupCommandOutput }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  const blocked = checkSetupTerminalGuard(params.env, params.translator);
  if (blocked !== null) return { ok: false, failure: blocked };
  if (params.adapter.platform !== "linux") {
    return {
      ok: false,
      failure: buildCliFailure({
        code: "INVALID_INPUT",
        params: { platform: params.adapter.platform },
        retryable: false,
        aiHint: "fix_input",
        detailKey: CLI_DETAIL_I18N_KEYS.SETUP_LINUX_ONLY,
        ...(params.translator !== undefined ? { translator: params.translator } : {}),
      }),
    };
  }
  const opts = params.options;
  const ownerUser = resolveOwnerUsername(opts.ownerUser, params.env);
  if (ownerUser === opts.aiUser) {
    return { ok: false, failure: invalidOptionFailure("ai-user", "must_differ_from_owner", params.translator) };
  }
  const outDir = opts.outputDir ?? join(params.config.paths.stateDir, "ai-account-setup");
  const written = await writeSetupScripts({ adapter: params.adapter, outDir, opts, ownerUser, config: params.config });
  const viaOpts = {
    aiUser: opts.aiUser,
    usePrivateRuntimeDir: opts.usePrivateRuntimeDir,
    ...(opts.remoteHost !== undefined ? { remoteHost: opts.remoteHost } : {}),
  };
  const herdrViaCommand = buildHardenedHerdrViaCommand(viaOpts);
  const herdrAddArgv = buildHcMachineAddArgv({
    ...viaOpts,
    machineName: opts.machineName,
    ...(opts.hcSession !== undefined ? { hcSession: opts.hcSession } : {}),
  });
  const stepRes = await connectAndCheckIfRequested({ exec: params, herdrAddArgv });
  if (!stepRes.ok) return stepRes;
  return {
    ok: true,
    output: {
      platform: "linux",
      aiUser: opts.aiUser,
      ownerUser,
      machineName: opts.machineName,
      ...written,
      herdrViaCommand,
      herdrAddCommand: [opts.hcBin, ...herdrAddArgv],
      connected: stepRes.connected,
      isolationStatus: stepRes.isolationStatus,
    },
  };
}
