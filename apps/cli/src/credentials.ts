import { resolve } from "node:path";
import {
  BearerTokenSchema,
  RestrictedCredentialFileSchema,
  parseJson,
  type BearerToken,
} from "@orca-board/contract";
import { z } from "zod";
import { readNonEmptyEnv } from "./config.ts";
import { defaultReadFileOutcome, type ReadFileOutcome } from "./fs-defaults.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  type CliDetailKey,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";

export { RestrictedCredentialFileSchema };

export const OwnerCredentialFileSchema = z.strictObject({
  token: BearerTokenSchema,
});

export type CredentialSource = "env" | "token_file" | "owner_file";

export type CredentialResolutionResult =
  | {
      readonly ok: true;
      readonly token: BearerToken;
      readonly source: CredentialSource;
      readonly backendUrl?: string;
    }
  | { readonly ok: false; readonly failure: CliFailure };

export interface ResolveCredentialOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly ownerTokenPath: string;
  readonly realHomeDir?: string;
  readonly orcaHomeOverride?: string;
  readonly readFileOutcome?: (filePath: string) => Promise<ReadFileOutcome>;
  readonly translator?: CliTranslator;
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

function validateRawBearerToken(
  raw: string,
  source: CredentialSource,
  translator?: CliTranslator,
): CredentialResolutionResult {
  const parsed = BearerTokenSchema.safeParse(raw.trim());
  if (!parsed.success) {
    return unauthorizedFailure(CLI_DETAIL_I18N_KEYS.CREDENTIAL_INVALID, {}, translator);
  }
  return { ok: true, token: parsed.data, source };
}

function parseOwnerCredentialContent(
  raw: string,
  source: CredentialSource,
  translator?: CliTranslator,
): CredentialResolutionResult {
  try {
    const ownerCred = parseJson(raw, OwnerCredentialFileSchema);
    return { ok: true, token: ownerCred.token, source };
  } catch (err: unknown) {
    if (err instanceof Error) {
      return unauthorizedFailure(CLI_DETAIL_I18N_KEYS.CREDENTIAL_INVALID, {}, translator);
    }
    throw err;
  }
}

function parseExplicitTokenFileContent(
  raw: string,
  translator?: CliTranslator,
): CredentialResolutionResult {
  try {
    const restricted = parseJson(raw, RestrictedCredentialFileSchema);
    return {
      ok: true,
      token: restricted.token,
      source: "token_file",
      ...(restricted.backendUrl !== undefined ? { backendUrl: restricted.backendUrl } : {}),
    };
  } catch (err: unknown) {
    if (err instanceof Error) {
      return parseOwnerCredentialContent(raw, "token_file", translator);
    }
    throw err;
  }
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
  options: ResolveCredentialOptions,
): Promise<CredentialResolutionResult> {
  const readFileOutcome = options.readFileOutcome ?? defaultReadFileOutcome;
  const readRes = await readFileOutcome(resolve(tokenFilePath));
  if (!readRes.ok) {
    return readFailureToCredentialResult(
      readRes,
      CLI_DETAIL_I18N_KEYS.CREDENTIAL_MISSING,
      options.translator,
    );
  }
  return parseExplicitTokenFileContent(readRes.text, options.translator);
}

export async function resolveCliCredential(
  options: ResolveCredentialOptions,
): Promise<CredentialResolutionResult> {
  const envToken = readNonEmptyEnv(options.env, "ORCA_TOKEN");
  if (envToken !== undefined) {
    return validateRawBearerToken(envToken, "env", options.translator);
  }
  const tokenFile = readNonEmptyEnv(options.env, "ORCA_TOKEN_FILE");
  if (tokenFile !== undefined) {
    return resolveFromExplicitTokenFile(tokenFile, options);
  }
  const ownerEnvToken = readNonEmptyEnv(options.env, "ORCA_OWNER_TOKEN");
  if (ownerEnvToken !== undefined) {
    return validateRawBearerToken(ownerEnvToken, "env", options.translator);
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
