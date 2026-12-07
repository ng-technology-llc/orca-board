import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseJson } from "@orca-board/contract";
import { afterEach, describe, expect, it } from "vitest";
import { PracticeManifestSchema } from "./types.ts";

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PRACTICE_BIN = resolve(THIS_DIR, "../practice-bin.ts");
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

const FAKE_HC_BODY = [
  "const fileFor = (name) => `${stateDir}/${name}.json`;",
  "const load = (name) => existsSync(fileFor(name)) ? JSON.parse(readFileSync(fileFor(name), 'utf8')) : null;",
  "const save = (name, term) => writeFileSync(fileFor(name), JSON.stringify(term));",
  "const args = process.argv.slice(2);",
  "if (args[0] === 'server') process.exit(0);",
  "if (args[0] === 'run') {",
  "  const name = args[args.indexOf('--name') + 1];",
  "  const cwd = args[args.indexOf('--cwd') + 1];",
  "  const app = name.startsWith('agy-') ? 'antigravity' : 'claude-code';",
  "  const unrep = name.endsWith('-unreported');",
  "  save(name, { address: 't_' + name, name, cwd, state: 'live', pid: process.pid, reported: !unrep, turn: 0, status: unrep ? null : { app, state: 'blocked', kind: 'permission', msg: 'Trust' } });",
  "  process.exit(0);",
  "}",
  "if (args[0] === 'keys') {",
  "  const t = load(args[1]);",
  "  if (t) { t.status = { app: t.status?.app ?? 'claude-code', state: 'idle' }; save(args[1], t); }",
  "  process.exit(0);",
  "}",
  "if (args[0] === 'send') {",
  "  const t = load(args[1]); const text = args[2];",
  "  if (t) {",
  "    const app = t.status?.app ?? 'claude-code';",
  "    if (text === '/exit') { t.state = 'finished'; t.exit_code = 0; t.status = null; }",
  "    else if (t.name.endsWith('-working')) { t.status = { app, state: 'working', msg: 'sleep' }; }",
  "    else if (t.name.endsWith('-waiting-approval')) { t.turn = 1; t.status = { app, state: 'blocked', kind: 'permission', msg: 'approve' }; }",
  "    else if (t.name.endsWith('-waiting-answer')) { t.turn = 1; t.status = { app, state: 'blocked', kind: 'question', msg: 'choose' }; }",
  "    else if (t.name.endsWith('-waiting-login')) { t.turn = 1; t.status = { app, state: 'blocked', kind: 'auth', msg: 'login' }; }",
  "    else if (t.name.endsWith('-new-reply')) { t.turn = 1; t.status = { app, state: 'done', msg: 'READY' }; }",
  "    else if (t.name.endsWith('-error')) { t.turn = 1; t.status = { app, state: 'error', msg: 'boom' }; }",
  "    save(args[1], t);",
  "  }",
  "  process.exit(0);",
  "}",
  "if (args[0] === 'get') {",
  "  const t = load(args[args.length - 1]);",
  "  if (!t) process.exit(3);",
  "  process.stdout.write(JSON.stringify(t) + '\\n'); process.exit(0);",
  "}",
  "process.exit(1);",
];

function writeFakeHcExecutable(
  binDir: string,
  stateDir: string,
  envLogFile: string,
): void {
  const scriptPath = join(binDir, "hc");
  const lines = [
    "#!/usr/bin/env node",
    'import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";',
    `const stateDir = ${JSON.stringify(stateDir)};`,
    `const envLogFile = ${JSON.stringify(envLogFile)};`,
    "appendFileSync(envLogFile, JSON.stringify({",
    "  HC_SESSION: process.env.HC_SESSION ?? null,",
    "  HC_TERMINAL_ID: process.env.HC_TERMINAL_ID ?? null,",
    "  HC_SOCKET: process.env.HC_SOCKET ?? null,",
    "  ORCA_OWNER_TOKEN: process.env.ORCA_OWNER_TOKEN ?? null,",
    "}) + '\\n');",
    ...FAKE_HC_BODY,
  ];
  writeFileSync(scriptPath, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(scriptPath, 0o755);
}

function prepareE2eFixture(): {
  readonly practiceRoot: string;
  readonly envLogFile: string;
  readonly pollutedEnv: Record<string, string | undefined>;
} {
  const scratch = makeTempDir("orca-practice-e2e-");
  const binDir = join(scratch, "bin");
  const stateDir = join(scratch, "hc-state");
  const practiceRoot = join(scratch, "practice-root");
  const envLogFile = join(scratch, "hc-env.jsonl");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(envLogFile, "", "utf8");
  writeFakeHcExecutable(binDir, stateDir, envLogFile);
  const pollutedEnv = {
    ...process.env,
    PATH: `${binDir}:${process.env["PATH"] ?? ""}`,
    HC_TERMINAL_ID: "t999",
    HC_SOCKET: "/tmp/owner-hc.sock",
    ORCA_OWNER_TOKEN: "owner-secret-token",
  };
  return { practiceRoot, envLogFile, pollutedEnv };
}

describe("orca-practice CLI end-to-end", () => {
  it("runs up, status, and down with strict isolation", async () => {
    const { practiceRoot, envLogFile, pollutedEnv } = prepareE2eFixture();
    const scenarios =
      "idle,working,waiting_approval,waiting_answer,waiting_login,new_reply,error,unreported,normal_exit";
    const upRes = await execFileAsync(
      process.execPath,
      [PRACTICE_BIN, "up", "--dir", practiceRoot, "--scenarios", scenarios, "--json"],
      { env: pollutedEnv, timeout: 15000 },
    );

    const manifest = parseJson(upRes.stdout, PracticeManifestSchema);
    expect(manifest.terminals).toHaveLength(17);
    expect(manifest.terminals.every((t) => t.observed.matchedExpectation)).toBe(true);
    expect(existsSync(join(practiceRoot, "manifest.json"))).toBe(true);
    expect(existsSync(join(practiceRoot, "env.sh"))).toBe(true);

    const envLog = readFileSync(envLogFile, "utf8");
    expect(envLog).toContain("orca-p-");
    expect(envLog).not.toContain("t999");
    expect(envLog).not.toContain("owner-hc.sock");
    expect(envLog).not.toContain("owner-secret-token");

    const statusRes = await execFileAsync(
      process.execPath,
      [PRACTICE_BIN, "status", "--dir", practiceRoot],
      { env: pollutedEnv, timeout: 10000 },
    );
    expect(statusRes.stdout).toContain("Checklist (17/17 matched):");

    const downRes = await execFileAsync(
      process.execPath,
      [PRACTICE_BIN, "down", "--dir", practiceRoot, "--json"],
      { env: pollutedEnv, timeout: 10000 },
    );
    expect(downRes.stdout).toContain('"removedDir": true');
    expect(existsSync(practiceRoot)).toBe(false);
  });

  it("refuses to generate practice files inside a git repository", async () => {
    let rejectedRepoPath = false;
    try {
      await execFileAsync(
        process.execPath,
        [PRACTICE_BIN, "up", "--dir", join(THIS_DIR, "illegal-in-repo"), "--no-launch"],
        { timeout: 10000 },
      );
    } catch (err: unknown) {
      if (err instanceof Error) {
        rejectedRepoPath = true;
      } else {
        throw err;
      }
    }
    expect(rejectedRepoPath).toBe(true);
  });
});
