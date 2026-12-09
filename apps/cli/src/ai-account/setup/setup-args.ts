import { formatBuiltinCommandHelp, invalidOptionFailure } from "../../api-definition/arg-router.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  defaultCliTranslator,
  type CliFailure,
  type CliTranslator,
} from "../../shared/messages.ts";
import {
  isValidGithubNoreplyEmail,
  isValidLinuxUsername,
  isValidMachineName,
  isValidRemoteHost,
  parseHostFrontGateEndpoint,
  type HostFrontGateEndpoint,
} from "./shell-validation.ts";

export interface ParsedSetupOptions {
  readonly aiUser: string;
  readonly machineName: string;
  readonly ownerUser?: string;
  readonly outputDir?: string;
  readonly remoteHost?: string;
  readonly hostFrontGateEndpoints: readonly HostFrontGateEndpoint[];
  readonly allowTailscaleDns: boolean;
  readonly usePrivateRuntimeDir: boolean;
  readonly gitUserName?: string;
  readonly gitNoreplyEmail?: string;
  readonly connect: boolean;
  readonly check: boolean;
  readonly hcBin: string;
  readonly hcSession?: string;
  readonly urlOverride?: string;
  readonly orcaHomeOverride?: string;
}

export type SetupCommandArgsResult =
  | { readonly ok: true; readonly help: true }
  | { readonly ok: true; readonly help: false; readonly options: ParsedSetupOptions }
  | { readonly ok: false; readonly failure: CliFailure };

interface MutableSetupArgs {
  aiUser: string;
  machineName?: string;
  ownerUser?: string;
  outputDir?: string;
  remoteHost?: string;
  readonly endpoints: HostFrontGateEndpoint[];
  allowTailscaleDns: boolean;
  usePrivateRuntimeDir: boolean;
  gitUserName?: string;
  gitNoreplyEmail?: string;
  connect: boolean;
  check: boolean;
  hcBin: string;
  hcSession?: string;
  urlOverride?: string;
  orcaHomeOverride?: string;
}

const BOOL_FLAGS = new Set(["--connect", "--check", "--allow-tailscale-dns", "--private-runtime-dir"]);
const VALUE_FLAGS = new Set([
  "--ai-user", "--machine-name", "--owner-user", "--output-dir", "--remote-host",
  "--host-front-gate", "--git-name", "--git-email", "--hc-bin", "--hc-session", "--url", "--orca-home",
]);

function applyIdentityValueFlag(
  flag: string,
  val: string,
  state: MutableSetupArgs,
  translator?: CliTranslator,
): CliFailure | null {
  if (flag === "--ai-user") {
    if (!isValidLinuxUsername(val)) return invalidOptionFailure("ai-user", "invalid_username", translator);
    state.aiUser = val;
    return null;
  }
  if (flag === "--owner-user") {
    if (!isValidLinuxUsername(val)) return invalidOptionFailure("owner-user", "invalid_username", translator);
    state.ownerUser = val;
    return null;
  }
  if (flag === "--machine-name") {
    if (!isValidMachineName(val)) return invalidOptionFailure("machine-name", "invalid_machine_name", translator);
    state.machineName = val;
    return null;
  }
  if (flag === "--git-email") {
    if (!isValidGithubNoreplyEmail(val)) return invalidOptionFailure("git-email", "invalid_noreply_email", translator);
    state.gitNoreplyEmail = val;
    return null;
  }
  if (flag === "--git-name") { state.gitUserName = val; return null; }
  return null;
}

function applySetupValueFlag(
  flag: string,
  val: string,
  state: MutableSetupArgs,
  translator?: CliTranslator,
): CliFailure | null {
  if (flag === "--ai-user" || flag === "--owner-user" || flag === "--machine-name" || flag === "--git-email" || flag === "--git-name") {
    return applyIdentityValueFlag(flag, val, state, translator);
  }
  if (flag === "--remote-host") {
    if (!isValidRemoteHost(val)) return invalidOptionFailure("remote-host", "invalid_remote_host", translator);
    state.remoteHost = val;
    return null;
  }
  if (flag === "--host-front-gate") {
    const ep = parseHostFrontGateEndpoint(val);
    if (ep === null) return invalidOptionFailure("host-front-gate", "invalid_host_endpoint", translator);
    state.endpoints.push(ep);
    return null;
  }
  if (flag === "--output-dir") state.outputDir = val;
  else if (flag === "--hc-bin") state.hcBin = val;
  else if (flag === "--hc-session") state.hcSession = val;
  else if (flag === "--url") state.urlOverride = val;
  else if (flag === "--orca-home") state.orcaHomeOverride = val;
  return null;
}

function applySetupBoolFlag(flag: string, state: MutableSetupArgs): void {
  if (flag === "--connect") state.connect = true;
  else if (flag === "--check") state.check = true;
  else if (flag === "--allow-tailscale-dns") state.allowTailscaleDns = true;
  else if (flag === "--private-runtime-dir") state.usePrivateRuntimeDir = true;
}

function buildParsedSetupOptions(state: MutableSetupArgs): ParsedSetupOptions {
  return {
    aiUser: state.aiUser,
    machineName: state.machineName ?? state.aiUser,
    ...(state.ownerUser !== undefined ? { ownerUser: state.ownerUser } : {}),
    ...(state.outputDir !== undefined ? { outputDir: state.outputDir } : {}),
    ...(state.remoteHost !== undefined ? { remoteHost: state.remoteHost } : {}),
    hostFrontGateEndpoints: state.endpoints,
    allowTailscaleDns: state.allowTailscaleDns,
    usePrivateRuntimeDir: state.usePrivateRuntimeDir,
    ...(state.gitUserName !== undefined ? { gitUserName: state.gitUserName } : {}),
    ...(state.gitNoreplyEmail !== undefined ? { gitNoreplyEmail: state.gitNoreplyEmail } : {}),
    connect: state.connect,
    check: state.check,
    hcBin: state.hcBin,
    ...(state.hcSession !== undefined ? { hcSession: state.hcSession } : {}),
    ...(state.urlOverride !== undefined ? { urlOverride: state.urlOverride } : {}),
    ...(state.orcaHomeOverride !== undefined ? { orcaHomeOverride: state.orcaHomeOverride } : {}),
  };
}

export function parseSetupCommandArgs(
  args: readonly string[],
  translator?: CliTranslator,
): SetupCommandArgsResult {
  const state: MutableSetupArgs = {
    aiUser: "orca-ai", endpoints: [], allowTailscaleDns: false,
    usePrivateRuntimeDir: false, connect: false, check: false, hcBin: "hc",
  };
  let idx = 0;
  while (idx < args.length) {
    const token = args[idx] ?? "";
    if (token === "-h" || token === "--help" || token === "help") return { ok: true, help: true };
    if (BOOL_FLAGS.has(token)) { applySetupBoolFlag(token, state); idx += 1; continue; }
    if (!VALUE_FLAGS.has(token)) return { ok: false, failure: invalidOptionFailure(token, "unknown_option", translator) };
    const val = args[idx + 1];
    if (val === undefined || val.length === 0 || val.startsWith("-")) {
      return { ok: false, failure: invalidOptionFailure(token.slice(2), "missing_value", translator) };
    }
    const err = applySetupValueFlag(token, val, state, translator);
    if (err !== null) return { ok: false, failure: err };
    idx += 2;
  }
  return { ok: true, help: false, options: buildParsedSetupOptions(state) };
}

export function formatSetupHelp(
  contractVersion: string,
  translator: CliTranslator = defaultCliTranslator,
): string {
  return formatBuiltinCommandHelp(
    "setup [options]",
    CLI_DETAIL_I18N_KEYS.COMMAND_SETUP_SUMMARY,
    [
      `  --ai-user <name>           ${translator(CLI_DETAIL_I18N_KEYS.OPTION_SETUP_AI_USER)}`,
      `  --machine-name <name>      ${translator(CLI_DETAIL_I18N_KEYS.OPTION_SETUP_MACHINE_NAME)}`,
      `  --output-dir <dir>         ${translator(CLI_DETAIL_I18N_KEYS.OPTION_SETUP_OUTPUT_DIR)}`,
      `  --remote-host <host>       ${translator(CLI_DETAIL_I18N_KEYS.OPTION_SETUP_REMOTE_HOST)}`,
      `  --host-front-gate <ip:p>   ${translator(CLI_DETAIL_I18N_KEYS.OPTION_SETUP_HOST_FRONT_GATE)}`,
      `  --connect                  ${translator(CLI_DETAIL_I18N_KEYS.OPTION_SETUP_CONNECT)}`,
      `  --check                    ${translator(CLI_DETAIL_I18N_KEYS.OPTION_SETUP_CHECK)}`,
      `  --url <url>                ${translator(CLI_DETAIL_I18N_KEYS.OPTION_URL)}`,
      `  --orca-home <dir>          ${translator(CLI_DETAIL_I18N_KEYS.OPTION_ORCA_HOME)}`,
    ],
    contractVersion,
    translator,
  );
}
