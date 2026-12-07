import { expect, it } from "vitest";
import { isInsideHerdrTerminal, resolveCliCredential } from "./credentials.ts";
import { CLI_EXIT_CODES } from "./exit-codes.ts";
import { CLI_DETAIL_I18N_KEYS } from "./messages.ts";

const VALID_OWNER_TOKEN = "owner_token_0123456789abcdef0123456789abcdef";
const VALID_ROLE_TOKEN = "role_token_abcdef0123456789abcdef0123456789";

it("detects herdr-core terminal via non-empty HC_TERMINAL_ID", () => {
  expect(isInsideHerdrTerminal({})).toBe(false);
  expect(isInsideHerdrTerminal({ HC_TERMINAL_ID: "" })).toBe(false);
  expect(isInsideHerdrTerminal({ HC_TERMINAL_ID: "t1" })).toBe(true);
  expect(isInsideHerdrTerminal({ HC_TERMINAL_ID: " " })).toBe(true);
});

it("never reads the owner credential file when HC_TERMINAL_ID is set without restricted credentials", async () => {
  const readPaths: string[] = [];
  const ownerTokenPath = "/tmp/isolated-orca/data/owner-token";

  const result = await resolveCliCredential({
    env: { HC_TERMINAL_ID: "t42" },
    ownerTokenPath,
    readFileText: (filePath) => {
      readPaths.push(filePath);
      return Promise.resolve(VALID_OWNER_TOKEN);
    },
  });

  expect(result.ok).toBe(false);
  expect(readPaths).toEqual([]);
  expect(!result.ok ? result.failure.exitCode : -1).toBe(CLI_EXIT_CODES.AUTH);
  expect(!result.ok ? result.failure.envelope.error.code : "").toBe("UNAUTHORIZED");
  expect(!result.ok ? result.failure.envelope.error.detailKey : "").toBe(
    CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_CREDENTIAL_REQUIRED,
  );
});

it("blocks ORCA_TOKEN_FILE pointing directly or via symlink to the owner credential file inside a terminal", async () => {
  const readPaths: string[] = [];
  const ownerTokenPath = "/tmp/isolated-orca/data/owner-token";

  const directAttempt = await resolveCliCredential({
    env: { HC_TERMINAL_ID: "t42", ORCA_TOKEN_FILE: ownerTokenPath },
    ownerTokenPath,
    readFileText: (filePath) => {
      readPaths.push(filePath);
      return Promise.resolve(VALID_OWNER_TOKEN);
    },
  });
  expect(directAttempt.ok).toBe(false);
  expect(readPaths).toEqual([]);
  expect(
    !directAttempt.ok ? directAttempt.failure.envelope.error.detailKey : "",
  ).toBe(CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_OWNER_FILE_BLOCKED);

  const symlinkAttempt = await resolveCliCredential({
    env: { HC_TERMINAL_ID: "t42", ORCA_TOKEN_FILE: "/tmp/symlink-to-owner-token" },
    ownerTokenPath,
    readFileText: (filePath) => {
      readPaths.push(filePath);
      return Promise.resolve(VALID_OWNER_TOKEN);
    },
    resolveRealPath: () => Promise.resolve(ownerTokenPath),
  });
  expect(symlinkAttempt.ok).toBe(false);
  expect(readPaths).toEqual([]);
  expect(
    !symlinkAttempt.ok ? symlinkAttempt.failure.envelope.error.detailKey : "",
  ).toBe(CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_OWNER_FILE_BLOCKED);
});

it("accepts explicit restricted ORCA_TOKEN or distinct ORCA_TOKEN_FILE inside a terminal without reading owner file", async () => {
  const readPaths: string[] = [];
  const ownerTokenPath = "/tmp/isolated-orca/data/owner-token";
  const roleTokenFile = "/tmp/isolated-orca/role-worker-1.token";

  const fromEnv = await resolveCliCredential({
    env: { HC_TERMINAL_ID: "t42", ORCA_TOKEN: VALID_ROLE_TOKEN },
    ownerTokenPath,
    readFileText: (filePath) => {
      readPaths.push(filePath);
      return Promise.resolve(VALID_OWNER_TOKEN);
    },
  });
  expect(fromEnv).toEqual({
    ok: true,
    token: VALID_ROLE_TOKEN,
    source: "env",
    inHerdrTerminal: true,
  });
  expect(readPaths).toEqual([]);

  const fromFile = await resolveCliCredential({
    env: { HC_TERMINAL_ID: "t42", ORCA_TOKEN_FILE: roleTokenFile },
    ownerTokenPath,
    readFileText: (filePath) => {
      readPaths.push(filePath);
      return Promise.resolve(
        filePath === roleTokenFile ? `${VALID_ROLE_TOKEN}\n` : VALID_OWNER_TOKEN,
      );
    },
    resolveRealPath: (filePath) => Promise.resolve(filePath),
  });
  expect(fromFile).toEqual({
    ok: true,
    token: VALID_ROLE_TOKEN,
    source: "token_file",
    inHerdrTerminal: true,
  });
  expect(readPaths).toEqual([roleTokenFile]);
});

it("reads the owner credential file only outside a terminal and validates token format", async () => {
  const ownerTokenPath = "/tmp/isolated-orca/data/owner-token";

  const ownerResult = await resolveCliCredential({
    env: {},
    ownerTokenPath,
    readFileText: (filePath) =>
      Promise.resolve(filePath === ownerTokenPath ? `${VALID_OWNER_TOKEN}\n` : null),
  });
  expect(ownerResult).toEqual({
    ok: true,
    token: VALID_OWNER_TOKEN,
    source: "owner_file",
    inHerdrTerminal: false,
  });

  const missingResult = await resolveCliCredential({
    env: {},
    ownerTokenPath,
    readFileText: () => Promise.resolve(null),
  });
  expect(missingResult.ok).toBe(false);
  expect(!missingResult.ok ? missingResult.failure.envelope.error.detailKey : "").toBe(
    CLI_DETAIL_I18N_KEYS.CREDENTIAL_MISSING,
  );

  const invalidResult = await resolveCliCredential({
    env: { ORCA_TOKEN: "short" },
    ownerTokenPath,
    readFileText: () => Promise.resolve(VALID_OWNER_TOKEN),
  });
  expect(invalidResult.ok).toBe(false);
  expect(!invalidResult.ok ? invalidResult.failure.envelope.error.detailKey : "").toBe(
    CLI_DETAIL_I18N_KEYS.CREDENTIAL_INVALID,
  );
});
