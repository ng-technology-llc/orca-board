import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { promisify } from "node:util";
import { parseJson } from "@orca-board/contract";
import {
  XDG_CONFIG_HOME_ENV,
  XDG_DATA_HOME_ENV,
  XDG_STATE_HOME_ENV,
} from "@orca-board/host-runtime";
import { assertIsolatedHcEnv, buildIsolatedHcEnv } from "./paths.ts";
import {
  HerdrObservedTerminalSchema,
  type HerdrObservedTerminal,
  type PracticeIsolationEnv,
} from "./types.ts";

const execFileAsync = promisify(execFile);

interface HcCommandOutcome {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

export interface LoopbackAuthStub {
  readonly baseUrl: string;
  close(): Promise<void>;
}

export interface PracticeHcDriver {
  serverStart(isolation: PracticeIsolationEnv): Promise<void>;
  serverStop(
    isolation: PracticeIsolationEnv,
  ): Promise<{ readonly stopped: boolean; readonly detail: string }>;
  runTerminal(params: {
    readonly isolation: PracticeIsolationEnv;
    readonly name: string;
    readonly cwd: string;
    readonly commandArgv: readonly string[];
  }): Promise<void>;
  getTerminal(
    isolation: PracticeIsolationEnv,
    name: string,
  ): Promise<HerdrObservedTerminal | null>;
  sendKeys(
    isolation: PracticeIsolationEnv,
    name: string,
    keys: readonly string[],
  ): Promise<HcCommandOutcome>;
  sendText(
    isolation: PracticeIsolationEnv,
    name: string,
    text: string,
  ): Promise<HcCommandOutcome>;
  killPid(pid: number, signal: NodeJS.Signals): boolean;
  purgeClaudeProject(
    workspaceDir: string,
    isolation: PracticeIsolationEnv,
  ): Promise<{ readonly ok: boolean; readonly detail: string }>;
  startLoopbackAuthStub(): Promise<LoopbackAuthStub>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface DefaultHcDriverOptions {
  readonly hcBin?: string;
  readonly claudeBin?: string;
  readonly sourceEnv?: Readonly<Record<string, string | undefined>>;
}

function readExecErrorField(err: unknown, key: "stdout" | "stderr"): string {
  if (typeof err === "object" && err !== null && key in err) {
    const val: unknown = Reflect.get(err, key);
    if (typeof val === "string") {
      return val;
    }
  }
  return "";
}

function readExecExitCode(err: unknown): number | null {
  if (typeof err === "object" && err !== null && "code" in err) {
    const val: unknown = Reflect.get(err, "code");
    if (typeof val === "number") {
      return val;
    }
  }
  return null;
}

async function execIsolatedHc(
  hcBin: string,
  isolation: PracticeIsolationEnv,
  sourceEnv: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
  timeoutMs: number,
): Promise<HcCommandOutcome> {
  const env = buildIsolatedHcEnv(isolation, sourceEnv);
  assertIsolatedHcEnv(env, isolation);
  try {
    const { stdout, stderr } = await execFileAsync(hcBin, [...args], {
      env,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
    return { ok: true, stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const stderr = readExecErrorField(err, "stderr");
    const stdout = readExecErrorField(err, "stdout");
    const exitCode = readExecExitCode(err);
    const fallback = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      stdout,
      stderr: stderr.length > 0 ? stderr : fallback,
      exitCode,
    };
  }
}

function handleAuthStubRequest(req: IncomingMessage, res: ServerResponse): void {
  req.resume();
  res.writeHead(401, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      type: "error",
      error: {
        type: "authentication_error",
        message: "OAuth token has expired. Please run /login.",
      },
    }),
  );
}

function listenLoopbackStub(): Promise<LoopbackAuthStub> {
  return new Promise<LoopbackAuthStub>((resolvePromise, rejectPromise) => {
    const server: Server = createServer(handleAuthStubRequest);
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        server.close();
        rejectPromise(new Error("Loopback auth stub failed to bind TCP port."));
        return;
      }
      const baseUrl = `http://127.0.0.1:${String(addr.port)}`;
      resolvePromise({
        baseUrl,
        close: () =>
          new Promise<void>((resolveClose) => {
            server.close(() => {
              resolveClose();
            });
          }),
      });
    });
  });
}

function sendSignalToPid(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ESRCH") {
      return false;
    }
    throw err;
  }
}

function delayMs(ms: number): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

async function execClaudePurge(
  claudeBin: string,
  workspaceDir: string,
  isolation: PracticeIsolationEnv,
  sourceEnv: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly ok: boolean; readonly detail: string }> {
  const env = buildIsolatedHcEnv(isolation, sourceEnv);
  env[XDG_CONFIG_HOME_ENV] = isolation.aiXdgConfigHome;
  env[XDG_DATA_HOME_ENV] = isolation.aiXdgDataHome;
  env[XDG_STATE_HOME_ENV] = isolation.aiXdgStateHome;
  env["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] = "1";
  try {
    await execFileAsync(claudeBin, ["purge", "--yes", workspaceDir], {
      env,
      timeout: 15000,
      maxBuffer: 512 * 1024,
    });
    return { ok: true, detail: "purged" };
  } catch (err: unknown) {
    const stderr = readExecErrorField(err, "stderr");
    const fallback = err instanceof Error ? err.message : String(err);
    return { ok: false, detail: stderr.length > 0 ? stderr.trim() : fallback };
  }
}

export function createDefaultHcDriver(
  options?: DefaultHcDriverOptions,
): PracticeHcDriver {
  const hcBin = options?.hcBin ?? "hc";
  const claudeBin = options?.claudeBin ?? "claude";
  const sourceEnv = options?.sourceEnv ?? process.env;
  const run = (
    isolation: PracticeIsolationEnv,
    args: readonly string[],
    timeoutMs: number,
  ): Promise<HcCommandOutcome> =>
    execIsolatedHc(hcBin, isolation, sourceEnv, args, timeoutMs);

  return {
    async serverStart(isolation) {
      const out = await run(isolation, ["server", "start"], 15000);
      if (!out.ok) {
        throw new Error(`Failed to start isolated hc server: ${out.stderr.trim()}`);
      }
    },
    async serverStop(isolation) {
      const out = await run(isolation, ["server", "stop"], 15000);
      return { stopped: out.ok, detail: out.ok ? "stopped" : out.stderr.trim() };
    },
    async runTerminal({ isolation, name, cwd, commandArgv }) {
      const args = [
        "run", "--bg", "--no-parent", "--outlive-parent",
        "--name", name, "--cwd", cwd, ...commandArgv,
      ];
      const out = await run(isolation, args, 15000);
      if (!out.ok) {
        throw new Error(`Failed to launch terminal "${name}": ${out.stderr.trim()}`);
      }
    },
    async getTerminal(isolation, name) {
      const out = await run(isolation, ["get", "--json", name], 10000);
      return out.ok ? parseJson(out.stdout, HerdrObservedTerminalSchema) : null;
    },
    sendKeys: (isolation, name, keys) =>
      run(isolation, ["keys", name, ...keys], 10000),
    sendText: (isolation, name, text) =>
      run(isolation, ["send", name, text], 15000),
    killPid: sendSignalToPid,
    purgeClaudeProject: (workspaceDir, isolation) =>
      execClaudePurge(claudeBin, workspaceDir, isolation, sourceEnv),
    startLoopbackAuthStub: listenLoopbackStub,
    sleep: delayMs,
    now: () => Date.now(),
  };
}
