import { resolve } from "node:path";
import { BearerTokenSchema, type BearerToken } from "@orca-board/contract";
import { readNonEmptyEnv } from "./config.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  type CliDetailKey,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";

export type CredentialSource = "env" | "token_file" | "owner_file";

export type CredentialResolutionResult =
  | {
      readonly ok: true;
      readonly token: BearerToken;
      readonly source: CredentialSource;
      readonly inHerdrTerminal: boolean;
    }
  | {
      readonly ok: false;
      readonly failure: CliFailure;
    };

export interface ResolveCredentialOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly ownerTokenPath: string;
  readonly readFileText: (filePath: string) => Promise<string | null>;
  readonly resolveRealPath?: (filePath: string) => Promise<string | null>;
  readonly translator?: CliTranslator;
}

/**
 * Returns true whenever the CLI is executing inside a herdr-core terminal
 * (`HC_TERMINAL_ID` present and non-empty).
 */
export function isInsideHerdrTerminal(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const terminalId = env["HC_TERMINAL_ID"];
  return terminalId !== undefined && terminalId.length > 0;
}

function unauthorizedFailure(
  detailKey: CliDetailKey,
  translator?: CliTranslator,
): CredentialResolutionResult {
  return {
    ok: false,
    failure: buildCliFailure({
      code: "UNAUTHORIZED",
      params: {},
      retryable: false,
      aiHint: "check_credentials",
      detailKey,
      ...(translator !== undefined ? { translator } : {}),
    }),
  };
}

function validateToken(
  raw: string,
  source: CredentialSource,
  inHerdrTerminal: boolean,
  translator?: CliTranslator,
): CredentialResolutionResult {
  const parsed = BearerTokenSchema.safeParse(raw.trim());
  if (!parsed.success) {
    return unauthorizedFailure(CLI_DETAIL_I18N_KEYS.CREDENTIAL_INVALID, translator);
  }
  return {
    ok: true,
    token: parsed.data,
    source,
    inHerdrTerminal,
  };
}

async function pointsToOwnerTokenFile(
  candidatePath: string,
  ownerTokenPath: string,
  resolveRealPath?: (filePath: string) => Promise<string | null>,
): Promise<boolean> {
  const normalizedCandidate = resolve(candidatePath);
  const normalizedOwner = resolve(ownerTokenPath);
  if (normalizedCandidate === normalizedOwner) {
    return true;
  }
  if (resolveRealPath === undefined) {
    return false;
  }
  const [candidateReal, ownerReal] = await Promise.all([
    resolveRealPath(normalizedCandidate),
    resolveRealPath(normalizedOwner),
  ]);
  return candidateReal !== null && ownerReal !== null && candidateReal === ownerReal;
}

async function resolveFromExplicitTokenFile(
  tokenFilePath: string,
  inHerdrTerminal: boolean,
  options: ResolveCredentialOptions,
): Promise<CredentialResolutionResult> {
  if (
    inHerdrTerminal &&
    (await pointsToOwnerTokenFile(
      tokenFilePath,
      options.ownerTokenPath,
      options.resolveRealPath,
    ))
  ) {
    return unauthorizedFailure(
      CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_OWNER_FILE_BLOCKED,
      options.translator,
    );
  }
  const raw = await options.readFileText(resolve(tokenFilePath));
  if (raw === null) {
    return unauthorizedFailure(
      inHerdrTerminal
        ? CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_CREDENTIAL_REQUIRED
        : CLI_DETAIL_I18N_KEYS.CREDENTIAL_MISSING,
      options.translator,
    );
  }
  return validateToken(raw, "token_file", inHerdrTerminal, options.translator);
}

/**
 * Resolves the bearer credential for a CLI call per ADR 0013:
 * - Inside a herdr-core terminal (`HC_TERMINAL_ID` set), ONLY explicitly
 *   supplied restricted credentials (`ORCA_TOKEN` or non-owner `ORCA_TOKEN_FILE`)
 *   are accepted; the owner credential file is NEVER read.
 * - Outside a herdr-core terminal, explicit env credentials take precedence
 *   and fall back to the owner credential file.
 */
export async function resolveCliCredential(
  options: ResolveCredentialOptions,
): Promise<CredentialResolutionResult> {
  const inHerdrTerminal = isInsideHerdrTerminal(options.env);
  const envToken = readNonEmptyEnv(options.env, "ORCA_TOKEN");
  if (envToken !== undefined) {
    return validateToken(envToken, "env", inHerdrTerminal, options.translator);
  }

  const tokenFile = readNonEmptyEnv(options.env, "ORCA_TOKEN_FILE");
  if (tokenFile !== undefined) {
    return resolveFromExplicitTokenFile(tokenFile, inHerdrTerminal, options);
  }

  if (inHerdrTerminal) {
    return unauthorizedFailure(
      CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_CREDENTIAL_REQUIRED,
      options.translator,
    );
  }

  const ownerRaw = await options.readFileText(options.ownerTokenPath);
  if (ownerRaw === null) {
    return unauthorizedFailure(
      CLI_DETAIL_I18N_KEYS.CREDENTIAL_MISSING,
      options.translator,
    );
  }
  return validateToken(ownerRaw, "owner_file", false, options.translator);
}
