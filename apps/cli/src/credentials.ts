import { basename, resolve } from "node:path";
import {
  BearerTokenSchema,
  RoleIdentitySchema,
  StandaloneAgentIdentitySchema,
  parseJson,
  type BearerToken,
} from "@orca-board/contract";
import { z } from "zod";
import {
  OWNER_CREDENTIAL_FILE_NAME,
  collectCandidateOwnerCredentialPaths,
  readNonEmptyEnv,
} from "./config.ts";
import {
  defaultReadFileOutcome,
  defaultRealPathOutcome,
  defaultStatFileOutcome,
  resolveSystemHomeDir,
  type FileIdentity,
  type ReadFileOutcome,
  type RealPathOutcome,
  type StatFileOutcome,
} from "./fs-defaults.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  type CliDetailKey,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";

export const OwnerCredentialFileSchema = z.strictObject({
  token: BearerTokenSchema,
});

export const RestrictedCredentialFileSchema = z.strictObject({
  token: BearerTokenSchema,
  identity: z.union([RoleIdentitySchema, StandaloneAgentIdentitySchema]),
});

export type CredentialSource = "env" | "token_file" | "owner_file";

export type CredentialResolutionResult =
  | {
      readonly ok: true;
      readonly token: BearerToken;
      readonly source: CredentialSource;
      readonly inHerdrTerminal: boolean;
    }
  | { readonly ok: false; readonly failure: CliFailure };

export interface ResolveCredentialOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly ownerTokenPath: string;
  readonly realHomeDir?: string;
  readonly orcaHomeOverride?: string;
  readonly readFileOutcome?: (filePath: string) => Promise<ReadFileOutcome>;
  readonly resolveRealPathOutcome?: (filePath: string) => Promise<RealPathOutcome>;
  readonly statFileOutcome?: (filePath: string) => Promise<StatFileOutcome>;
  readonly translator?: CliTranslator;
}

export function isInsideHerdrTerminal(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const terminalId = env["HC_TERMINAL_ID"];
  return terminalId !== undefined && terminalId.length > 0;
}

function unauthorizedFailure(
  detailKey: CliDetailKey,
  params: Readonly<Record<string, string | number | boolean>> = {},
  translator?: CliTranslator,
): CredentialResolutionResult {
  return {
    ok: false,
    failure: buildCliFailure({
      code: "UNAUTHORIZED",
      params: { ...params },
      retryable: false,
      aiHint: "check_credentials",
      detailKey,
      ...(translator !== undefined ? { translator } : {}),
    }),
  };
}

function sameFileIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino);
}

function validateRawBearerToken(
  raw: string,
  source: CredentialSource,
  inHerdrTerminal: boolean,
  translator?: CliTranslator,
): CredentialResolutionResult {
  const parsed = BearerTokenSchema.safeParse(raw.trim());
  if (!parsed.success) {
    return unauthorizedFailure(CLI_DETAIL_I18N_KEYS.CREDENTIAL_INVALID, {}, translator);
  }
  return { ok: true, token: parsed.data, source, inHerdrTerminal };
}

type OwnerOverlapResult =
  | { readonly kind: "safe" }
  | { readonly kind: "blocked_owner" }
  | { readonly kind: "missing" }
  | { readonly kind: "fs_error"; readonly code: string };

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

async function inspectTokenFileAgainstOwners(
  tokenFilePath: string,
  candidateOwners: readonly string[],
  resolveRealPathOutcome: (filePath: string) => Promise<RealPathOutcome>,
  statFileOutcome: (filePath: string) => Promise<StatFileOutcome>,
): Promise<OwnerOverlapResult> {
  const normalized = resolve(tokenFilePath);
  if (
    basename(normalized) === OWNER_CREDENTIAL_FILE_NAME ||
    candidateOwners.includes(normalized)
  ) {
    return { kind: "blocked_owner" };
  }
  const real = await resolveRealPathOutcome(normalized);
  if (!real.ok) {
    return real.kind === "not_found"
      ? { kind: "missing" }
      : { kind: "fs_error", code: real.code };
  }
  if (basename(real.path) === OWNER_CREDENTIAL_FILE_NAME) {
    return { kind: "blocked_owner" };
  }
  const st = await statFileOutcome(real.path);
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
    candidateOwners,
    resolveRealPathOutcome,
    statFileOutcome,
  );
  return overlaps ? { kind: "blocked_owner" } : { kind: "safe" };
}

function parseOwnerCredentialContent(
  raw: string,
  source: CredentialSource,
  translator?: CliTranslator,
): CredentialResolutionResult {
  try {
    const ownerCred = parseJson(raw, OwnerCredentialFileSchema);
    return { ok: true, token: ownerCred.token, source, inHerdrTerminal: false };
  } catch (err: unknown) {
    if (err instanceof Error) {
      return unauthorizedFailure(CLI_DETAIL_I18N_KEYS.CREDENTIAL_INVALID, {}, translator);
    }
    throw err;
  }
}

function parseRestrictedCredentialContent(
  raw: string,
  inHerdrTerminal: boolean,
  translator?: CliTranslator,
): CredentialResolutionResult {
  try {
    const restricted = parseJson(raw, RestrictedCredentialFileSchema);
    return {
      ok: true,
      token: restricted.token,
      source: "token_file",
      inHerdrTerminal,
    };
  } catch (err: unknown) {
    if (err instanceof Error && !inHerdrTerminal) {
      return parseOwnerCredentialContent(raw, "token_file", translator);
    }
    return unauthorizedFailure(
      CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_OWNER_FORMAT_BLOCKED,
      {},
      translator,
    );
  }
}

function mapOverlapToFailure(
  overlap: Exclude<OwnerOverlapResult, { readonly kind: "safe" }>,
  translator?: CliTranslator,
): CredentialResolutionResult {
  if (overlap.kind === "blocked_owner") {
    return unauthorizedFailure(CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_OWNER_FILE_BLOCKED, {}, translator);
  }
  if (overlap.kind === "missing") {
    return unauthorizedFailure(CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_CREDENTIAL_REQUIRED, {}, translator);
  }
  return unauthorizedFailure(CLI_DETAIL_I18N_KEYS.CREDENTIAL_UNREADABLE, { fsErrorCode: overlap.code }, translator);
}

function readFailureToCredentialResult(
  outcome: Extract<ReadFileOutcome, { readonly ok: false }>,
  missingKey: CliDetailKey,
  translator?: CliTranslator,
): CredentialResolutionResult {
  return outcome.kind === "fs_error"
    ? unauthorizedFailure(
        CLI_DETAIL_I18N_KEYS.CREDENTIAL_UNREADABLE,
        { fsErrorCode: outcome.code },
        translator,
      )
    : unauthorizedFailure(missingKey, {}, translator);
}

async function resolveFromExplicitTokenFile(
  tokenFilePath: string,
  inHerdrTerminal: boolean,
  options: ResolveCredentialOptions,
): Promise<CredentialResolutionResult> {
  const readFileOutcome = options.readFileOutcome ?? defaultReadFileOutcome;
  if (inHerdrTerminal) {
    const candidateOwners = collectCandidateOwnerCredentialPaths({
      env: options.env,
      realHomeDir: options.realHomeDir ?? resolveSystemHomeDir(),
      resolvedOwnerPath: options.ownerTokenPath,
      ...(options.orcaHomeOverride !== undefined
        ? { orcaHomeOverride: options.orcaHomeOverride }
        : {}),
    });
    const overlap = await inspectTokenFileAgainstOwners(
      tokenFilePath,
      candidateOwners,
      options.resolveRealPathOutcome ?? defaultRealPathOutcome,
      options.statFileOutcome ?? defaultStatFileOutcome,
    );
    if (overlap.kind !== "safe") {
      return mapOverlapToFailure(overlap, options.translator);
    }
  }

  const readRes = await readFileOutcome(resolve(tokenFilePath));
  if (!readRes.ok) {
    const missingKey = inHerdrTerminal
      ? CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_CREDENTIAL_REQUIRED
      : CLI_DETAIL_I18N_KEYS.CREDENTIAL_MISSING;
    return readFailureToCredentialResult(readRes, missingKey, options.translator);
  }
  return parseRestrictedCredentialContent(readRes.text, inHerdrTerminal, options.translator);
}

export async function resolveCliCredential(
  options: ResolveCredentialOptions,
): Promise<CredentialResolutionResult> {
  const inHerdrTerminal = isInsideHerdrTerminal(options.env);
  const envToken = readNonEmptyEnv(options.env, "ORCA_TOKEN");
  if (envToken !== undefined) {
    return validateRawBearerToken(envToken, "env", inHerdrTerminal, options.translator);
  }
  if (!inHerdrTerminal) {
    const ownerEnvToken = readNonEmptyEnv(options.env, "ORCA_OWNER_TOKEN");
    if (ownerEnvToken !== undefined) {
      return validateRawBearerToken(ownerEnvToken, "env", false, options.translator);
    }
  }
  const tokenFile = readNonEmptyEnv(options.env, "ORCA_TOKEN_FILE");
  if (tokenFile !== undefined) {
    return resolveFromExplicitTokenFile(tokenFile, inHerdrTerminal, options);
  }
  if (inHerdrTerminal) {
    return unauthorizedFailure(
      CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_CREDENTIAL_REQUIRED,
      {},
      options.translator,
    );
  }

  const readFileOutcome = options.readFileOutcome ?? defaultReadFileOutcome;
  const ownerRead = await readFileOutcome(options.ownerTokenPath);
  if (!ownerRead.ok) {
    return readFailureToCredentialResult(
      ownerRead,
      CLI_DETAIL_I18N_KEYS.CREDENTIAL_MISSING,
      options.translator,
    );
  }
  return parseOwnerCredentialContent(ownerRead.text, "owner_file", options.translator);
}
