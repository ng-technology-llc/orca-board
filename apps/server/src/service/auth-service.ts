import { randomBytes } from "node:crypto";
import {
  BearerTokenSchema,
  OneTimeCodeSchema,
  sha256Hex,
  type AgentId,
  type CreateOneTimeCodeOutput,
  type ExchangeCodeOutput,
  type Identity,
  type OwnerIdentity,
} from "@orca-board/contract";
import type { OwnerCredentialFilePort } from "../adapters/credential-file.ts";
import type { ServerLogger } from "../adapters/logger.ts";
import type {
  AuthenticatedCredential,
  CredentialOrigin,
  StoragePort,
} from "../adapters/sqlite-store.ts";

export type { AuthenticatedCredential };

export interface AuthServiceOptions {
  readonly store: StoragePort;
  readonly logger: ServerLogger;
  readonly credentialFileStore: OwnerCredentialFilePort | null;
  readonly ownerTokenOverride: string | null;
  readonly oneTimeCodeTtlSeconds: number;
  readonly now?: () => Date;
}

interface IssuedCredential {
  readonly token: string;
  readonly identity: Identity;
  readonly expiresAt: string | null;
}

interface IssueCredentialOptions {
  readonly origin?: CredentialOrigin;
  readonly boundAgentId?: AgentId | null;
  readonly isWorkerRole?: boolean;
}

interface RegisterPreparedCredentialInput {
  readonly token: string;
  readonly identity: Identity;
  readonly ttlSeconds?: number;
  readonly origin: CredentialOrigin;
  readonly boundAgentId?: AgentId | null;
  readonly isWorkerRole?: boolean;
}

export interface AuthService {
  ensureOwnerToken(): string;
  generateSecretToken(): string;
  issueCredential(
    identity: Identity,
    ttlSeconds?: number,
    options?: IssueCredentialOptions,
  ): IssuedCredential;
  registerPreparedCredential(
    input: RegisterPreparedCredentialInput,
  ): IssuedCredential;
  authenticateBearerHeader(authorizationHeader: string | undefined): Identity | null;
  authenticateBearerHeaderWithMeta(
    authorizationHeader: string | undefined,
  ): AuthenticatedCredential | null;
  revokeCredentialsForAgent(agentId: AgentId): number;
  createOneTimeCode(): CreateOneTimeCodeOutput;
  exchangeOneTimeCode(code: string): ExchangeCodeOutput | null;
}

function generateSecretToken(): string {
  return `orca_${randomBytes(32).toString("base64url")}`;
}

function generateOneTimeCode(): string {
  return randomBytes(24).toString("base64url");
}

function parseBearerHeader(header: string | undefined): string | null {
  if (header === undefined) return null;
  const match = /^Bearer\s+([^\s]+)$/iu.exec(header.trim());
  const rawToken = match?.[1];
  if (rawToken === undefined) return null;
  const parsed = BearerTokenSchema.safeParse(rawToken);
  return parsed.success ? parsed.data : null;
}

class AuthServiceImpl implements AuthService {
  private readonly options: AuthServiceOptions;
  private readonly now: () => Date;

  constructor(options: AuthServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  private persistIdentityToken(
    token: string,
    identity: Identity,
    expiresAt: string | null,
    origin: CredentialOrigin,
    boundAgentId?: AgentId | null,
    isWorkerRole?: boolean,
  ): void {
    this.options.store.saveCredential({
      tokenHash: sha256Hex(token),
      identity,
      origin,
      ...(boundAgentId !== undefined ? { boundAgentId } : {}),
      ...(isWorkerRole !== undefined ? { isWorkerRole } : {}),
      createdAt: this.now().toISOString(),
      expiresAt,
    });
  }

  generateSecretToken(): string {
    return generateSecretToken();
  }

  ensureOwnerToken(): string {
    const ownerIdentity: OwnerIdentity = { kind: "owner" };
    if (this.options.ownerTokenOverride !== null) {
      const token = BearerTokenSchema.parse(this.options.ownerTokenOverride);
      this.persistIdentityToken(token, ownerIdentity, null, "owner_env", null);
      return token;
    }

    if (this.options.credentialFileStore !== null) {
      const existing = this.options.credentialFileStore.readToken();
      if (existing.ok) {
        this.persistIdentityToken(existing.token, ownerIdentity, null, "owner_cli_file", null);
        return existing.token;
      }
      const token = generateSecretToken();
      this.persistIdentityToken(token, ownerIdentity, null, "owner_cli_file", null);
      this.options.credentialFileStore.writeToken(token);
      this.options.logger.operation("owner_credential_initialized");
      return token;
    }

    const token = generateSecretToken();
    this.persistIdentityToken(token, ownerIdentity, null, "owner_cli_file", null);
    return token;
  }

  issueCredential(
    identity: Identity,
    ttlSeconds?: number,
    options?: IssueCredentialOptions,
  ): IssuedCredential {
    const token = generateSecretToken();
    const defaultOrigin: CredentialOrigin =
      identity.kind === "owner"
        ? "owner_env"
        : identity.kind === "role"
          ? "restricted_role"
          : "restricted_hook";
    return this.registerPreparedCredential({
      token,
      identity,
      ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
      origin: options?.origin ?? defaultOrigin,
      ...(options?.boundAgentId !== undefined ? { boundAgentId: options.boundAgentId } : {}),
      ...(options?.isWorkerRole !== undefined ? { isWorkerRole: options.isWorkerRole } : {}),
    });
  }

  registerPreparedCredential(
    input: RegisterPreparedCredentialInput,
  ): IssuedCredential {
    const token = BearerTokenSchema.parse(input.token);
    const expiresAt =
      input.ttlSeconds !== undefined
        ? new Date(this.now().getTime() + input.ttlSeconds * 1000).toISOString()
        : null;
    this.persistIdentityToken(
      token,
      input.identity,
      expiresAt,
      input.origin,
      input.boundAgentId,
      input.isWorkerRole,
    );
    this.options.logger.operation("credential_issued", {
      identityKind: input.identity.kind,
      origin: input.origin,
      hasExpiry: expiresAt !== null,
    });
    return { token, identity: input.identity, expiresAt };
  }

  authenticateBearerHeaderWithMeta(
    authorizationHeader: string | undefined,
  ): AuthenticatedCredential | null {
    const token = parseBearerHeader(authorizationHeader);
    if (token === null) return null;
    return this.options.store.findValidCredentialWithMeta(
      sha256Hex(token),
      this.now().toISOString(),
    );
  }

  authenticateBearerHeader(
    authorizationHeader: string | undefined,
  ): Identity | null {
    return this.authenticateBearerHeaderWithMeta(authorizationHeader)?.identity ?? null;
  }

  revokeCredentialsForAgent(agentId: AgentId): number {
    const revoked = this.options.store.revokeCredentialsForAgent(
      agentId,
      this.now().toISOString(),
    );
    if (revoked > 0) {
      this.options.logger.operation("agent_credentials_revoked", {
        agentId,
        revoked,
      });
    }
    return revoked;
  }

  createOneTimeCode(): CreateOneTimeCodeOutput {
    const nowDate = this.now();
    const ttlSeconds = this.options.oneTimeCodeTtlSeconds;
    const expiresAt = new Date(nowDate.getTime() + ttlSeconds * 1000).toISOString();
    const code = OneTimeCodeSchema.parse(generateOneTimeCode());

    this.options.store.pruneExpiredOneTimeCodes(nowDate.toISOString());
    this.options.store.saveOneTimeCode({
      codeHash: sha256Hex(code),
      createdAt: nowDate.toISOString(),
      expiresAt,
    });
    this.options.logger.operation("one_time_code_created", { ttlSeconds });
    return { code, expiresAt, ttlSeconds };
  }

  exchangeOneTimeCode(code: string): ExchangeCodeOutput | null {
    const parsedCode = OneTimeCodeSchema.safeParse(code);
    if (!parsedCode.success) return null;
    const nowIso = this.now().toISOString();
    const consumed = this.options.store.consumeOneTimeCode(
      sha256Hex(parsedCode.data),
      nowIso,
    );
    if (!consumed) {
      this.options.logger.operation("one_time_code_rejected");
      return null;
    }
    const ownerIdentity: OwnerIdentity = { kind: "owner" };
    const token = generateSecretToken();
    this.persistIdentityToken(token, ownerIdentity, null, "board_device", null);
    this.options.logger.operation("one_time_code_exchanged");
    return { token, tokenType: "Bearer", identity: ownerIdentity, expiresAt: null };
  }
}

export function createAuthService(options: AuthServiceOptions): AuthService {
  return new AuthServiceImpl(options);
}
