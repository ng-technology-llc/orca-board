import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  LaunchAgentOutputSchema,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { API_PREFIX, startServer } from "./index.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) await fn();
  }
});

async function writeExecutableStub(filePath: string, body: string): Promise<void> {
  await writeFile(filePath, body, "utf8");
  await chmod(filePath, 0o755);
}

function waitForFileContent(filePath: string): Promise<string> {
  return vi.waitFor(async () => {
    const text = await readFile(filePath, "utf8");
    if (text.trim().length === 0) throw new Error("empty file");
    return text;
  }, { timeout: 8_000, interval: 50 });
}

async function writeFakeHcForLaunch(root: string, sessionDumpFile: string): Promise<string> {
  const binPath = join(root, "fake-hc");
  const script = [
    "#!/usr/bin/env node",
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    'import { createInterface } from "node:readline";',
    `writeFileSync(${JSON.stringify(sessionDumpFile)}, process.env.HC_SESSION ?? "", "utf8");`,
    "let nextId = 1;",
    "const terminals = [];",
    "const writeMsg = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const { id, method, params } = JSON.parse(line);",
    "  if (method === 'events.subscribe') { writeMsg({ jsonrpc: '2.0', id, result: { seq: 1, terminals } }); return; }",
    "  if (method === 'terminal.list') { writeMsg({ jsonrpc: '2.0', id, result: { terminals, hidden_finished: 0, machines: [] } }); return; }",
    "  if (method === 'machine.list') { writeMsg({ jsonrpc: '2.0', id, result: { machines: [] } }); return; }",
    "  if (method === 'terminal.run') {",
    "    const address = 't' + String(nextId++);",
    "    const argv = Array.isArray(params?.argv) ? params.argv : [];",
    "    const child = spawn(argv[0], argv.slice(1), {",
    "      cwd: params?.cwd || process.cwd(),",
    "      env: { ...process.env, ...(params?.env ?? {}), HC_TERMINAL_ADDR: address },",
    "      stdio: 'ignore',",
    "    });",
    "    child.unref();",
    "    const term = { address, name: params?.name ?? address, labels: params?.labels ?? {}, argv, cwd: params?.cwd ?? '', state: 'live', created_ms: Date.now(), title: '', turn: 0, reported: false, status: null, status_ms: 0, foreground: null };",
    "    terminals.push(term);",
    "    writeMsg({ jsonrpc: '2.0', id, result: term });",
    "  }",
    "});",
  ].join("\n");
  await writeExecutableStub(binPath, `${script}\n`);
  return binPath;
}

async function prepareIsolatedLaunchEnv() {
  const root = await mkdtemp(join(tmpdir(), "orca-seg5-e2e-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const sessionName = `orca-seg5-e2e-${String(process.pid)}-${Date.now().toString(36)}`;
  const sessionDumpFile = join(root, "hc-session.txt");
  const fakeHc = await writeFakeHcForLaunch(root, sessionDumpFile);
  const hcEnv: Record<string, string | undefined> = {
    PATH: process.env["PATH"],
    HOME: root,
    ORCA_HOME: join(root, "orca-home"),
    ORCA_PORT: "0",
    ORCA_HC_BIN: fakeHc,
    HC_SESSION: sessionName,
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_DATA_HOME: join(root, "xdg-data"),
    XDG_STATE_HOME: join(root, "xdg-state"),
    XDG_RUNTIME_DIR: join(root, "xdg-runtime"),
  };
  const claudeOut = join(root, "claude-out.json");
  const agyOut = join(root, "agy-out.json");
  const claudeStub = join(root, "fake-claude.mjs");
  const agyStub = join(root, "fake-agy.mjs");
  const stubBody = (outPath: string) =>
    `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(outPath)}, JSON.stringify({ argv: process.argv.slice(2), credFile: process.env.ORCA_HOOK_CREDENTIAL_FILE ?? null }));\n`;
  await writeExecutableStub(claudeStub, stubBody(claudeOut));
  await writeExecutableStub(agyStub, stubBody(agyOut));
  return { root, hcEnv, sessionName, sessionDumpFile, claudeOut, agyOut, claudeStub, agyStub };
}

it("launches claude and agy stubs inside an isolated HC_SESSION via POST /api/agents/launch", async () => {
  const envFixture = await prepareIsolatedLaunchEnv();
  const server = await startServer({
    configOptions: { env: envFixture.hcEnv, homeDir: envFixture.root },
    claudeBin: envFixture.claudeStub,
    agyBin: envFixture.agyStub,
    boardDistDir: "",
  });
  cleanups.push(() => server.stop());

  const headers = {
    [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
    authorization: `Bearer ${server.ownerToken}`,
    "content-type": "application/json",
  };

  const claudeRes = await fetch(`${server.baseUrl}${API_PREFIX}/agents/launch`, {
    method: "POST",
    headers,
    body: JSON.stringify({ provider: "claude_code", args: ["--permission-mode", "default"], cwd: envFixture.root }),
  });
  expect(claudeRes.status).toBe(200);
  const launchedClaude = parseJson(await claudeRes.text(), LaunchAgentOutputSchema);
  expect(launchedClaude.hookInstalled).toBe(true);
  expect(await waitForFileContent(envFixture.sessionDumpFile)).toBe(envFixture.sessionName);

  const claudeCapture = parseJson(
    await waitForFileContent(envFixture.claudeOut),
    z.object({ argv: z.array(z.string()), credFile: z.string() }),
  );
  expect(claudeCapture.argv[0]).toBe("--settings");
  expect(claudeCapture.argv.slice(2)).toEqual(["--permission-mode", "default"]);

  const agyRes = await fetch(`${server.baseUrl}${API_PREFIX}/agents/launch`, {
    method: "POST",
    headers,
    body: JSON.stringify({ provider: "agy", args: ["--model", "Gemini 4 Neon"], cwd: envFixture.root }),
  });
  expect(agyRes.status).toBe(200);
  const launchedAgy = parseJson(await agyRes.text(), LaunchAgentOutputSchema);
  expect(launchedAgy.hookInstalled).toBe(false);

  const agyCapture = parseJson(
    await waitForFileContent(envFixture.agyOut),
    z.object({ argv: z.array(z.string()), credFile: z.null() }),
  );
  expect(agyCapture.argv).toEqual(["--model", "Gemini 4 Neon"]);
});
