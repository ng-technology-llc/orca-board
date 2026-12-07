import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ListDevicesOutputSchema,
  RevokeDeviceOutputSchema,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { CLI_EXIT_CODES } from "./exit-codes.ts";
import { TEST_OWNER_TOKEN } from "./fake-backend.integration-helper.ts";
import {
  TEST_DEVICE_ID_1,
  TEST_DEVICE_ID_2,
  startFakeSegment2Backend,
} from "./fake-segment2-backend.integration-helper.ts";
import { CLI_DETAIL_I18N_KEYS } from "./messages.ts";

const BIN_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "bin.ts");
const CliErrSchema = z.object({
  error: z.object({
    code: z.string(),
    aiHint: z.string(),
    detailKey: z.string().optional(),
  }),
});
const TailscaleCheckSchema = z.object({
  ready: z.boolean(),
  boardUrl: z.string().nullable(),
  suggestedCommands: z.array(z.string()),
});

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
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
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

async function setupOrcaHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orca-cli-seg2-e2e-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "config"), { recursive: true });
  await writeFile(
    join(dir, "config", "owner-credential.json"),
    `${JSON.stringify({ token: TEST_OWNER_TOKEN })}\n`,
    "utf8",
  );
  return dir;
}

async function createFakeTailscaleBin(
  statusJson: string,
  serveJson: string,
): Promise<string> {
  const binDir = await mkdtemp(join(tmpdir(), "orca-ts-shim-"));
  cleanups.push(() => rm(binDir, { recursive: true, force: true }));
  const scriptPath = join(binDir, "tailscale");
  const script = [
    "#!/bin/sh",
    'if [ "$1" = "status" ] && [ "$2" = "--json" ]; then',
    `  printf '%s\\n' '${statusJson.replace(/'/gu, "'\\''")}'`,
    "  exit 0",
    "fi",
    'if [ "$1" = "serve" ] && [ "$2" = "status" ] && [ "$3" = "--json" ]; then',
    `  printf '%s\\n' '${serveJson.replace(/'/gu, "'\\''")}'`,
    "  exit 0",
    "fi",
    'echo "unexpected mutating tailscale invocation: $*" >&2',
    "exit 99",
  ].join("\n");
  await writeFile(scriptPath, `${script}\n`, "utf8");
  await chmod(scriptPath, 0o755);
  return binDir;
}

it("runs real orca binary for device ls, device revoke, and enforces herdr-core terminal and TTY guards on orca pair", async () => {
  const orcaHome = await setupOrcaHome();
  const backend = await startFakeSegment2Backend();
  cleanups.push(() => backend.close());

  const pairInTerminal = await runBin(["pair"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
    HC_TERMINAL_ID: "t9",
  });
  expect(pairInTerminal.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(parseJson(pairInTerminal.stderr, CliErrSchema).error.detailKey).toBe(
    CLI_DETAIL_I18N_KEYS.PAIR_DISALLOWED_IN_TERMINAL,
  );

  const pairNoTty = await runBin(["pair"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
  });
  expect(pairNoTty.exitCode).toBe(CLI_EXIT_CODES.USAGE);
  expect(pairNoTty.stdout).toBe("");
  expect(parseJson(pairNoTty.stderr, CliErrSchema).error.detailKey).toBe(
    CLI_DETAIL_I18N_KEYS.PAIR_REQUIRES_TTY,
  );
  expect(backend.requests).toHaveLength(0);

  const deviceInTerminal = await runBin(["device", "ls"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
    HC_TERMINAL_ID: "t9",
  });
  expect(deviceInTerminal.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(backend.requests).toHaveLength(0);

  const lsRes = await runBin(["device", "ls"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
  });
  expect(lsRes.exitCode).toBe(CLI_EXIT_CODES.OK);
  expect(parseJson(lsRes.stdout, ListDevicesOutputSchema).devices).toHaveLength(2);

  const revokeRes = await runBin(["device", "revoke", TEST_DEVICE_ID_1], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
  });
  expect(revokeRes.exitCode).toBe(CLI_EXIT_CODES.OK);
  expect(parseJson(revokeRes.stdout, RevokeDeviceOutputSchema).deviceId).toBe(
    TEST_DEVICE_ID_1,
  );

  const lsAfter = await runBin(["device", "ls"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    ORCA_URL: backend.baseUrl,
  });
  expect(parseJson(lsAfter.stdout, ListDevicesOutputSchema).devices.map((d) => d.id)).toEqual([
    TEST_DEVICE_ID_2,
  ]);
});

it("runs real orca tailscale check against isolated read-only tailscale shim for ready and unconfigured states", async () => {
  const orcaHome = await setupOrcaHome();
  const statusJson = JSON.stringify({
    BackendState: "Running",
    MagicDNSSuffix: "tailnet.example",
    CurrentTailnet: { MagicDNSEnabled: true },
    CertDomains: ["m1.tailnet.example"],
    Self: { DNSName: "m1.tailnet.example." },
  });
  const readyServeJson = JSON.stringify({
    TCP: { "443": { HTTPS: true } },
    Web: {
      "m1.tailnet.example:443": {
        Handlers: { "/": { Proxy: "http://127.0.0.1:49222" } },
      },
    },
  });

  const readyBin = await createFakeTailscaleBin(statusJson, readyServeJson);
  const readyRun = await runBin(["tailscale", "check", "--port", "49222"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    PATH: `${readyBin}:${process.env["PATH"] ?? ""}`,
  });
  expect(readyRun.exitCode).toBe(CLI_EXIT_CODES.OK);
  const readyData = parseJson(readyRun.stdout, TailscaleCheckSchema);
  expect(readyData.ready).toBe(true);
  expect(readyData.boardUrl).toBe("https://m1.tailnet.example");

  const emptyBin = await createFakeTailscaleBin(statusJson, "{}");
  const notReadyRun = await runBin(["tailscale", "check", "--port", "49222"], {
    HOME: orcaHome,
    ORCA_HOME: orcaHome,
    PATH: `${emptyBin}:${process.env["PATH"] ?? ""}`,
  });
  expect(notReadyRun.exitCode).toBe(CLI_EXIT_CODES.ERROR);
  const notReadyData = parseJson(notReadyRun.stdout, TailscaleCheckSchema);
  expect(notReadyData.ready).toBe(false);
  expect(notReadyData.suggestedCommands).toEqual([
    "tailscale serve --bg http://127.0.0.1:49222",
  ]);
});
