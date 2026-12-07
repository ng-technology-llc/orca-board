import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import type { CliFetchFn } from "./client.ts";
import { defaultFileExists } from "./fs-defaults.ts";

export interface CommandExecResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly spawnErrorCode: string | null;
}

export interface ServicePlatformAdapter {
  readonly platform: NodeJS.Platform;
  readonly execPath: string;
  getUid(): number | null;
  runCommand(
    bin: string,
    args: readonly string[],
    timeoutMs: number,
  ): Promise<CommandExecResult>;
  writeFileAtomic(filePath: string, content: string, mode: number): Promise<void>;
  removeFileIfExists(filePath: string): Promise<boolean>;
  fileExists(filePath: string): Promise<boolean>;
  readonly fetchImpl: CliFetchFn;
  sleep(ms: number): Promise<void>;
  nowMs(): number;
}

export interface HealthProbeResult {
  readonly reachable: boolean;
  readonly ok: boolean;
  readonly shuttingDown: boolean;
  readonly pid: number | null;
  readonly startedAt: string | null;
  readonly contractVersion: string | null;
}

const HealthPayloadSchema = z.object({
  ok: z.boolean(),
  shuttingDown: z.boolean().optional(),
  contractVersion: z.string().optional(),
  pid: z.number().int().positive().optional(),
  startedAt: z.string().optional(),
});

function defaultRunCommand(
  bin: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<CommandExecResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(bin, [...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const finish = (res: CommandExecResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(res);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (err: NodeJS.ErrnoException) => {
      finish({
        exitCode: null,
        stdout,
        stderr: err.message,
        timedOut,
        spawnErrorCode: typeof err.code === "string" ? err.code : "SPAWN_ERROR",
      });
    });
    child.once("close", (code: number | null) => {
      finish({ exitCode: code, stdout, stderr, timedOut, spawnErrorCode: null });
    });
  });
}

async function defaultWriteFileAtomic(
  filePath: string,
  content: string,
  mode: number,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmpPath, content, { encoding: "utf8", mode });
    await chmod(tmpPath, mode);
    await rename(tmpPath, filePath);
  } catch (err: unknown) {
    try {
      await unlink(tmpPath);
    } catch (cleanupErr: unknown) {
      if (!(cleanupErr instanceof Error && "code" in cleanupErr && cleanupErr.code === "ENOENT")) {
        throw cleanupErr;
      }
    }
    throw err;
  }
}

async function defaultRemoveFileIfExists(filePath: string): Promise<boolean> {
  try {
    await unlink(filePath);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return false;
    }
    throw err;
  }
}

export function createDefaultServicePlatformAdapter(
  overrides?: Partial<ServicePlatformAdapter>,
): ServicePlatformAdapter {
  return {
    platform: overrides?.platform ?? process.platform,
    execPath: overrides?.execPath ?? process.execPath,
    getUid:
      overrides?.getUid ??
      (() => (typeof process.getuid === "function" ? process.getuid() : null)),
    runCommand: overrides?.runCommand ?? defaultRunCommand,
    writeFileAtomic: overrides?.writeFileAtomic ?? defaultWriteFileAtomic,
    removeFileIfExists: overrides?.removeFileIfExists ?? defaultRemoveFileIfExists,
    fileExists: overrides?.fileExists ?? defaultFileExists,
    fetchImpl: overrides?.fetchImpl ?? fetch,
    sleep:
      overrides?.sleep ??
      ((ms: number) =>
        new Promise<void>((resolveSleep) => {
          setTimeout(resolveSleep, ms);
        })),
    nowMs: overrides?.nowMs ?? (() => Date.now()),
  };
}

export async function probeServerHealth(
  baseUrl: string,
  fetchImpl: CliFetchFn,
): Promise<HealthProbeResult> {
  try {
    const req = new Request(`${baseUrl}/health`, {
      method: "GET",
      signal: AbortSignal.timeout(1500),
    });
    const res = await fetchImpl(req);
    const text = await res.text();
    const parsed = parseJson(text, HealthPayloadSchema);
    return {
      reachable: true,
      ok: res.status === 200 && parsed.ok,
      shuttingDown: parsed.shuttingDown ?? false,
      pid: parsed.pid ?? null,
      startedAt: parsed.startedAt ?? null,
      contractVersion: parsed.contractVersion ?? null,
    };
  } catch (err: unknown) {
    const unreachable = err instanceof Error ? err.message : String(err);
    return {
      reachable: unreachable.length < 0,
      ok: false,
      shuttingDown: false,
      pid: null,
      startedAt: null,
      contractVersion: null,
    };
  }
}

export async function waitForServiceReady(params: {
  readonly baseUrl: string;
  readonly adapter: ServicePlatformAdapter;
  readonly timeoutMs: number;
  readonly previousPid: number | null;
}): Promise<HealthProbeResult> {
  const deadline = params.adapter.nowMs() + params.timeoutMs;
  for (;;) {
    const probe = await probeServerHealth(params.baseUrl, params.adapter.fetchImpl);
    const pidAdvanced =
      params.previousPid === null || (probe.pid !== null && probe.pid !== params.previousPid);
    if (probe.ok && !probe.shuttingDown && pidAdvanced) {
      return probe;
    }
    if (params.adapter.nowMs() >= deadline) {
      return probe;
    }
    await params.adapter.sleep(100);
  }
}

export interface ParsedSystemdShow {
  readonly loadState: string;
  readonly activeState: string;
  readonly subState: string;
  readonly unitFileState: string;
  readonly mainPid: number | null;
  readonly execMainStatus: number | null;
}

export function parseSystemctlShowOutput(stdout: string): ParsedSystemdShow {
  const map = new Map<string, string>();
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const eqIdx = rawLine.indexOf("=");
    if (eqIdx <= 0) continue;
    map.set(rawLine.slice(0, eqIdx).trim(), rawLine.slice(eqIdx + 1).trim());
  }
  const parsedPid = Number.parseInt(map.get("MainPID") ?? "", 10);
  const parsedExit = Number.parseInt(map.get("ExecMainStatus") ?? "", 10);
  return {
    loadState: map.get("LoadState") ?? "unknown",
    activeState: map.get("ActiveState") ?? "unknown",
    subState: map.get("SubState") ?? "unknown",
    unitFileState: map.get("UnitFileState") ?? "unknown",
    mainPid: Number.isInteger(parsedPid) && parsedPid > 0 ? parsedPid : null,
    execMainStatus: Number.isInteger(parsedExit) ? parsedExit : null,
  };
}

export function parseLingerOutput(stdout: string): boolean | null {
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed === "Linger=yes") return true;
    if (trimmed === "Linger=no") return false;
  }
  return null;
}

export interface ParsedLaunchctlPrint {
  readonly state: string;
  readonly pid: number | null;
  readonly lastExitCode: number | null;
}

export function parseLaunchctlPrintOutput(stdout: string): ParsedLaunchctlPrint {
  let state = "unknown";
  let pid: number | null = null;
  let lastExitCode: number | null = null;
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (state === "unknown" && trimmed.startsWith("state = ")) {
      state = trimmed.slice("state = ".length).trim();
    } else if (pid === null && trimmed.startsWith("pid = ")) {
      const parsed = Number.parseInt(trimmed.slice("pid = ".length).trim(), 10);
      if (Number.isInteger(parsed) && parsed > 0) pid = parsed;
    } else if (lastExitCode === null && trimmed.startsWith("last exit code = ")) {
      const val = trimmed.slice("last exit code = ".length).trim();
      if (/^-?\d+$/u.test(val)) lastExitCode = Number.parseInt(val, 10);
    }
  }
  return { state, pid, lastExitCode };
}
