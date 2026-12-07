import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  BearerTokenSchema,
  OneTimeCodeSchema,
  parseJson,
  sha256Hex,
  type CreateOneTimeCodeOutput,
  type ExchangeCodeOutput,
  type Identity,
  type OwnerIdentity,
} from "@orca-board/contract";
import { z } from "zod";
import type { ServerLogger } from "../adapters/logger.ts";
import type { StoragePort } from "../adapters/sqlite-store.ts";

const OwnerCredentialFileSchema = z.strictObject({
  token: BearerTokenSchema,
});

export interface AuthServiceOptions {
  readonly store: StoragePort;
  readonly logger: ServerLogger;
  readonly credentialsFile: string | null;
  readonly ownerTokenOverride: string | null;
  readonly oneTimeCodeTtlSeconds: number;
  readonly now?: () => Date;
}

interface IssuedCredential {
  readonly token: string;
  readonly identity: Identity;
  readonly expiresAt: string | null;
}

export interface AuthService {
  ensureOwnerToken(): string;
  issueCredential(identity: Identity, ttlSeconds?: number): IssuedCredential;
  authenticateBearerHeader(authorizationHeader: string | undefined): Identity | null;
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
  if (header === undefined) {
    return null;
  }
  const trimmed = header.trim();
  const match = /^Bearer\s+([^\s]+)$/iu.exec(trimmed);
  const rawToken = match?.[1];
  if (rawToken === undefined) {
    return null;
  }
  const parsed = BearerTokenSchema.safeParse(rawToken);
  return parsed.success ? parsed.data : null;
}

type ReadTokenFileOutcome =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: string };

function readExistingOwnerTokenFile(filePath: string): ReadTokenFileOutcome {
  try {
    const raw = readFileSync(filePath, "utf8");
    return { ok: true, token: parseJson(raw, OwnerCredentialFileSchema).token };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, reason };
  }
}

function writeOwnerTokenFile(filePath: string, token: string): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, `${JSON.stringify({ token })}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(filePath, 0o600);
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
  ): void {
    this.options.store.saveCredential({
      tokenHash: sha256Hex(token),
      identity,
      createdAt: this.now().toISOString(),
      expiresAt,
    });
  }

  ensureOwnerToken(): string {
    const ownerIdentity: OwnerIdentity = { kind: "owner" };
    if (this.options.ownerTokenOverride !== null) {
      const token = BearerTokenSchema.parse(this.options.ownerTokenOverride);
      this.persistIdentityToken(token, ownerIdentity, null);
      return token;
    }

    if (this.options.credentialsFile !== null) {
      const existing = readExistingOwnerTokenFile(this.options.credentialsFile);
      if (existing.ok) {
        this.persistIdentityToken(existing.token, ownerIdentity, null);
        return existing.token;
      }
      const token = generateSecretToken();
      this.persistIdentityToken(token, ownerIdentity, null);
      writeOwnerTokenFile(this.options.credentialsFile, token);
      this.options.logger.operation("owner_credential_initialized");
      return token;
    }

    const token = generateSecretToken();
    this.persistIdentityToken(token, ownerIdentity, null);
    return token;
  }

  issueCredential(identity: Identity, ttlSeconds?: number): IssuedCredential {
    const token = generateSecretToken();
    const expiresAt =
      ttlSeconds !== undefined
        ? new Date(this.now().getTime() + ttlSeconds * 1000).toISOString()
        : null;
    this.persistIdentityToken(token, identity, expiresAt);
    this.options.logger.operation("credential_issued", {
      identityKind: identity.kind,
      hasExpiry: expiresAt !== null,
    });
    return { token, identity, expiresAt };
  }

  authenticateBearerHeader(
    authorizationHeader: string | undefined,
  ): Identity | null {
    const token = parseBearerHeader(authorizationHeader);
    if (token === null) {
      return null;
    }
    return this.options.store.findValidCredential(
      sha256Hex(token),
      this.now().toISOString(),
    );
  }

  createOneTimeCode(): CreateOneTimeCodeOutput {
    const nowDate = this.now();
    const ttlSeconds = this.options.oneTimeCodeTtlSeconds;
    const expiresAt = new Date(
      nowDate.getTime() + ttlSeconds * 1000,
    ).toISOString();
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
    if (!parsedCode.success) {
      return null;
    }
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
    this.persistIdentityToken(token, ownerIdentity, null);
    this.options.logger.operation("one_time_code_exchanged");
    return {
      token,
      tokenType: "Bearer",
      identity: ownerIdentity,
      expiresAt: null,
    };
  }
}

export function createAuthService(options: AuthServiceOptions): AuthService {
  return new AuthServiceImpl(options);
}
