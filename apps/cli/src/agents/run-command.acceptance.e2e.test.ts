// #298 验收预写，第 2 条：`orca run` 照旧接受 `--allow-unisolated`，行为不变。
// 守护用：改之前就该过，改之后也必须照样过。
// 真起 bin.ts 子进程，后台换成只记录请求的本地假后台，看外面看得到的三样：
// 帮助里有这个选项；带上它时发给后台的启动请求里 allowUnisolatedFallback 为 true、其余字段照常；
// 不带它、或把它写在 provider 后面（原样转给 provider）时不会打开这个开关。
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

const BIN_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../bin.ts");
const OWNER_TOKEN = "owner_token_298acceptance0123456789abcdef0123";

const LAUNCH_OUTPUT = {
  agentId: "m1:t9",
  terminalId: "m1:t9",
  machineCode: "m1",
  hcAddress: "t9",
  provider: "agy",
  hookInstalled: false,
  credentialExpiresAt: null,
} as const;

const LaunchBodySchema = z.looseObject({
  provider: z.string(),
  args: z.array(z.string()),
  isWorkerRole: z.boolean().optional(),
  allowUnisolatedFallback: z.boolean().optional(),
});

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | undefined;
  readonly body: string;
}

interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function startRecordingBackend(): Promise<{ readonly baseUrl: string; readonly requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const auth = req.headers["authorization"];
      requests.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        authorization: typeof auth === "string" ? auth : undefined,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (req.method === "POST" && (req.url ?? "").startsWith("/api/agents/launch")) {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(LAUNCH_OUTPUT));
        return;
      }
      res.statusCode = 404;
      res.end("Not Found");
    });
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      resolveListen();
    });
  });
  cleanups.push(
    () =>
      new Promise<void>((resolveClose) => {
        server.close(() => {
          resolveClose();
        });
      }),
  );
  const addr: AddressInfo | string | null = server.address();
  if (addr === null || typeof addr === "string") throw new Error("假后台没拿到 TCP 端口");
  return { baseUrl: `http://127.0.0.1:${String(addr.port)}`, requests };
}

async function makeOrcaHome(): Promise<{ readonly root: string; readonly orcaHome: string; readonly cwd: string }> {
  const root = await mkdtemp(join(tmpdir(), "orca-acceptance-298-run-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const orcaHome = join(root, "orca-home");
  const cwd = join(root, "work");
  await mkdir(join(orcaHome, "config"), { recursive: true });
  await mkdir(join(root, "home"), { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(
    join(orcaHome, "config", "owner-credential.json"),
    `${JSON.stringify({ token: OWNER_TOKEN })}\n`,
    "utf8",
  );
  return { root, orcaHome, cwd };
}

async function runOrca(args: readonly string[], backendUrl: string): Promise<RunResult> {
  const ws = await makeOrcaHome();
  return new Promise<RunResult>((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [BIN_PATH, ...args], {
      cwd: ws.cwd,
      env: {
        PATH: process.env["PATH"],
        HOME: join(ws.root, "home"),
        ORCA_HOME: ws.orcaHome,
        ORCA_URL: backendUrl,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.once("error", rejectPromise);
    child.once("exit", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

function launchBodies(requests: readonly RecordedRequest[]): ReadonlyArray<z.infer<typeof LaunchBodySchema>> {
  return requests
    .filter((r) => r.method === "POST" && r.url.startsWith("/api/agents/launch"))
    .map((r) => parseJson(r.body, LaunchBodySchema));
}

it("#298 第 2 条（守护）：orca run --help 退出码 0，选项里仍有 --allow-unisolated", async () => {
  const backend = await startRecordingBackend();
  const res = await runOrca(["run", "--help"], backend.baseUrl);
  expect(res.exitCode, res.stderr).toBe(0);
  expect(res.stdout).toMatch(/^\s+--allow-unisolated\s/mu);
  expect(backend.requests).toEqual([]);
});

it("#298 第 2 条（守护）：orca run --allow-unisolated agy -- … 照常启动，请求里 allowUnisolatedFallback 为 true，provider 参数原样转发", async () => {
  const backend = await startRecordingBackend();
  const res = await runOrca(
    ["run", "--allow-unisolated", "agy", "--", "--model", "Gemini 4 Neon"],
    backend.baseUrl,
  );
  expect(res.exitCode, res.stderr).toBe(0);
  expect(parseJson(res.stdout, z.record(z.string(), z.unknown()))).toEqual(LAUNCH_OUTPUT);
  const bodies = launchBodies(backend.requests);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    provider: "agy",
    args: ["--model", "Gemini 4 Neon"],
    isWorkerRole: false,
    allowUnisolatedFallback: true,
  });
  const launchReq = backend.requests.find((r) => r.url.startsWith("/api/agents/launch"));
  expect(launchReq?.authorization).toBe(`Bearer ${OWNER_TOKEN}`);
});

it("#298 第 2 条（守护）：--allow-unisolated 可与 --worker 等前置选项任意排序，照样打开开关", async () => {
  const backend = await startRecordingBackend();
  const res = await runOrca(
    ["run", "--worker", "--allow-unisolated", "--name", "w298", "claude", "--permission-mode", "default"],
    backend.baseUrl,
  );
  expect(res.exitCode, res.stderr).toBe(0);
  const bodies = launchBodies(backend.requests);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    provider: "claude_code",
    args: ["--permission-mode", "default"],
    isWorkerRole: true,
    allowUnisolatedFallback: true,
    name: "w298",
  });
});

it("#298 第 2 条（守护）：不带 --allow-unisolated 不打开开关；写在 provider 后面时原样转给 provider、也不打开开关", async () => {
  const backend = await startRecordingBackend();
  const plain = await runOrca(["run", "agy"], backend.baseUrl);
  expect(plain.exitCode, plain.stderr).toBe(0);
  const afterProvider = await runOrca(["run", "agy", "--allow-unisolated"], backend.baseUrl);
  expect(afterProvider.exitCode, afterProvider.stderr).toBe(0);

  const bodies = launchBodies(backend.requests);
  expect(bodies).toHaveLength(2);
  expect(bodies[0]?.args).toEqual([]);
  expect(bodies[0]?.allowUnisolatedFallback ?? false).toBe(false);
  expect(bodies[1]?.args).toEqual(["--allow-unisolated"]);
  expect(bodies[1]?.allowUnisolatedFallback ?? false).toBe(false);
});
