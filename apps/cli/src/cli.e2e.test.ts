import { spawn } from "node:child_process";
import { chmod, link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTRACT_VERSION,
  ListAgentsOutputSchema,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { CLI_EXIT_CODES } from "./exit-codes.ts";
import {
  TEST_OWNER_TOKEN,
  TEST_ROLE_TOKEN,
  startFakeContractBackend,
} from "./fake-backend.integration-helper.ts";
import { CLI_DETAIL_I18N_KEYS } from "./messages.ts";

const BIN_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "bin.ts");
const VersionOutputSchema = z.strictObject({ contractVersion: z.string() });
const CliErrSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    detailKey: z.string().optional(),
  }),
});

interface SpawnResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) {
      await fn();
    }
  }
});

function runBin(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<SpawnResult> {
  return new Promise<SpawnResult>((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [BIN_PATH, ...args], {
      env: { PATH: process.env["PATH"], ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
    child.once("error", rejectPromise);
    child.once("exit", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

async function setupTempOrcaHome(): Promise<{
  readonly orcaHome: string;
  readonly ownerCredPath: string;
}> {
  const orcaHome = await mkdtemp(join(tmpdir(), "orca-cli-e2e-"));
  cleanups.push(() => rm(orcaHome, { recursive: true, force: true }));
  const configDir = join(orcaHome, "config");
  await mkdir(configDir, { recursive: true });
  const ownerCredPath = join(configDir, "owner-credential.json");
  await writeFile(
    ownerCredPath,
    `${JSON.stringify({ token: TEST_OWNER_TOKEN })}\n`,
    "utf8",
  );
  return { orcaHome, ownerCredPath };
}

it("runs real orca binary for --version, ls, and proves HC_TERMINAL_ID isolation across process boundary", async () => {
  const { orcaHome } = await setupTempOrcaHome();
  const backend = await startFakeContractBackend();
  cleanups.push(() => backend.close());

  const versionRun = await runBin(["--version"], { HOME: orcaHome, ORCA_HOME: orcaHome });
  expect(versionRun.exitCode).toBe(CLI_EXIT_CODES.OK);
  expect(parseJson(versionRun.stdout, VersionOutputSchema)).toEqual({
    contractVersion: CONTRACT_VERSION,
  });

  const ownerRun = await runBin(["ls"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
  });
  expect(ownerRun.exitCode).toBe(CLI_EXIT_CODES.OK);
  expect(parseJson(ownerRun.stdout, ListAgentsOutputSchema).projects[0]?.agents[0]?.machineLabel).toBe(
    "workstation",
  );

  const blockedInTerminal = await runBin(["ls"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
    HC_TERMINAL_ID: "t7",
  });
  expect(blockedInTerminal.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(blockedInTerminal.stdout).toBe("");
  expect(parseJson(blockedInTerminal.stderr, CliErrSchema).error.detailKey).toBe(
    CLI_DETAIL_I18N_KEYS.RESTRICTED_TERMINAL_CREDENTIAL_REQUIRED,
  );

  const roleInTerminal = await runBin(["agents", "list"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
    HC_TERMINAL_ID: "t7",
    ORCA_TOKEN: TEST_ROLE_TOKEN,
  });
  expect(roleInTerminal.exitCode).toBe(CLI_EXIT_CODES.OK);
  expect(parseJson(roleInTerminal.stdout, ListAgentsOutputSchema).projects[0]?.agents[0]?.machineLabel).toBeNull();
});

it("blocks hardlink/symlink/copied owner credential, orca open in terminal, and FS errors as structured JSON in bin.ts", async () => {
  const { orcaHome, ownerCredPath } = await setupTempOrcaHome();
  const hardlinkPath = join(orcaHome, "hard-cred.json");
  await link(ownerCredPath, hardlinkPath);
  const loopA = join(orcaHome, "loop-a");
  const loopB = join(orcaHome, "loop-b");
  await symlink(loopB, loopA);
  await symlink(loopA, loopB);
  const noRead = join(orcaHome, "no-read.json");
  await writeFile(noRead, "{}\n", "utf8");
  await chmod(noRead, 0o000);
  cleanups.push(() => chmod(noRead, 0o600));

  const hardRun = await runBin(["ls"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    HC_TERMINAL_ID: "t7",
    ORCA_TOKEN_FILE: hardlinkPath,
  });
  expect(hardRun.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(parseJson(hardRun.stderr, CliErrSchema).error.code).toBe("UNAUTHORIZED");

  for (const badFile of [loopA, orcaHome, noRead]) {
    const fsRun = await runBin(["ls"], {
      HOME: orcaHome,
      ORCA_HOME: orcaHome,
      HC_TERMINAL_ID: "t7",
      ORCA_TOKEN_FILE: badFile,
    });
    expect(fsRun.exitCode).toBe(CLI_EXIT_CODES.AUTH);
    expect(parseJson(fsRun.stderr, CliErrSchema).error.detailKey).toBe(
      CLI_DETAIL_I18N_KEYS.CREDENTIAL_UNREADABLE,
    );
  }

  const openInTerminal = await runBin(["open"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    HC_TERMINAL_ID: "t7",
    ORCA_TOKEN: TEST_OWNER_TOKEN,
  });
  expect(openInTerminal.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(parseJson(openInTerminal.stderr, CliErrSchema).error.detailKey).toBe(
    CLI_DETAIL_I18N_KEYS.OPEN_DISALLOWED_IN_TERMINAL,
  );
});

it("spawns configured server entrypoint via orca serve without --host and refuses inside HC_TERMINAL_ID", async () => {
  const { orcaHome } = await setupTempOrcaHome();
  const stubServerPath = join(orcaHome, "stub-server.mjs");
  await writeFile(
    stubServerPath,
    'process.stdout.write(JSON.stringify({ port: process.env.ORCA_PORT, home: process.env.ORCA_HOME }) + "\\n");\n',
    "utf8",
  );

  const serveRun = await runBin(["serve", "--port", "49222"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_SERVER_ENTRY: stubServerPath,
  });
  expect(serveRun.exitCode).toBe(CLI_EXIT_CODES.OK);
  expect(
    parseJson(
      serveRun.stdout,
      z.strictObject({ port: z.string(), home: z.string() }),
    ),
  ).toEqual({ port: "49222", home: orcaHome });

  const hostRejected = await runBin(["serve", "--host", "0.0.0.0"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_SERVER_ENTRY: stubServerPath,
  });
  expect(hostRejected.exitCode).toBe(CLI_EXIT_CODES.USAGE);

  const serveInTerminal = await runBin(["serve"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_SERVER_ENTRY: stubServerPath,
    HC_TERMINAL_ID: "t7",
  });
  expect(serveInTerminal.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(parseJson(serveInTerminal.stderr, CliErrSchema).error.detailKey).toBe(
    CLI_DETAIL_I18N_KEYS.SERVE_DISALLOWED_IN_TERMINAL,
  );
});
