import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runPracticeCli } from "./cli.ts";
import { buildPracticeEnvScript, formatPracticeChecklist } from "./format.ts";
import type { PracticeHcDriver } from "./hc-driver.ts";
import { runPracticeDown, runPracticeStatus, runPracticeUp } from "./orchestrator.ts";
import type { HerdrObservedTerminal, PracticeWorkspaces } from "./types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface SimulatedProcess {
  readonly commandArgv: readonly string[];
  readonly cwd: string;
  readonly provider: "claude_code" | "agy";
  terminal: HerdrObservedTerminal;
}

function getFlagValue(argv: readonly string[], flag: string): string | null {
  const idx = argv.indexOf(flag);
  return idx >= 0 ? (argv[idx + 1] ?? null) : null;
}

function createBehaviorProcess(
  name: string,
  cwd: string,
  commandArgv: readonly string[],
  pid: number,
): SimulatedProcess {
  const isAgy = commandArgv.includes("agy");
  const provider = isAgy ? "agy" : "claude_code";
  const app = isAgy ? "antigravity" : "claude-code";
  const isUnreported = isAgy
    ? commandArgv.includes("AGY_CLI_OSC7501=off")
    : commandArgv.includes("CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1");
  const settingsRaw = getFlagValue(commandArgv, "--settings") ?? "";
  const agyPreTrusted = isAgy && settingsRaw.includes(JSON.stringify(cwd));
  const initialStatus = isUnreported
    ? null
    : agyPreTrusted
      ? { app, state: "idle" as const }
      : { app, state: "blocked" as const, kind: "permission", msg: "Trust this folder?" };

  return {
    commandArgv,
    cwd,
    provider,
    terminal: {
      address: `t${String(pid)}`,
      name,
      state: "live",
      pid,
      cwd,
      reported: !isUnreported,
      turn: 0,
      status: initialStatus,
    },
  };
}

function handlePromptByBehavior(
  proc: SimulatedProcess,
  text: string,
  activeAuthStubUrl: string | null,
): HerdrObservedTerminal {
  const cur = proc.terminal;
  const app = proc.provider === "agy" ? "antigravity" : "claude-code";
  if (text === "/exit") {
    return { ...cur, state: "finished", exit_code: 0, signal: null, status: null };
  }
  const authBase = proc.commandArgv.find((a) => a.startsWith("ANTHROPIC_BASE_URL="));
  if (authBase !== undefined && activeAuthStubUrl !== null && authBase === `ANTHROPIC_BASE_URL=${activeAuthStubUrl}`) {
    return { ...cur, turn: 1, status: { app, state: "blocked", kind: "auth", msg: "401" } };
  }
  const modelFlag = getFlagValue(proc.commandArgv, "--model");
  if ((modelFlag !== null && modelFlag.includes("nonexistent")) || proc.commandArgv.includes("HTTPS_PROXY=http://127.0.0.1:1")) {
    return { ...cur, turn: 1, status: { app, state: "error", msg: "model/proxy error" } };
  }
  if (getFlagValue(proc.commandArgv, "--mode") === "plan") {
    return { ...cur, turn: 1, status: { app, state: "blocked", kind: "permission", msg: "Approve plan" } };
  }
  if (getFlagValue(proc.commandArgv, "--permission-mode") === "default" && text.includes("touch ")) {
    return { ...cur, turn: 1, status: { app, state: "blocked", kind: "permission", msg: "approve Bash" } };
  }
  if ((proc.commandArgv.includes("Bash(sleep *)") || proc.commandArgv.includes("--dangerously-skip-permissions")) && text.includes("sleep ")) {
    return { ...cur, status: { app, state: "working", msg: "sleep" } };
  }
  if (text.includes("AskUserQuestion") || text.includes("ask_question")) {
    return { ...cur, turn: 1, status: { app, state: "blocked", kind: "question", msg: "Option A or B" } };
  }
  if (text.includes("READY")) {
    return { ...cur, turn: 1, status: { app, state: "done", msg: "READY" } };
  }
  return cur;
}

function applyTrustKeys(
  procs: Map<string, SimulatedProcess>,
  name: string,
  keys: readonly string[],
): void {
  const proc = procs.get(name);
  const validKeys =
    proc?.provider === "claude_code"
      ? keys.join(",") === "down,enter"
      : keys.join(",") === "enter";
  if (proc !== undefined && validKeys) {
    const app = proc.provider === "agy" ? "antigravity" : "claude-code";
    proc.terminal = { ...proc.terminal, reported: true, status: { app, state: "idle" } };
  }
}

function applyProcessKill(
  procs: Map<string, SimulatedProcess>,
  pid: number,
  signal: NodeJS.Signals,
): boolean {
  for (const proc of procs.values()) {
    if (proc.terminal.pid === pid) {
      proc.terminal = {
        ...proc.terminal,
        state: "finished",
        signal: signal === "SIGKILL" ? 9 : 15,
        exit_code: null,
        status: null,
      };
      return true;
    }
  }
  return false;
}

function createBehaviorDriver(): {
  readonly driver: PracticeHcDriver;
  readonly stoppedSessions: string[];
  readonly purgedDirs: string[];
  readonly authStubClosed: () => boolean;
} {
  const procs = new Map<string, SimulatedProcess>();
  const stoppedSessions: string[] = [];
  const purgedDirs: string[] = [];
  let nextPid = 40000;
  let nowMs = 1_760_000_000_000;
  let activeStubUrl: string | null = null;
  let stubClosed = false;

  const driver: PracticeHcDriver = {
    serverStart: () => Promise.resolve(),
    serverStop(isolation) {
      stoppedSessions.push(isolation.hcSession);
      return Promise.resolve({ stopped: true, detail: "stopped" });
    },
    runTerminal({ name, cwd, commandArgv }) {
      const pid = nextPid;
      nextPid += 1;
      procs.set(name, createBehaviorProcess(name, cwd, commandArgv, pid));
      return Promise.resolve();
    },
    getTerminal: (iso, name) =>
      Promise.resolve(iso.hcSession.length > 0 ? (procs.get(name)?.terminal ?? null) : null),
    sendKeys(iso, name, keys) {
      if (iso.hcSession.length > 0) applyTrustKeys(procs, name, keys);
      return Promise.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
    },
    sendText(iso, name, text) {
      const proc = iso.hcSession.length > 0 ? procs.get(name) : undefined;
      if (proc !== undefined) {
        proc.terminal = handlePromptByBehavior(proc, text, activeStubUrl);
      }
      return Promise.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
    },
    killPid: (pid, signal) => applyProcessKill(procs, pid, signal),
    purgeClaudeProject(workspaceDir) {
      purgedDirs.push(workspaceDir);
      return Promise.resolve({ ok: true, detail: "purged" });
    },
    startLoopbackAuthStub: () => {
      activeStubUrl = "http://127.0.0.1:49999";
      return Promise.resolve({
        baseUrl: activeStubUrl,
        close: () => { activeStubUrl = null; stubClosed = true; return Promise.resolve(); },
      });
    },
    sleep: (ms) => { nowMs += ms; return Promise.resolve(); },
    now: () => nowMs,
  };

  return { driver, stoppedSessions, purgedDirs, authStubClosed: () => stubClosed };
}

function makeFakeWorkspaces(dir: string): Promise<PracticeWorkspaces> {
  return Promise.resolve({
    runId: "unit0001",
    runDir: `${dir}/runs/unit0001`,
    repoDir: `${dir}/runs/unit0001/snack-calc`,
    worktreeDir: `${dir}/runs/unit0001/snack-calc-wt`,
    outsideDir: `${dir}/runs/unit0001/scratch-notes`,
    repoProjectName: "snack-calc",
    outsideProjectName: "scratch-notes",
  });
}

describe("practice orchestrator lifecycle and CLI dispatch", () => {
  it("drives all 19 scenarios purely from launch argv/keys/prompts and purges claude projects on down", async () => {
    const rootDir = join(makeTempDir("orca-practice-unit-"), "ws");
    const { driver, stoppedSessions, purgedDirs, authStubClosed } =
      createBehaviorDriver();

    const manifest = await runPracticeUp({
      rootDir,
      homeDir: "/tmp/fake-home",
      driver,
      pollIntervalMs: 10,
      timeoutMs: 1000,
      pathExists: () => false,
      createFixture: ({ rootDir: dir }) => makeFakeWorkspaces(dir),
    });

    expect(manifest.terminals).toHaveLength(19);
    expect(manifest.terminals.every((t) => t.observed.matchedExpectation)).toBe(true);
    expect(authStubClosed()).toBe(true);

    const checklist = formatPracticeChecklist(manifest);
    expect(checklist).toContain("Checklist (19/19 matched):");
    expect(buildPracticeEnvScript(manifest.isolation)).toContain("ORCA_DATA_DIR");

    const refreshed = await runPracticeStatus({ rootDir, driver });
    expect(refreshed.terminals.every((t) => t.observed.matchedExpectation)).toBe(true);

    const down = await runPracticeDown({ rootDir, driver });
    expect(down.removedDir).toBe(true);
    expect(stoppedSessions).toContain(manifest.isolation.hcSession);
    expect(purgedDirs).toEqual([
      manifest.workspaces.repoDir,
      manifest.workspaces.worktreeDir,
      manifest.workspaces.outsideDir,
    ]);
  });

  it("prints help cleanly via runPracticeCli", async () => {
    const { driver } = createBehaviorDriver();
    let helpOut = "";
    const code = await runPracticeCli(["help"], {
      env: {},
      homeDir: "/tmp/fake-home",
      driver,
      writeStdout: (text) => {
        helpOut += text;
      },
      writeStderr: () => {
        // expected empty stderr for help
      },
    });
    expect(code).toBe(0);
    expect(helpOut).toContain("orca-practice");
  });
});
