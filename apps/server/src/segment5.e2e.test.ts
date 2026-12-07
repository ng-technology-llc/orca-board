import { execFileSync } from "node:child_process";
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

async function prepareIsolatedHerdrEnv() {
  const root = await mkdtemp(join(tmpdir(), "orca-seg5-e2e-"));
  const hcEnv: Record<string, string | undefined> = {
    PATH: process.env["PATH"],
    HOME: root,
    ORCA_HOME: join(root, "orca-home"),
    ORCA_PORT: "0",
    HC_SESSION: `orca-seg5-e2e-${String(process.pid)}-${Date.now().toString(36)}`,
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_DATA_HOME: join(root, "xdg-data"),
    XDG_STATE_HOME: join(root, "xdg-state"),
    XDG_RUNTIME_DIR: join(root, "xdg-runtime"),
  };
  const hcBin = process.env["ORCA_HC_BIN"] ?? "hc";
  cleanups.push(async () => {
    try { execFileSync(hcBin, ["server", "stop"], { env: hcEnv, stdio: "ignore" }); }
    catch (err: unknown) { if (!(err instanceof Error)) throw err; }
    await rm(root, { recursive: true, force: true });
  });
  const claudeOut = join(root, "claude-out.json");
  const agyOut = join(root, "agy-out.json");
  const claudeStub = join(root, "fake-claude.mjs");
  const agyStub = join(root, "fake-agy.mjs");
  await writeExecutableStub(
    claudeStub,
    `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(claudeOut)}, JSON.stringify({ argv: process.argv.slice(2), credFile: process.env.ORCA_HOOK_CREDENTIAL_FILE ?? null }));\n`,
  );
  await writeExecutableStub(
    agyStub,
    `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(agyOut)}, JSON.stringify({ argv: process.argv.slice(2), credFile: process.env.ORCA_HOOK_CREDENTIAL_FILE ?? null }));\n`,
  );
  return { root, hcEnv, claudeOut, agyOut, claudeStub, agyStub };
}

it("launches claude and agy stubs inside an isolated HC_SESSION via POST /api/agents/launch", async () => {
  const envFixture = await prepareIsolatedHerdrEnv();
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
