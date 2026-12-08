import { execFile, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  CONTRACT_VERSION,
  RoleInstanceIdSchema,
  deriveRemoteProjectId,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { HerdrClientPort } from "../../../adapters/herdr-types.ts";
import { stageRoleAssets } from "./role-staging.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const CLI_BIN_PATH = join(REPO_ROOT, "apps/cli/src/bin.ts");
const ROLE_TOKEN = "role_e2e_token_0123456789abcdef0123456789";

interface RecordedRequest {
  readonly path: string;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function readHttpBody(req: IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => { chunks.push(chunk); });
    req.once("end", () => { res(Buffer.concat(chunks).toString("utf8")); });
    req.once("error", rej);
  });
}

async function handleMockRequest(
  req: IncomingMessage,
  res: ServerResponse,
  expectedProjectId: string,
  requests: RecordedRequest[],
): Promise<void> {
  const rawBody = await readHttpBody(req);
  const parsedBody: unknown = rawBody.length > 0 ? parseJson(rawBody, z.unknown()) : null;
  const urlPath = req.url ?? "/";
  requests.push({ path: urlPath, authorization: req.headers.authorization, body: parsedBody });
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-orca-contract-version", CONTRACT_VERSION);
  if (urlPath === "/api/front-gate/push") {
    res.statusCode = 200;
    res.end(JSON.stringify({
      outcome: "pushed", projectId: expectedProjectId, branch: "feat/97",
      pushedCommitCount: 1, headSha: "a".repeat(40), approvedBlockId: null,
    }));
    return;
  }
  if (urlPath === "/api/front-gate/github") {
    res.statusCode = 200;
    res.end(JSON.stringify({
      outcome: "completed", action: "issue_view", repo: "acme/demo",
      data: { number: 97, title: "AI account setup" }, approvedBlockId: null,
    }));
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not_found" }));
}

async function startMockFrontGateServer(
  expectedProjectId: string,
): Promise<{
  readonly origin: string;
  readonly requests: RecordedRequest[];
  readonly close: () => Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    handleMockRequest(req, res, expectedProjectId, requests).catch((err: unknown) => {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : "mock_error" }));
    });
  });
  await new Promise<void>((res, rej) => {
    server.once("error", rej);
    server.listen(0, "127.0.0.1", () => { res(); });
  });
  const addr = server.address();
  if (typeof addr !== "object" || addr === null) throw new Error("server_address_missing");
  return {
    origin: `http://127.0.0.1:${String(addr.port)}`,
    requests,
    close: () => new Promise<void>((res) => { server.close(() => { res(); }); }),
  };
}

function initTempGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  const gitEnv = { PATH: "/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  execFileSync("/usr/bin/git", ["-C", repoDir, "init", "-b", "feat/97"], { env: gitEnv, stdio: "pipe" });
  execFileSync("/usr/bin/git", ["-C", repoDir, "remote", "add", "origin", "https://github.com/acme/demo.git"], { env: gitEnv, stdio: "pipe" });
  writeFileSync(join(repoDir, "README.md"), "demo\n", "utf8");
  execFileSync("/usr/bin/git", ["-C", repoDir, "add", "README.md"], { env: gitEnv, stdio: "pipe" });
  execFileSync(
    "/usr/bin/git",
    ["-C", repoDir, "-c", "user.name=orca-ai", "-c", "user.email=12345+orca-ai@users.noreply.github.com", "commit", "-m", "init"],
    { env: gitEnv, stdio: "pipe" },
  );
}

const UNUSED_HERDR_CLIENT: HerdrClientPort = {
  start: () => Promise.resolve(),
  close: () => Promise.resolve(),
  isConnected: () => false,
  listTerminals: () => Promise.reject(new Error("unused")),
  listMachines: () => Promise.reject(new Error("unused")),
  execOnMachine: () => Promise.reject(new Error("unused")),
};

function provisionAiShims(root: string, aiHome: string, mockOrigin: string): void {
  const scriptsDir = join(root, "scripts");
  const localBin = join(aiHome, ".local/bin");
  mkdirSync(localBin, { recursive: true, mode: 0o700 });
  const orcaWrapperPath = join(localBin, "orca");
  writeFileSync(
    orcaWrapperPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_BIN_PATH)} "$@"\n`,
    { encoding: "utf8", mode: 0o755 },
  );
  chmodSync(orcaWrapperPath, 0o755);
  for (const tool of ["hc", "node", "pnpm", "gitleaks", "claude", "agy"]) {
    const p = join(localBin, tool);
    writeFileSync(p, `#!/bin/sh\necho "${tool} 1.0.0"\n`, { encoding: "utf8", mode: 0o755 });
    chmodSync(p, 0o755);
  }
  execFileSync(
    process.execPath,
    [CLI_BIN_PATH, "setup", "--output-dir", scriptsDir, "--ai-user", "orca-ai", "--owner-user", "alice", "--url", mockOrigin],
    { env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: root }, stdio: "pipe" },
  );
  execFileSync("bash", [join(scriptsDir, "orca-ai-provision.sh")], {
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: aiHome },
    stdio: "pipe",
  });
}

it("runs real git/gh shims through real orca CLI using stageRoleAssets ORCA_TOKEN_FILE and backendUrl", async () => {
  const projectId = deriveRemoteProjectId("https://github.com/acme/demo.git");
  if (projectId === null) throw new Error("expected_project_id");
  const mockServer = await startMockFrontGateServer(projectId);
  try {
    const root = makeTempDir("orca-role-fg-e2e-");
    const repoDir = join(root, "repo");
    const aiHome = join(root, "ai-home");
    mkdirSync(aiHome, { recursive: true, mode: 0o700 });
    initTempGitRepo(repoDir);
    provisionAiShims(root, aiHome, mockServer.origin);

    const staged = await stageRoleAssets({
      roleInstanceId: RoleInstanceIdSchema.parse("rol:0194b8c2a1f0"),
      role: "worker", provider: "claude_code", model: "claude-sonnet-4-5", effort: undefined,
      launchCommand: ["claude"], accountSlot: null, cwd: repoDir, location: "local",
      machineName: null, machineCode: "m2", localBaseDir: join(root, "staged-roles"),
      backendUrl: `${mockServer.origin}/api`, roleToken: ROLE_TOKEN, hookToken: null,
      herdrClient: UNUSED_HERDR_CLIENT, remoteExecTimeoutSeconds: 10,
    });

    expect(staged.env["ORCA_URL"]).toBe(mockServer.origin);
    expect(staged.env["ORCA_TOKEN_FILE"]).toBe(staged.roleCredentialFilePath);

    const baseRoleEnv: Record<string, string> = {
      ...staged.env, HOME: aiHome,
      PATH: `${join(aiHome, ".local/bin")}:/usr/local/bin:/usr/bin:/bin`,
      HC_TERMINAL_ID: "t-role-97",
    };
    const pushRes = await execFileAsync(join(aiHome, ".local/bin/git"), ["push", "origin", "feat/97"], {
      cwd: repoDir, env: baseRoleEnv, encoding: "utf8",
    });
    expect(pushRes.stdout).toContain('"outcome": "pushed"');

    const envWithoutOrcaUrl: Record<string, string> = { ...baseRoleEnv };
    delete envWithoutOrcaUrl["ORCA_URL"];
    const ghRes = await execFileAsync(join(aiHome, ".local/bin/gh"), ["issue", "view", "97"], {
      cwd: repoDir, env: envWithoutOrcaUrl, encoding: "utf8",
    });
    expect(ghRes.stdout).toContain('"number": 97');
    expect(mockServer.requests).toHaveLength(2);
    expect(mockServer.requests[0]?.path).toBe("/api/front-gate/push");
    expect(mockServer.requests[0]?.authorization).toBe(`Bearer ${ROLE_TOKEN}`);
    expect(mockServer.requests[1]?.path).toBe("/api/front-gate/github");
    expect(mockServer.requests[1]?.authorization).toBe(`Bearer ${ROLE_TOKEN}`);
  } finally {
    await mockServer.close();
  }
});
