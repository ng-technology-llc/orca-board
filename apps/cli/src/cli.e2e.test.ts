import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  error: z.object({ code: z.string(), detailKey: z.string().optional() }),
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

async function setupTempOrcaHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orca-cli-e2e-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "data"), { recursive: true });
  await writeFile(join(dir, "data", "owner-token"), `${TEST_OWNER_TOKEN}\n`, "utf8");
  return dir;
}

it("runs real orca binary for --version, ls, and proves HC_TERMINAL_ID isolation across process boundary", async () => {
  const orcaHome = await setupTempOrcaHome();
  const backend = await startFakeContractBackend();
  cleanups.push(() => backend.close());

  const versionRun = await runBin(["--version"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
  });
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
  const ownerData = parseJson(ownerRun.stdout, ListAgentsOutputSchema);
  expect(ownerData.projects[0]?.agents[0]?.machineLabel).toBe("workstation");

  const blockedInTerminal = await runBin(["ls"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
    HC_TERMINAL_ID: "t7",
  });
  expect(blockedInTerminal.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(blockedInTerminal.stdout).toBe("");
  const blockedErr = parseJson(blockedInTerminal.stderr, CliErrSchema);
  expect(blockedErr.error.code).toBe("UNAUTHORIZED");
  expect(blockedErr.error.detailKey).toBe(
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
  const roleData = parseJson(roleInTerminal.stdout, ListAgentsOutputSchema);
  expect(roleData.projects[0]?.agents[0]?.machineLabel).toBeNull();
});

it("spawns the configured server entrypoint via orca serve and refuses inside HC_TERMINAL_ID", async () => {
  const orcaHome = await setupTempOrcaHome();
  const stubServerPath = join(orcaHome, "stub-server.mjs");
  await writeFile(
    stubServerPath,
    'process.stdout.write(JSON.stringify({ host: process.env.ORCA_HOST, port: process.env.ORCA_PORT, home: process.env.ORCA_HOME }) + "\\n");\n',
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
      z.strictObject({ host: z.string(), port: z.string(), home: z.string() }),
    ),
  ).toEqual({ host: "127.0.0.1", port: "49222", home: orcaHome });

  const serveInTerminal = await runBin(["serve"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_SERVER_ENTRY: stubServerPath,
    HC_TERMINAL_ID: "t7",
  });
  expect(serveInTerminal.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  const err = parseJson(serveInTerminal.stderr, CliErrSchema);
  expect(err.error.code).toBe("FORBIDDEN");
  expect(err.error.detailKey).toBe(CLI_DETAIL_I18N_KEYS.SERVE_DISALLOWED_IN_TERMINAL);
});
