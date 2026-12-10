import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { writeFakeHc } from "../agent-slash-commands-fakes-test-fixture.ts";
import { probeClaudeSlashCommands } from "./claude-slash-commands-probe.ts";
import { createHerdrClient } from "./herdr-client.ts";
import { createNoopLogger } from "./logger.ts";

function isLiveProcess(pid: number): boolean {
  const statFile = `/proc/${String(pid)}/stat`;
  if (!existsSync(statFile)) return false;
  const stat = readFileSync(statFile, "utf8");
  const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
  return state !== "Z" && state !== "X";
}

function setupFakeClaudeWithChild(root: string): {
  readonly binDir: string;
  readonly workDir: string;
  readonly childPidFile: string;
  readonly hcBin: string;
} {
  const binDir = join(root, "bin");
  const workDir = join(root, "work");
  const childPidFile = join(root, "grandchild.pid");
  const hcBin = join(root, "fake-hc");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });

  const fakeClaudeSource = [
    `#!${process.execPath}`,
    `import { spawn } from "node:child_process";`,
    `import { writeFileSync } from "node:fs";`,
    `const child = spawn(${JSON.stringify(process.execPath)}, ["-e", "setInterval(() => undefined, 1000)"], { stdio: "ignore" });`,
    `writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid), "utf8");`,
    `setInterval(() => undefined, 1000);`,
  ].join("\n");
  const claudeBin = join(binDir, "claude");
  writeFileSync(claudeBin, fakeClaudeSource, { encoding: "utf8", mode: 0o755 });
  chmodSync(claudeBin, 0o755);

  writeFakeHc(hcBin, {
    coreName: "local-core",
    terminals: [],
    machines: [],
    execLog: join(root, "exec.jsonl"),
  });
  return { binDir, workDir, childPidFile, hcBin };
}

it("terminates claude AND any child processes it spawned when the slash-commands probe times out", async () => {
  expect(existsSync("/proc/self/stat")).toBe(true);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-probe-child-kill-")));
  try {
    const { binDir, workDir, childPidFile, hcBin } = setupFakeClaudeWithChild(root);
    const client = createHerdrClient({
      bin: hcBin,
      env: { PATH: `${binDir}:${process.env["PATH"] ?? ""}` },
      reconnectInitialMs: 50,
      reconnectMaxMs: 200,
      heartbeatTimeoutMs: 10_000,
      logger: createNoopLogger(),
    });
    try {
      const res = await probeClaudeSlashCommands({
        herdrClient: client,
        machineName: null,
        machineCode: "m1",
        cwd: workDir,
        timeoutSeconds: 1,
        logger: createNoopLogger(),
      });
      expect(res).toEqual({
        ok: false,
        code: "SLASH_COMMANDS_UNAVAILABLE",
        reason: "probe_timed_out",
      });
      expect(existsSync(childPidFile)).toBe(true);
      const grandchildPid = Number.parseInt(readFileSync(childPidFile, "utf8").trim(), 10);
      expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
      await vi.waitFor(() => {
        expect(isLiveProcess(grandchildPid)).toBe(false);
      }, { timeout: 1_500, interval: 25 });
    } finally {
      await client.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
