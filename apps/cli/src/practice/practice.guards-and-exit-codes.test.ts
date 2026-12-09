import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runPracticeCli } from "./cli.ts";
import { buildPracticeEnvScript, formatPracticeChecklist } from "./format.ts";
import type { PracticeHcDriver } from "./hc-driver.ts";
import { runPracticeDown, runPracticeUp } from "./orchestrator.ts";
import {
  assertPracticeRootOutsideRepo,
  buildPracticeIsolationEnv,
} from "./paths.ts";
import {
  buildScenarioLaunchArgv,
  selectPracticeScenarios,
} from "./scenarios.ts";
import type { PracticeManifest } from "./types.ts";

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

function createStubbornIdleDriver(): PracticeHcDriver {
  let nowMs = 1_760_000_000_000;
  return {
    serverStart: () => Promise.resolve(),
    serverStop: () => Promise.resolve({ stopped: true, detail: "stopped" }),
    runTerminal: () => Promise.resolve(),
    getTerminal: () =>
      Promise.resolve({
        address: "t1",
        name: "claude-working",
        state: "live",
        pid: 12345,
        reported: true,
        turn: 0,
        status: { app: "claude-code", state: "idle" },
      }),
    sendKeys: () => Promise.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 }),
    sendText: () => Promise.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 }),
    killPid: () => true,
    purgeClaudeProject: () => Promise.resolve({ ok: true, detail: "purged" }),
    startLoopbackAuthStub: () =>
      Promise.resolve({
        baseUrl: "http://127.0.0.1:49999",
        close: () => Promise.resolve(),
      }),
    sleep(ms) {
      nowMs += ms;
      return Promise.resolve();
    },
    now: () => nowMs,
  };
}

describe("PR #105 review regressions", () => {
  it("finding #1: isolates claude & agy from owner XDG_CONFIG_HOME and global claude customizations", () => {
    const iso = buildPracticeIsolationEnv("/tmp/orca-rev-f1");
    const cwd = "/tmp/orca-rev-f1/runs/r1/snack-calc";
    const claudeApproval = selectPracticeScenarios({
      providers: ["claude_code"],
      scenarioKinds: ["waiting_approval"],
    })[0];
    const agyIdle = selectPracticeScenarios({
      providers: ["agy"],
      scenarioKinds: ["idle"],
    })[0];
    if (claudeApproval === undefined || agyIdle === undefined) {
      throw new Error("Expected scenarios to exist.");
    }

    const claudeArgv = buildScenarioLaunchArgv({
      spec: claudeApproval,
      isolation: iso,
      cwd,
      originalXdgDataHome: "/owner-home/.local/share",
      authStubBaseUrl: null,
    });
    expect(claudeArgv).toContain("--safe-mode");
    expect(claudeArgv).toContain("--setting-sources");
    expect(claudeArgv).toContain("--strict-mcp-config");
    expect(claudeArgv).toContain("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1");
    expect(claudeArgv.join(" ")).toContain(`XDG_CONFIG_HOME=${iso.aiXdgConfigHome}`);
    expect(claudeArgv.join(" ")).not.toContain("/owner-home/.local/share");

    const agyArgv = buildScenarioLaunchArgv({
      spec: agyIdle,
      isolation: iso,
      cwd,
      originalXdgDataHome: "/owner-home/.local/share",
      authStubBaseUrl: null,
    });
    expect(agyArgv.join(" ")).toContain(`XDG_CONFIG_HOME=${iso.aiXdgConfigHome}`);
    expect(agyArgv.join(" ")).toContain(`XDG_STATE_HOME=${iso.aiXdgStateHome}`);
    expect(agyArgv).toContain("--settings");
    expect(agyArgv.join(" ")).toContain(`"trustedWorkspaces":[${JSON.stringify(cwd)}]`);
  });
});

describe("PR #105 review regressions: guards and exit codes", () => {
  it("finding #2: rejects $HOME, ancestors, tmpdir root, cwd, and non-empty unrelated directories", async () => {
    expect(() => {
      assertPracticeRootOutsideRepo(homedir(), () => false);
    }).toThrow(/home directory/u);
    expect(() => {
      assertPracticeRootOutsideRepo(dirname(homedir()), () => false);
    }).toThrow();
    expect(() => {
      assertPracticeRootOutsideRepo(tmpdir(), { pathExists: () => false, homeDir: "/var/orca-practice-fake-home" });
    }).toThrow(/system temp root/u);
    expect(() => {
      assertPracticeRootOutsideRepo(process.cwd(), () => false);
    }).toThrow(/current working directory/u);

    const unrelated = makeTempDir("orca-unrelated-dir-");
    writeFileSync(join(unrelated, "important.txt"), "do not delete", "utf8");
    const driver = createStubbornIdleDriver();

    await expect(
      runPracticeDown({ rootDir: unrelated, driver }),
    ).rejects.toThrow(/without practice marker/u);
    await expect(
      runPracticeUp({
        rootDir: unrelated,
        homeDir: "/tmp/fake-home",
        driver,
        launch: false,
      }),
    ).rejects.toThrow(/without practice marker/u);
  });

  it("finding #3: returns non-zero exit code when up launches terminals that fail to converge", async () => {
    const rootDir = join(makeTempDir("orca-unconverged-"), "ws");
    const driver = createStubbornIdleDriver();
    let stdout = "";
    const exitCode = await runPracticeCli(
      [
        "up",
        "--dir",
        rootDir,
        "--providers",
        "claude_code",
        "--scenarios",
        "working",
        "--timeout-sec",
        "1",
      ],
      {
        env: {},
        homeDir: "/tmp/fake-home",
        driver,
        writeStdout: (t) => {
          stdout += t;
        },
        writeStderr: () => {
          // expected empty stderr
        },
      },
    );
    expect(stdout).toContain("Checklist (0/1 matched):");
    expect(exitCode).not.toBe(0);
  });
});

describe("PR #105 review regressions: agy plan approval and env scrubbing", () => {
  it("finding #4: agy waiting_approval uses in-session plan approval rather than racing on folder trust", () => {
    const iso = buildPracticeIsolationEnv("/tmp/orca-rev-f4");
    const agyApproval = selectPracticeScenarios({
      providers: ["agy"],
      scenarioKinds: ["waiting_approval"],
    })[0];
    if (agyApproval === undefined) {
      throw new Error("Expected agy waiting_approval scenario.");
    }
    expect(agyApproval.prompt).not.toBeNull();
    const argv = buildScenarioLaunchArgv({
      spec: agyApproval,
      isolation: iso,
      cwd: "/tmp/orca-rev-f4/runs/r1/snack-calc",
      originalXdgDataHome: "/o/.local/share",
      authStubBaseUrl: null,
    });
    expect(argv).toContain("--mode");
    expect(argv).toContain("plan");
    expect(argv).toContain("--settings");
  });

  it("finding #6: env.sh and Start server command unset all ORCA_* override variables", () => {
    const iso = buildPracticeIsolationEnv("/tmp/orca-review-env-check");
    const envScript = buildPracticeEnvScript(iso);
    const manifest: PracticeManifest = {
      schemaVersion: 1,
      createdAt: "2026-12-07T00:00:00.000Z",
      launched: false,
      isolation: iso,
      workspaces: {
        runId: "r1",
        runDir: "/tmp/orca-review-env-check/runs/r1",
        repoDir: "/tmp/orca-review-env-check/runs/r1/snack-calc",
        worktreeDir: "/tmp/orca-review-env-check/runs/r1/snack-calc-wt",
        outsideDir: "/tmp/orca-review-env-check/runs/r1/scratch-notes",
        repoProjectName: "snack-calc",
        outsideProjectName: "scratch-notes",
      },
      terminals: [],
      unreproducibleNotes: [],
    };
    const checklist = formatPracticeChecklist(manifest);
    for (const key of [
      "ORCA_PORT",
      "ORCA_URL",
      "ORCA_API_PREFIX",
      "ORCA_DATA_DIR",
      "ORCA_STATE_DIR",
      "ORCA_LOG_DIR",
      "ORCA_OWNER_TOKEN",
      "ORCA_TOKEN",
      "ORCA_TOKEN_FILE",
    ]) {
      expect(envScript).toContain(key);
      expect(checklist).toContain(`-u ${key}`);
    }
  });
});
