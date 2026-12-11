import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseJson } from "@orca-board/contract";
import { expect, it, vi } from "vitest";
import { z } from "zod";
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

function setupBarrierFakeClaude(root: string, expectedDirs: readonly string[]): {
  readonly binDir: string;
  readonly barrierDir: string;
  readonly releaseFile: string;
  readonly hcBin: string;
} {
  const binDir = join(root, "bin");
  const barrierDir = join(root, "barrier");
  const releaseFile = join(root, "release");
  const hcBin = join(root, "fake-hc");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(barrierDir, { recursive: true });
  for (const dir of expectedDirs) {
    mkdirSync(dir, { recursive: true });
  }

  const fakeClaudeSource = [
    `#!${process.execPath}`,
    `import { existsSync, writeFileSync } from "node:fs";`,
    `import { basename, join } from "node:path";`,
    `import { createInterface } from "node:readline";`,
    `const barrierDir = ${JSON.stringify(barrierDir)};`,
    `const releaseFile = ${JSON.stringify(releaseFile)};`,
    `const cwdTag = basename(process.cwd());`,
    `writeFileSync(join(barrierDir, cwdTag), String(process.pid), "utf8");`,
    `createInterface({ input: process.stdin }).on("line", (line) => {`,
    `  const msg = JSON.parse(line);`,
    `  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {`,
    `    const poll = setInterval(() => {`,
    `      if (!existsSync(releaseFile)) return;`,
    `      clearInterval(poll);`,
    `      const response = { commands: [{ name: "cmd-" + cwdTag, description: cwdTag, builtin: false }] };`,
    `      process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response } }) + "\\n", () => process.exit(0));`,
    `    }, 10);`,
    `  }`,
    `});`,
  ].join("\n");
  const claudeBin = join(binDir, "claude");
  writeFileSync(claudeBin, fakeClaudeSource, { encoding: "utf8", mode: 0o755 });
  chmodSync(claudeBin, 0o755);

  writeFakeHc(hcBin, {
    coreName: "local-core",
    terminals: [],
    machines: [
      { name: "box2", target: "ssh", id: "box2-id", host: "box2.invalid", session: "box2", version: "0.1.23", state: "connected" },
    ],
    execLog: join(root, "exec.jsonl"),
  });
  return { binDir, barrierDir, releaseFile, hcBin };
}

async function withProbeHerdrClient(
  prefix: string,
  setup: (root: string) => { readonly binDir: string; readonly hcBin: string },
  body: (ctx: { readonly root: string; readonly client: ReturnType<typeof createHerdrClient> }) => Promise<void>,
): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  try {
    const { binDir, hcBin } = setup(root);
    const client = createHerdrClient({
      bin: hcBin,
      env: { PATH: `${binDir}:${process.env["PATH"] ?? ""}` },
      reconnectInitialMs: 50,
      reconnectMaxMs: 200,
      heartbeatTimeoutMs: 10_000,
      logger: createNoopLogger(),
    });
    try {
      await body({ root, client });
    } finally {
      await client.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("runs concurrent probes on the same machine in parallel on dedicated connections without blocking shared exec", async () => {
  let dirs: readonly [string, string, string] = ["", "", ""];
  let barrierDir = "";
  let releaseFile = "";
  await withProbeHerdrClient(
    "orca-probe-parallel-",
    (root) => {
      dirs = [join(root, "dir1"), join(root, "dir2"), join(root, "dir3")];
      const built = setupBarrierFakeClaude(root, dirs);
      barrierDir = built.barrierDir;
      releaseFile = built.releaseFile;
      return built;
    },
    async ({ client }) => {
      const probePromises = dirs.map((cwd) =>
        probeClaudeSlashCommands({
          herdrClient: client,
          machineName: "box2",
          machineCode: "m2",
          cwd,
          timeoutSeconds: 2,
          logger: createNoopLogger(),
        }),
      );
      await vi.waitFor(() => {
        for (const dir of dirs) expect(existsSync(join(barrierDir, basename(dir)))).toBe(true);
      }, { timeout: 1_500, interval: 15 });

      const regularExec = await client.execOnMachine({
        machineName: "box2",
        machineCode: "m2",
        argv: [process.execPath, "-e", "process.stdout.write('ok')"],
        cwd: dirs[0],
        timeoutSeconds: 1,
      });
      expect(regularExec.code).toBe(0);
      expect(regularExec.stdout.toString("utf8")).toBe("ok");

      writeFileSync(releaseFile, "go", "utf8");
      const results = await Promise.all(probePromises);
      for (const [index, res] of results.entries()) {
        expect(res).toEqual({
          ok: true,
          commands: [
            { name: `cmd-dir${String(index + 1)}`, description: `dir${String(index + 1)}`, argumentHint: null, aliases: [], builtin: false },
          ],
        });
      }
    },
  );
});

it("isolates a failing probe from concurrent probes and regular exec calls on the same machine", async () => {
  let validDir = "";
  let missingDir = "";
  await withProbeHerdrClient(
    "orca-probe-error-iso-",
    (root) => {
      validDir = join(root, "valid-dir");
      missingDir = join(root, "does-not-exist");
      const built = setupBarrierFakeClaude(root, [validDir]);
      writeFileSync(built.releaseFile, "go", "utf8");
      return built;
    },
    async ({ client }) => {
      const [failedProbe, okProbe, regularExec] = await Promise.all([
        probeClaudeSlashCommands({
          herdrClient: client, machineName: "box2", machineCode: "m2", cwd: missingDir, timeoutSeconds: 2, logger: createNoopLogger(),
        }),
        probeClaudeSlashCommands({
          herdrClient: client, machineName: "box2", machineCode: "m2", cwd: validDir, timeoutSeconds: 2, logger: createNoopLogger(),
        }),
        client.execOnMachine({
          machineName: "box2", machineCode: "m2", argv: [process.execPath, "-e", "process.stdout.write(JSON.stringify({ ok: true }))"], cwd: validDir, timeoutSeconds: 2,
        }),
      ]);

      expect(failedProbe).toEqual({ ok: false, code: "SLASH_COMMANDS_UNAVAILABLE", reason: "claude_not_found" });
      expect(okProbe).toEqual({
        ok: true,
        commands: [{ name: "cmd-valid-dir", description: "valid-dir", argumentHint: null, aliases: [], builtin: false }],
      });
      expect(regularExec.code).toBe(0);
      expect(parseJson(regularExec.stdout.toString("utf8"), z.object({ ok: z.boolean() }))).toEqual({ ok: true });
    },
  );
});
