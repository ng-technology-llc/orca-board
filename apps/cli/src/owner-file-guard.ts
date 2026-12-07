import { basename, resolve } from "node:path";
import {
  defaultRealPathOutcome,
  defaultStatFileOutcome,
  resolveSystemHomeDir,
  type FileIdentity,
  type RealPathOutcome,
  type StatFileOutcome,
} from "./fs-defaults.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";
import {
  OWNER_CREDENTIAL_FILE_NAME,
  collectCandidateOwnerCredentialPaths,
  type CliPaths,
} from "./paths.ts";

const HERDR_TERMINAL_ENV_VARS = [
  "HC_TERMINAL_ID",
  "HC_TERMINAL_SOCKET",
  "HC_SCOPE",
] as const;

export function isInsideHerdrTerminal(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return HERDR_TERMINAL_ENV_VARS.some((key) => {
    const value = env[key];
    return value !== undefined && value.length > 0;
  });
}

export type OwnerOverlapResult =
  | { readonly kind: "safe" }
  | { readonly kind: "blocked_owner" }
  | { readonly kind: "missing" }
  | { readonly kind: "fs_error"; readonly code: string };

function sameFileIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino);
}

async function matchesAnyOwnerFile(
  candidateRealPath: string,
  candidateIdentity: FileIdentity,
  candidateOwners: readonly string[],
  resolveRealPathOutcome: (filePath: string) => Promise<RealPathOutcome>,
  statFileOutcome: (filePath: string) => Promise<StatFileOutcome>,
): Promise<boolean> {
  for (const ownerPath of candidateOwners) {
    const ownerReal = await resolveRealPathOutcome(ownerPath);
    if (ownerReal.ok && ownerReal.path === candidateRealPath) {
      return true;
    }
    const ownerStat = await statFileOutcome(ownerPath);
    if (ownerStat.ok && sameFileIdentity(ownerStat.identity, candidateIdentity)) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies that `targetPath` (via normalized path, basename, realpath, and
 * inode `(dev, ino)` identity) does not point to or hardlink any candidate
 * owner credential file before opening it for reading.
 */
export async function inspectPathAgainstOwnerFiles(params: {
  readonly targetPath: string;
  readonly candidateOwners: readonly string[];
  readonly resolveRealPathOutcome: (filePath: string) => Promise<RealPathOutcome>;
  readonly statFileOutcome: (filePath: string) => Promise<StatFileOutcome>;
}): Promise<OwnerOverlapResult> {
  const normalized = resolve(params.targetPath);
  if (
    basename(normalized) === OWNER_CREDENTIAL_FILE_NAME ||
    params.candidateOwners.includes(normalized)
  ) {
    return { kind: "blocked_owner" };
  }
  const real = await params.resolveRealPathOutcome(normalized);
  if (!real.ok) {
    return real.kind === "not_found"
      ? { kind: "missing" }
      : { kind: "fs_error", code: real.code };
  }
  if (basename(real.path) === OWNER_CREDENTIAL_FILE_NAME) {
    return { kind: "blocked_owner" };
  }
  const st = await params.statFileOutcome(real.path);
  if (!st.ok) {
    return st.kind === "not_found"
      ? { kind: "missing" }
      : { kind: "fs_error", code: st.code };
  }
  if (!st.isFile) {
    return { kind: "fs_error", code: "EISDIR" };
  }
  const overlaps = await matchesAnyOwnerFile(
    real.path,
    st.identity,
    params.candidateOwners,
    params.resolveRealPathOutcome,
    params.statFileOutcome,
  );
  return overlaps ? { kind: "blocked_owner" } : { kind: "safe" };
}

export async function guardConfigFileInTerminal(params: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly paths: CliPaths;
  readonly realHomeDir?: string;
  readonly orcaHomeOverride?: string;
  readonly resolveRealPathOutcome?: (filePath: string) => Promise<RealPathOutcome>;
  readonly statFileOutcome?: (filePath: string) => Promise<StatFileOutcome>;
  readonly translator?: CliTranslator;
}): Promise<
  | { readonly kind: "proceed" }
  | { readonly kind: "missing" }
  | { readonly kind: "failure"; readonly failure: CliFailure }
> {
  if (!isInsideHerdrTerminal(params.env)) {
    return { kind: "proceed" };
  }
  const candidateOwners = collectCandidateOwnerCredentialPaths({
    env: params.env,
    realHomeDir: params.realHomeDir ?? resolveSystemHomeDir(),
    resolvedOwnerPath: params.paths.ownerTokenPath,
    ...(params.orcaHomeOverride !== undefined
      ? { orcaHomeOverride: params.orcaHomeOverride }
      : {}),
  });
  const overlap = await inspectPathAgainstOwnerFiles({
    targetPath: params.paths.configFilePath,
    candidateOwners,
    resolveRealPathOutcome:
      params.resolveRealPathOutcome ?? defaultRealPathOutcome,
    statFileOutcome: params.statFileOutcome ?? defaultStatFileOutcome,
  });
  if (overlap.kind === "blocked_owner") {
    return {
      kind: "failure",
      failure: buildCliFailure({
        code: "UNAUTHORIZED",
        params: {},
        retryable: false,
        aiHint: "check_credentials",
        detailKey: CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_OWNER_FILE_BLOCKED,
        ...(params.translator !== undefined ? { translator: params.translator } : {}),
      }),
    };
  }
  if (overlap.kind === "missing") return { kind: "missing" };
  if (overlap.kind === "fs_error") {
    return {
      kind: "failure",
      failure: buildCliFailure({
        code: "INVALID_INPUT",
        params: { fsErrorCode: overlap.code },
        retryable: false,
        aiHint: "fix_input",
        detailKey: CLI_DETAIL_I18N_KEYS.CONFIG_UNREADABLE,
        ...(params.translator !== undefined ? { translator: params.translator } : {}),
      }),
    };
  }
  return { kind: "proceed" };
}
