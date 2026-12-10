// #343 验收预写，第 2 条前半：`orca run` 直接起 AI，不再返回 412、不再要求单独的 AI 电脑。
// 只看外面看得到的：真起后台（startServer，临时 ORCA_HOME、端口 0、进程内假 herdr-core，起终端的那一层换成只记录的假实现），
// 再真起命令行子进程 `orca run agy`（临时 HOME、ORCA_HOME，凭证文件放后台发的交办人凭证，ORCA_URL 指向这个后台）。
// 环境里没有任何别的电脑：以前没有 AI 电脑又没带确认开关时后台回 412，命令行退出码非 0。
// 另外直接请求起 AI 的接口（不带那个确认开关），也要 200，不能是 412。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts";
import type { HerdrClientPort, HerdrRunParams, HerdrTerminal } from "../adapters/herdr-types.ts";
import { startServer, type RunningServer } from "../index.ts";

const CLI_BIN = resolve(import.meta.dirname, "../../../cli/src/bin.ts");

const LaunchOutputSchema = z.looseObject({
  agentId: z.string(),
  machineCode: z.string(),
  hcAddress: z.string(),
  provider: z.string(),
});

const tempDirs: string[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.stop();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "orca-acceptance-343-launch-"));
  tempDirs.push(root);
  return root;
}

function createStubHerdrClient(): HerdrClientPort {
  return {
    start: async (handlers) => {
      await handlers.onSnapshot({ source: "initial", seq: 1, terminals: [], machines: [] });
    },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: () => Promise.reject(new Error("no remote machines in this test")),
  };
}

function createRecordingDispatch(runs: HerdrRunParams[]): HerdrDispatchPort {
  return {
    runTerminal: (params) => {
      runs.push(params);
      const terminal: HerdrTerminal = {
        address: `t${String(40 + runs.length)}`,
        name: params.name ?? "launched",
        parent: null,
        labels: {},
        argv: [...params.argv],
        cwd: params.cwd ?? "/srv/acceptance-343",
        state: "live",
        created_ms: Date.parse("2026-12-09T09:00:00.000Z"),
        title: "",
        turn: 0,
        reported: false,
      };
      return Promise.resolve(terminal);
    },
    sendToTerminal: () => Promise.reject(new Error("send is not used in this test")),
  };
}

async function startTestServer(runs: HerdrRunParams[]): Promise<RunningServer> {
  const root = makeRoot();
  const orcaHome = join(root, "orca-home");
  const homeDir = join(root, "home");
  mkdirSync(orcaHome, { recursive: true, mode: 0o700 });
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const server = await startServer({
    configOptions: { env: { ORCA_HOME: orcaHome, ORCA_PORT: "0" }, homeDir },
    herdrClient: createStubHerdrClient(),
    herdrDispatch: createRecordingDispatch(runs),
  });
  servers.push(server);
  return server;
}

interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runOrca(args: readonly string[], server: RunningServer): Promise<RunResult> {
  const root = makeRoot();
  const orcaHome = join(root, "orca-home");
  const cwd = join(root, "work");
  mkdirSync(join(orcaHome, "config"), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, "home"), { recursive: true, mode: 0o700 });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(orcaHome, "config", "owner-credential.json"), `${JSON.stringify({ token: server.ownerToken })}\n`, { mode: 0o600 });
  return new Promise<RunResult>((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [CLI_BIN, ...args], {
      cwd,
      env: { PATH: process.env["PATH"], HOME: join(root, "home"), ORCA_HOME: orcaHome, ORCA_URL: server.baseUrl },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.once("error", rejectPromise);
    child.once("exit", (code) => {
      resolvePromise({ exitCode: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    });
  });
}

it("criterion 2：没有别的电脑时 `orca run agy` 直接起 AI（退出码 0，后台真的去起了终端），不再回 412", async () => {
  const runs: HerdrRunParams[] = [];
  const server = await startTestServer(runs);
  const res = await runOrca(["run", "agy"], server);
  expect(res.exitCode, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`).toBe(0);
  const output = parseJson(res.stdout, LaunchOutputSchema);
  expect(output.provider).toBe("agy");
  expect(output.machineCode).toBe("m1");
  expect(runs).toHaveLength(1);
  expect(runs[0]?.argv[0]).toBe("agy");
});

it("criterion 2：起 AI 的接口不带确认开关也直接起（200），不再回 412", async () => {
  const runs: HerdrRunParams[] = [];
  const server = await startTestServer(runs);
  const res = await fetch(`${server.baseUrl}/api/agents/launch`, {
    method: "POST",
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${server.ownerToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ provider: "agy", args: [], cwd: "/srv/acceptance-343/work" }),
  });
  const text = await res.text();
  expect(res.status, text).not.toBe(412);
  expect(res.status, text).toBe(200);
  expect(parseJson(text, LaunchOutputSchema).machineCode).toBe("m1");
  expect(runs).toHaveLength(1);
});
