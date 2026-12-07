import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runPracticeCli } from "./cli.ts";
import { buildPracticeEnvScript, formatPracticeChecklist } from "./format.ts";
import type { PracticeHcDriver } from "./hc-driver.ts";
import { runPracticeDown, runPracticeStatus, runPracticeUp } from "./orchestrator.ts";
import { ALL_PRACTICE_SCENARIOS } from "./scenarios.ts";
import type {
  HerdrObservedTerminal,
  PracticeScenarioSpec,
  PracticeWorkspaces,
} from "./types.ts";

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

function createFakeLaunchTerminal(
  name: string,
  cwd: string,
  pid: number,
): HerdrObservedTerminal {
  const spec = ALL_PRACTICE_SCENARIOS.find((s) => s.terminalName === name);
  const app = spec?.provider === "agy" ? "antigravity" : "claude-code";
  const isUnreported = spec?.scenarioKind === "unreported";
  return {
    address: `t${String(pid)}`,
    name,
    state: "live",
    pid,
    cwd,
    reported: !isUnreported,
    turn: 0,
    status: isUnreported
      ? null
      : { app, state: "blocked", kind: "permission", msg: "Trust this folder?" },
  };
}

function transitionOnPrompt(
  cur: HerdrObservedTerminal,
  spec: PracticeScenarioSpec,
  app: string,
  text: string,
): HerdrObservedTerminal {
  if (text === "/exit") {
    return { ...cur, state: "finished", exit_code: 0, signal: null, status: null };
  }
  switch (spec.scenarioKind) {
    case "working":
      return { ...cur, status: { app, state: "working", msg: "sleep" } };
    case "waiting_approval":
      return {
        ...cur,
        turn: 1,
        status: { app, state: "blocked", kind: "permission", msg: "approve Bash" },
      };
    case "waiting_answer":
      return {
        ...cur,
        turn: 1,
        status: { app, state: "blocked", kind: "question", msg: "Option A or B" },
      };
    case "waiting_login":
      return {
        ...cur,
        turn: 1,
        status: { app, state: "blocked", kind: "auth", msg: "Please run /login" },
      };
    case "new_reply":
      return { ...cur, turn: 1, status: { app, state: "done", msg: "READY" } };
    case "error":
      return { ...cur, turn: 1, status: { app, state: "error", msg: "model error" } };
    case "idle":
    case "unreported":
    case "normal_exit":
    case "crash_exit":
      return cur;
  }
}

function applySignalToMap(
  terminals: Map<string, HerdrObservedTerminal>,
  pid: number,
  signal: NodeJS.Signals,
): boolean {
  for (const [key, term] of terminals.entries()) {
    if (term.pid === pid) {
      terminals.set(key, {
        ...term,
        state: "finished",
        signal: signal === "SIGKILL" ? 9 : 15,
        exit_code: null,
        status: null,
      });
      return true;
    }
  }
  return false;
}

function createInMemoryDriver(): {
  readonly driver: PracticeHcDriver;
  readonly stoppedSessions: string[];
  readonly authStubClosed: () => boolean;
} {
  const terminals = new Map<string, HerdrObservedTerminal>();
  const stoppedSessions: string[] = [];
  let nextPid = 40000;
  let nowMs = 1_760_000_000_000;
  let stubClosed = false;

  const driver: PracticeHcDriver = {
    serverStart: () => Promise.resolve(),
    serverStop(isolation) {
      stoppedSessions.push(isolation.hcSession);
      return Promise.resolve({ stopped: true, detail: "stopped" });
    },
    runTerminal({ name, cwd }) {
      const pid = nextPid;
      nextPid += 1;
      terminals.set(name, createFakeLaunchTerminal(name, cwd, pid));
      return Promise.resolve();
    },
    getTerminal(isolation, name) {
      return Promise.resolve(isolation.hcSession.length > 0 ? (terminals.get(name) ?? null) : null);
    },
    sendKeys(isolation, name) {
      const cur = isolation.hcSession.length > 0 ? terminals.get(name) : undefined;
      if (cur !== undefined) {
        const app = cur.status?.app ?? "claude-code";
        terminals.set(name, { ...cur, reported: true, status: { app, state: "idle" } });
      }
      return Promise.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
    },
    sendText(isolation, name, text) {
      const cur = isolation.hcSession.length > 0 ? terminals.get(name) : undefined;
      const spec = ALL_PRACTICE_SCENARIOS.find((s) => s.terminalName === name);
      if (cur !== undefined && spec !== undefined) {
        const app = spec.provider === "agy" ? "antigravity" : "claude-code";
        terminals.set(name, transitionOnPrompt(cur, spec, app, text));
      }
      return Promise.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
    },
    killPid: (pid, signal) => applySignalToMap(terminals, pid, signal),
    startLoopbackAuthStub: () =>
      Promise.resolve({
        baseUrl: "http://127.0.0.1:49999",
        close: () => {
          stubClosed = true;
          return Promise.resolve();
        },
      }),
    sleep(ms) {
      nowMs += ms;
      return Promise.resolve();
    },
    now: () => nowMs,
  };

  return { driver, stoppedSessions, authStubClosed: () => stubClosed };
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
  it("runs up, status, and down across all 19 scenarios with in-memory driver", async () => {
    const rootDir = join(makeTempDir("orca-practice-unit-"), "ws");
    const { driver, stoppedSessions, authStubClosed } = createInMemoryDriver();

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
    expect(checklist).toContain("claude-waiting-login");
    expect(checklist).toContain("agy-unreported");
    expect(buildPracticeEnvScript(manifest.isolation)).toContain("unset HC_TERMINAL_ID");

    const refreshed = await runPracticeStatus({ rootDir, driver });
    expect(refreshed.terminals.every((t) => t.observed.matchedExpectation)).toBe(true);

    const down = await runPracticeDown({ rootDir, driver, pathExists: () => false });
    expect(down.removedDir).toBe(true);
    expect(stoppedSessions).toContain(manifest.isolation.hcSession);
  });

  it("prints help cleanly via runPracticeCli", async () => {
    const { driver } = createInMemoryDriver();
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
