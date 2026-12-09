import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PracticeHcDriver } from "./hc-driver.ts";
import { runPracticeDown, runPracticeUp } from "./orchestrator.ts";
import { assertPracticeRootOutsideRepo, getManifestPath, getMarkerPath } from "./paths.ts";
import type { PracticeWorkspaces } from "./types.ts";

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

function createFailingSecondRunDriver(): {
  readonly driver: PracticeHcDriver;
  readonly stoppedSessions: string[];
  readonly purgedDirs: string[];
} {
  const stoppedSessions: string[] = [];
  const purgedDirs: string[] = [];
  let launchCount = 0;
  let nowMs = 1_760_000_000_000;

  const driver: PracticeHcDriver = {
    serverStart: () => Promise.resolve(),
    serverStop(isolation) {
      stoppedSessions.push(isolation.hcSession);
      return Promise.resolve({ stopped: true, detail: "stopped" });
    },
    runTerminal({ name }) {
      launchCount += 1;
      if (launchCount === 2) {
        return Promise.reject(new Error(`Simulated hc run failure on ${name}`));
      }
      return Promise.resolve();
    },
    getTerminal: (iso, name) =>
      Promise.resolve({
        address: iso.hcSession.length > 0 ? "t1" : "t0",
        name,
        state: "live",
        pid: 41000,
        reported: true,
        turn: 0,
        status: { app: "claude-code", state: "idle" },
      }),
    sendKeys: () => Promise.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 }),
    sendText: () => Promise.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 }),
    killPid: () => true,
    purgeClaudeProject(workspaceDir) {
      purgedDirs.push(workspaceDir);
      return Promise.resolve({ ok: true, detail: "purged" });
    },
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

  return { driver, stoppedSessions, purgedDirs };
}

function createFakeRunDirs(dir: string): Promise<PracticeWorkspaces> {
  const runDir = join(dir, "runs", "fail01");
  const repoDir = join(runDir, "snack-calc");
  const worktreeDir = join(runDir, "snack-calc-wt");
  const outsideDir = join(runDir, "scratch-notes");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(worktreeDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  return Promise.resolve({
    runId: "fail01",
    runDir,
    repoDir,
    worktreeDir,
    outsideDir,
    repoProjectName: "snack-calc",
    outsideProjectName: "scratch-notes",
  });
}

describe("PR #105 re-review regressions", () => {
  it("re-review #1: rejects non-existent leaf beneath a symlink pointing into a git repo", () => {
    const base = makeTempDir("orca-rereview-symlink-");
    const fakeRepo = join(base, "repo");
    const repoSub = join(fakeRepo, "packages", "sub");
    mkdirSync(join(fakeRepo, ".git"), { recursive: true });
    mkdirSync(repoSub, { recursive: true });

    const linkSub = join(base, "link-sub");
    symlinkSync(repoSub, linkSub);
    const nonExistentLeaf = join(linkSub, "fresh-practice", "nested");

    expect(() => {
      assertPracticeRootOutsideRepo(nonExistentLeaf);
    }).toThrow(/inside git repository/u);

    const fakeHome = join(base, "fake-home");
    mkdirSync(fakeHome, { recursive: true });
    const linkHome = join(base, "link-home");
    symlinkSync(fakeHome, linkHome);
    expect(() => {
      assertPracticeRootOutsideRepo(linkHome, { homeDir: fakeHome });
    }).toThrow(/home directory/u);
  });

  it("re-review #2a: stops orphan hc server when up throws midway and lets down purge all workspaces", async () => {
    const rootDir = join(makeTempDir("orca-rereview-midfail-"), "ws");
    const { driver, stoppedSessions, purgedDirs } = createFailingSecondRunDriver();

    await expect(
      runPracticeUp({
        rootDir,
        providers: ["claude_code"],
        scenarioKinds: ["idle", "working"],
        concurrency: 1,
        homeDir: "/tmp/fake-home",
        driver,
        pollIntervalMs: 10,
        timeoutMs: 1000,
        createFixture: ({ rootDir: dir }) => createFakeRunDirs(dir),
      }),
    ).rejects.toThrow(/Simulated hc run failure/u);

    // Pre-clean stop + post-failure stop => >= 2 stop calls
    expect(stoppedSessions.length).toBeGreaterThanOrEqual(2);

    const down = await runPracticeDown({ rootDir, driver });
    expect(down.removedDir).toBe(true);
    expect(purgedDirs).toHaveLength(3);
  });
});

describe("PR #105 re-review regressions: corrupted manifest recovery", () => {
  it("re-review #2b: recovers cleanly on down when manifest.json is truncated/corrupted", async () => {
    const rootDir = join(makeTempDir("orca-rereview-corrupt-"), "ws");
    const ws = await createFakeRunDirs(rootDir);
    writeFileSync(
      getMarkerPath(rootDir),
      `${JSON.stringify({ marker: "orca-board-practice", schemaVersion: 1 })}\n`,
      "utf8",
    );
    writeFileSync(getManifestPath(rootDir), '{"schemaVersion": 1, "truncated": ', "utf8");

    const { driver, purgedDirs } = createFailingSecondRunDriver();
    const down = await runPracticeDown({ rootDir, driver });
    expect(down.removedDir).toBe(true);
    expect(existsSync(rootDir)).toBe(false);
    expect(purgedDirs.sort()).toEqual(
      [ws.repoDir, ws.worktreeDir, ws.outsideDir].sort(),
    );
  });

  it("re-review #2c: up also recovers and purges old runs/*/* when prior manifest.json is corrupted", async () => {
    const rootDir = join(makeTempDir("orca-rereview-corrupt-up-"), "ws");
    const oldWs = await createFakeRunDirs(rootDir);
    writeFileSync(
      getMarkerPath(rootDir),
      `${JSON.stringify({ marker: "orca-board-practice", schemaVersion: 1 })}\n`,
      "utf8",
    );
    writeFileSync(getManifestPath(rootDir), "{bad json", "utf8");

    const { driver, purgedDirs } = createFailingSecondRunDriver();
    const rebuilt = await runPracticeUp({
      rootDir,
      launch: false,
      homeDir: "/tmp/fake-home",
      driver,
      createFixture: ({ rootDir: dir }) => createFakeRunDirs(dir),
    });
    expect(rebuilt.launched).toBe(false);
    expect(purgedDirs.sort()).toEqual(
      [oldWs.repoDir, oldWs.worktreeDir, oldWs.outsideDir].sort(),
    );
  });
});
