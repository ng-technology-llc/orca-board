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
  "const flagVal = (argv, f) => { const i = argv.indexOf(f); return i >= 0 ? (argv[i + 1] ?? null) : null; };",
  "const args = process.argv.slice(2);",
  "if (args[0] === 'server') {",
  "  if (args[1] === 'stop') { for (const f of readdirSync(stateDir)) { try { const t = JSON.parse(readFileSync(`${stateDir}/${f}`, 'utf8')); if (typeof t.pid === 'number') process.kill(t.pid, 'SIGKILL'); } catch {} } }",
  "  process.exit(0);",
  "}",
  "if (args[0] === 'run') {",
  "  const name = flagVal(args, '--name');",
  "  const cwd = flagVal(args, '--cwd');",
  "  const cmd = args.slice(args.indexOf('--cwd') + 2);",
  "  const isAgy = cmd.includes('agy');",
  "  const app = isAgy ? 'antigravity' : 'claude-code';",
  "  const unrep = isAgy ? cmd.includes('AGY_CLI_OSC7501=off') : cmd.includes('CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1');",
  "  const preTrusted = isAgy && (flagVal(cmd, '--settings') ?? '').includes(JSON.stringify(cwd));",
  "  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: 'ignore' });",
  "  sleeper.unref();",
  "  save(name, { address: 't_' + name, name, cwd, cmd, state: 'live', pid: sleeper.pid, reported: !unrep, turn: 0, status: unrep ? null : (preTrusted ? { app, state: 'idle' } : { app, state: 'blocked', kind: 'permission', msg: 'Trust' }) });",
  "  process.exit(0);",
  "}",
  "if (args[0] === 'keys') {",
  "  const t = load(args[1]);",
  "  if (t && args.slice(2).join(',') === 'down,enter') { t.status = { app: t.status?.app ?? 'claude-code', state: 'idle' }; save(args[1], t); }",
  "  process.exit(0);",
  "}",
  "if (args[0] === 'send') {",
  "  const t = load(args[1]); const text = args[2];",
  "  if (t) {",
  "    const cmd = t.cmd ?? []; const app = cmd.includes('agy') ? 'antigravity' : 'claude-code';",
  "    const authEnv = cmd.find((a) => a.startsWith('ANTHROPIC_BASE_URL='));",
  "    if (text === '/exit') { t.state = 'finished'; t.exit_code = 0; t.status = null; }",
  "    else if (authEnv !== undefined) { const res = await fetch(authEnv.slice('ANTHROPIC_BASE_URL='.length) + '/v1/messages', { method: 'POST' }); if (res.status === 401) { t.turn = 1; t.status = { app, state: 'blocked', kind: 'auth', msg: '401' }; } }",
  "    else if (flagVal(cmd, '--mode') === 'plan') { t.turn = 1; t.status = { app, state: 'blocked', kind: 'permission', msg: 'Approve plan' }; }",
  "    else if (flagVal(cmd, '--permission-mode') === 'default' && text.includes('touch ')) { t.turn = 1; t.status = { app, state: 'blocked', kind: 'permission', msg: 'approve Bash' }; }",
  "    else if (text.includes('READY')) { t.turn = 1; t.status = { app, state: 'done', msg: 'READY' }; }",
  "    save(args[1], t);",
  "  }",
  "  process.exit(0);",
  "}",
  "if (args[0] === 'get') {",
  "  const name = args[args.length - 1]; const t = load(name);",
  "  if (!t) process.exit(3);",
  "  if (t.state === 'live' && typeof t.pid === 'number') { try { process.kill(t.pid, 0); } catch { t.state = 'finished'; t.signal = 9; t.exit_code = null; t.status = null; save(name, t); } }",
  "  process.stdout.write(JSON.stringify(t) + '\\n'); process.exit(0);",
  "}",
  "process.exit(1);",
];

function writeFakeExecutables(
  binDir: string,
  stateDir: string,
  envLogFile: string,
): void {
  const hcPath = join(binDir, "hc");
  const lines = [
    "#!/usr/bin/env node",
    'import { spawn } from "node:child_process";',
    'import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";',
    `const stateDir = ${JSON.stringify(stateDir)};`,
    `const envLogFile = ${JSON.stringify(envLogFile)};`,
    "appendFileSync(envLogFile, JSON.stringify({ HC_SESSION: process.env.HC_SESSION ?? null, HC_TERMINAL_ID: process.env.HC_TERMINAL_ID ?? null, HC_SOCKET: process.env.HC_SOCKET ?? null, ORCA_OWNER_TOKEN: process.env.ORCA_OWNER_TOKEN ?? null }) + '\\n');",
    ...FAKE_HC_BODY,
  ];
  writeFileSync(hcPath, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(hcPath, 0o755);

  const claudePath = join(binDir, "claude");
  const claudeScript = [
    "#!/usr/bin/env node",
    'import { appendFileSync } from "node:fs";',
    `appendFileSync(${JSON.stringify(envLogFile)}, JSON.stringify({ claudePurge: process.argv.slice(2) }) + '\\n');`,
  ].join("\n");
  writeFileSync(claudePath, `${claudeScript}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(claudePath, 0o755);
}

function prepareE2eFixture(): {
  readonly scratch: string;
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
  writeFakeExecutables(binDir, stateDir, envLogFile);
  const pollutedEnv = {
    ...process.env,
    PATH: `${binDir}:${process.env["PATH"] ?? ""}`,
    HC_TERMINAL_ID: "t999",
    HC_SOCKET: "/tmp/owner-hc.sock",
    ORCA_OWNER_TOKEN: "owner-secret-token",
  };
  return { scratch, practiceRoot, envLogFile, pollutedEnv };
}

describe("orca-practice CLI end-to-end", () => {
  it("verifies real 401 stub, agy plan approval, real SIGKILL crash_exit, purge on down, and strict isolation", async () => {
    const { practiceRoot, envLogFile, pollutedEnv } = prepareE2eFixture();
    const scenarios = "waiting_login,waiting_approval,crash_exit,idle";
    const upRes = await execFileAsync(
      process.execPath,
      [PRACTICE_BIN, "up", "--dir", practiceRoot, "--providers", "claude_code,agy", "--scenarios", scenarios, "--json"],
      { env: pollutedEnv, timeout: 15000 },
    );

    const manifest = parseJson(upRes.stdout, PracticeManifestSchema);
    expect(manifest.terminals).toHaveLength(7);
    expect(manifest.terminals.every((t) => t.observed.matchedExpectation)).toBe(true);
    expect(existsSync(join(practiceRoot, ".orca-practice-root"))).toBe(true);

    const envLogBeforeDown = readFileSync(envLogFile, "utf8");
    expect(envLogBeforeDown).toContain("orca-p-");
    expect(envLogBeforeDown).not.toContain("t999");
    expect(envLogBeforeDown).not.toContain("owner-hc.sock");
    expect(envLogBeforeDown).not.toContain("owner-secret-token");

    const statusRes = await execFileAsync(
      process.execPath,
      [PRACTICE_BIN, "status", "--dir", practiceRoot],
      { env: pollutedEnv, timeout: 10000 },
    );
    expect(statusRes.stdout).toContain("Checklist (7/7 matched):");

    const downRes = await execFileAsync(
      process.execPath,
      [PRACTICE_BIN, "down", "--dir", practiceRoot, "--json"],
      { env: pollutedEnv, timeout: 10000 },
    );
    expect(downRes.stdout).toContain('"removedDir": true');
    expect(existsSync(practiceRoot)).toBe(false);
    expect(readFileSync(envLogFile, "utf8")).toContain('"claudePurge":["purge","--yes"');
  });

  it("refuses git repo paths and non-empty unrelated directories without practice marker", async () => {
    const scratch = makeTempDir("orca-practice-guard-e2e-");
    const unrelated = join(scratch, "unrelated");
    mkdirSync(unrelated, { recursive: true });
    writeFileSync(join(unrelated, "keep.txt"), "keep", "utf8");

    let rejectedRepo = false;
    try {
      await execFileAsync(process.execPath, [PRACTICE_BIN, "up", "--dir", join(THIS_DIR, "illegal"), "--no-launch"], { timeout: 10000 });
    } catch (err: unknown) {
      if (err instanceof Error) rejectedRepo = true;
      else throw err;
    }
    expect(rejectedRepo).toBe(true);

    let rejectedUnrelated = false;
    try {
      await execFileAsync(process.execPath, [PRACTICE_BIN, "down", "--dir", unrelated], { timeout: 10000 });
    } catch (err: unknown) {
      if (err instanceof Error) rejectedUnrelated = true;
      else throw err;
    }
    expect(rejectedUnrelated).toBe(true);
    expect(existsSync(join(unrelated, "keep.txt"))).toBe(true);
  });
});
