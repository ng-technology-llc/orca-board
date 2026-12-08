import { expect, it } from "vitest";
import { isInsideHerdrTerminal, resolveCliCredential } from "./credentials.ts";
import { CLI_EXIT_CODES } from "./exit-codes.ts";
import { CLI_DETAIL_I18N_KEYS } from "./messages.ts";

const VALID_OWNER_TOKEN = "owner_token_0123456789abcdef0123456789abcdef";
const VALID_ROLE_TOKEN = "role_token_abcdef0123456789abcdef0123456789";

const OWNER_JSON = JSON.stringify({ token: VALID_OWNER_TOKEN });
const ROLE_JSON = JSON.stringify({
  token: VALID_ROLE_TOKEN,
  identity: {
    kind: "role",
    role: "worker",
    machineCode: "m1",
    projectId: "repo:0123456789abcdef",
    workGroupId: "m1:wg1",
    issueNumber: 56,
  },
});

it("detects herdr-core terminal via non-empty HC_TERMINAL_ID", () => {
  expect(isInsideHerdrTerminal({})).toBe(false);
  expect(isInsideHerdrTerminal({ HC_TERMINAL_ID: "" })).toBe(false);
  expect(isInsideHerdrTerminal({ HC_TERMINAL_ID: "t1" })).toBe(true);
  expect(isInsideHerdrTerminal({ HC_TERMINAL_ID: " " })).toBe(true);
});

it("never reads the owner credential file or ORCA_OWNER_TOKEN when HC_TERMINAL_ID is set", async () => {
  const readPaths: string[] = [];
  const ownerTokenPath = "/tmp/isolated-orca/config/owner-credential.json";

  const result = await resolveCliCredential({
    env: { HC_TERMINAL_ID: "t42", ORCA_OWNER_TOKEN: VALID_OWNER_TOKEN },
    ownerTokenPath,
    realHomeDir: "/tmp/real-home",
    readFileOutcome: (filePath) => {
      readPaths.push(filePath);
      return Promise.resolve({ ok: true, text: OWNER_JSON });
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

it("blocks direct, symlink, hardlink, and copied owner credential files via ORCA_TOKEN_FILE inside a terminal", async () => {
  const readPaths: string[] = [];
  const ownerPath = "/tmp/real-home/.config/orca-board/owner-credential.json";

  const hardlinkAttempt = await resolveCliCredential({
    env: {
      HC_TERMINAL_ID: "t42",
      HOME: "/tmp/fake-home",
      ORCA_TOKEN_FILE: "/tmp/hardlink-cred.json",
    },
    ownerTokenPath: "/tmp/fake-home/.config/orca-board/owner-credential.json",
    realHomeDir: "/tmp/real-home",
    readFileOutcome: (filePath) => {
      readPaths.push(filePath);
      return Promise.resolve({ ok: true, text: OWNER_JSON });
    },
    resolveRealPathOutcome: (filePath) => Promise.resolve({ ok: true, path: filePath }),
    statFileOutcome: () =>
      Promise.resolve({ ok: true, identity: { dev: 7, ino: 999 }, isFile: true }),
  });
  expect(hardlinkAttempt.ok).toBe(false);
  expect(readPaths).toEqual([]);
  expect(
    !hardlinkAttempt.ok ? hardlinkAttempt.failure.envelope.error.detailKey : "",
  ).toBe(CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_OWNER_FILE_BLOCKED);

  const copiedAttempt = await resolveCliCredential({
    env: { HC_TERMINAL_ID: "t42", ORCA_TOKEN_FILE: "/tmp/copied-owner.json" },
    ownerTokenPath: ownerPath,
    realHomeDir: "/tmp/real-home",
    readFileOutcome: () => Promise.resolve({ ok: true, text: OWNER_JSON }),
    resolveRealPathOutcome: (filePath) => Promise.resolve({ ok: true, path: filePath }),
    statFileOutcome: (filePath) =>
      Promise.resolve({
        ok: true,
        identity: { dev: 7, ino: filePath === ownerPath ? 1 : 2 },
        isFile: true,
      }),
  });
  expect(copiedAttempt.ok).toBe(false);
  expect(
    !copiedAttempt.ok ? copiedAttempt.failure.envelope.error.detailKey : "",
  ).toBe(CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_OWNER_FORMAT_BLOCKED);
});

it("accepts explicit restricted ORCA_TOKEN or restricted role ORCA_TOKEN_FILE inside a terminal without reading owner file", async () => {
  const readPaths: string[] = [];
  const ownerPath = "/tmp/isolated-orca/config/owner-credential.json";
  const roleFile = "/tmp/isolated-orca/role-worker-1.json";

  const fromEnv = await resolveCliCredential({
    env: { HC_TERMINAL_ID: "t42", ORCA_TOKEN: VALID_ROLE_TOKEN },
    ownerTokenPath: ownerPath,
    realHomeDir: "/tmp/real-home",
    readFileOutcome: (filePath) => {
      readPaths.push(filePath);
      return Promise.resolve({ ok: true, text: OWNER_JSON });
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
    env: { HC_TERMINAL_ID: "t42", ORCA_TOKEN_FILE: roleFile },
    ownerTokenPath: ownerPath,
    realHomeDir: "/tmp/real-home",
    readFileOutcome: (filePath) => {
      readPaths.push(filePath);
      return Promise.resolve({ ok: true, text: ROLE_JSON });
    },
    resolveRealPathOutcome: (filePath) => Promise.resolve({ ok: true, path: filePath }),
    statFileOutcome: (filePath) =>
      Promise.resolve({
        ok: true,
        identity: { dev: 1, ino: filePath === roleFile ? 200 : 100 },
        isFile: true,
      }),
  });
  expect(fromFile).toEqual({
    ok: true,
    token: VALID_ROLE_TOKEN,
    source: "token_file",
    inHerdrTerminal: true,
  });
  expect(readPaths).toEqual([roleFile]);
});

it("accepts stageRoleAssets ORCA_TOKEN_FILE schema and propagates backendUrl inside a terminal", async () => {
  const ownerPath = "/tmp/isolated-orca/config/owner-credential.json";
  const stagedRoleFile = "/tmp/isolated-orca/staged-role-credential.json";
  const stagedJson = JSON.stringify({
    token: VALID_ROLE_TOKEN,
    backendUrl: "http://127.0.0.1:49999/api",
    contractVersion: "1.0.0",
    isWorkerRole: true,
  });
  const fromStagedFile = await resolveCliCredential({
    env: { HC_TERMINAL_ID: "t42", ORCA_TOKEN_FILE: stagedRoleFile },
    ownerTokenPath: ownerPath,
    realHomeDir: "/tmp/real-home",
    readFileOutcome: () => Promise.resolve({ ok: true, text: stagedJson }),
    resolveRealPathOutcome: (filePath) => Promise.resolve({ ok: true, path: filePath }),
    statFileOutcome: (filePath) =>
      Promise.resolve({
        ok: true,
        identity: { dev: 1, ino: filePath === stagedRoleFile ? 300 : 100 },
        isFile: true,
      }),
  });
  expect(fromStagedFile).toEqual({
    ok: true,
    token: VALID_ROLE_TOKEN,
    source: "token_file",
    inHerdrTerminal: true,
    backendUrl: "http://127.0.0.1:49999/api",
  });
});

it("reads owner-credential.json outside a terminal and returns structured errors on missing or unreadable files", async () => {
  const ownerPath = "/tmp/isolated-orca/config/owner-credential.json";

  const ownerResult = await resolveCliCredential({
    env: {},
    ownerTokenPath: ownerPath,
    readFileOutcome: (filePath) =>
      Promise.resolve(
        filePath === ownerPath
          ? { ok: true, text: OWNER_JSON }
          : { ok: false, kind: "not_found", code: "ENOENT" },
      ),
  });
  expect(ownerResult).toEqual({
    ok: true,
    token: VALID_OWNER_TOKEN,
    source: "owner_file",
    inHerdrTerminal: false,
  });

  const eaccesResult = await resolveCliCredential({
    env: {},
    ownerTokenPath: ownerPath,
    readFileOutcome: () =>
      Promise.resolve({ ok: false, kind: "fs_error", code: "EACCES" }),
  });
  expect(eaccesResult.ok).toBe(false);
  expect(!eaccesResult.ok ? eaccesResult.failure.exitCode : -1).toBe(
    CLI_EXIT_CODES.AUTH,
  );
  expect(
    !eaccesResult.ok ? eaccesResult.failure.envelope.error.detailKey : "",
  ).toBe(CLI_DETAIL_I18N_KEYS.CREDENTIAL_UNREADABLE);
});
