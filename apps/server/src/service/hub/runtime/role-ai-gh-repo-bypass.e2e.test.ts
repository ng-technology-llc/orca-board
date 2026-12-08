import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTRACT_VERSION,
  GithubAllowedActionSchema,
  RoleInstanceIdSchema,
  deriveRemoteProjectId,
  parseJson,
} from "@orca-board/contract";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import type { HerdrClientPort } from "../../../adapters/herdr-types.ts";
import { stageRoleAssets } from "./role-staging.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const CLI_BIN_PATH = join(REPO_ROOT, "apps/cli/src/bin.ts");
const ROLE_TOKEN = "role_e2e_token_0123456789abcdef0123456789";
const GIT_SETUP_ENV = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

const GhReqSchema = z.object({
  projectId: z.string(),
  operation: z.object({ action: GithubAllowedActionSchema }),
});

interface RecordedRequest {
  readonly path: string;
  readonly body: unknown;
}

interface CommandOutcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface GhShimHarness {
  readonly repoDir: string;
  readonly ghShimPath: string;
  readonly roleEnv: Readonly<Record<string, string>>;
  readonly requests: RecordedRequest[];
  readonly close: () => Promise<void>;
}

const UNUSED_HERDR_CLIENT: HerdrClientPort = {
  start: () => Promise.resolve(),
  close: () => Promise.resolve(),
  isConnected: () => false,
  listTerminals: () => Promise.reject(new Error("unused")),
  listMachines: () => Promise.reject(new Error("unused")),
  execOnMachine: () => Promise.reject(new Error("unused")),
};

function readHttpBody(req: IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => { chunks.push(c); });
    req.once("end", () => { res(Buffer.concat(chunks).toString("utf8")); });
    req.once("error", rej);
  });
}

async function handleGhMockRequest(
  req: IncomingMessage,
  res: ServerResponse,
  expectedProjectId: string,
  requests: RecordedRequest[],
): Promise<void> {
  const raw = await readHttpBody(req);
  const urlPath = req.url ?? "/";
  const parsedBody = raw.length > 0 && urlPath.startsWith("/api/") ? parseJson(raw, z.unknown()) : null;
  requests.push({ path: urlPath, body: parsedBody });
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-orca-contract-version", CONTRACT_VERSION);

  if (urlPath !== "/api/front-gate/github") {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not_found" }));
    return;
  }
  const ghReq = GhReqSchema.safeParse(parsedBody);
  if (!ghReq.success || ghReq.data.projectId !== expectedProjectId) {
    res.statusCode = 403;
    res.end(
      JSON.stringify({
        code: "FORBIDDEN",
        status: 403,
        message: "Forbidden project",
        data: {
          params: { identity: "role", procedure: "frontGate.githubProxy" },
          retryable: false,
          aiHint: "check_permissions",
        },
      }),
    );
    return;
  }
  res.statusCode = 200;
  res.end(
    JSON.stringify({
      outcome: "completed",
      action: ghReq.data.operation.action,
      repo: "acme/demo",
      data: { number: 97, ok: true },
      approvedBlockId: null,
    }),
  );
}

function initBoundRepo(root: string): string {
  const repoDir = join(root, "repo");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("/usr/bin/git", ["-C", repoDir, "init", "-q", "-b", "feat/97"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", repoDir, "remote", "add", "origin", "https://github.com/acme/demo.git"], { env: GIT_SETUP_ENV });
  writeFileSync(join(repoDir, "README.md"), "demo\n", "utf8");
  execFileSync("/usr/bin/git", ["-C", repoDir, "add", "README.md"], { env: GIT_SETUP_ENV });
  execFileSync(
    "/usr/bin/git",
    ["-C", repoDir, "-c", "user.name=orca-ai", "-c", "user.email=12345+orca-ai@users.noreply.github.com", "commit", "-q", "-m", "init"],
    { env: GIT_SETUP_ENV },
  );
  return repoDir;
}

function provisionRealAiAccount(root: string, aiHome: string, mockOrigin: string): void {
  const scriptsDir = join(root, "scripts");
  execFileSync(
    process.execPath,
    [CLI_BIN_PATH, "setup", "--output-dir", scriptsDir, "--ai-user", "orca-ai", "--owner-user", "alice", "--url", mockOrigin],
    { env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: root }, stdio: "pipe" },
  );
  execFileSync("bash", [join(scriptsDir, "orca-ai-provision.sh")], {
    env: { PATH: `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, HOME: aiHome },
    stdio: "pipe",
  });
  const orcaWrapperPath = join(aiHome, ".local/bin/orca");
  writeFileSync(
    orcaWrapperPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_BIN_PATH)} "$@"\n`,
    { encoding: "utf8", mode: 0o755 },
  );
  chmodSync(orcaWrapperPath, 0o755);
}

async function createGhShimHarness(): Promise<GhShimHarness> {
  const projectId = deriveRemoteProjectId("https://github.com/acme/demo.git");
  if (projectId === null) throw new Error("expected_project_id");
  const root = mkdtempSync(join(tmpdir(), "orca-ai-gh-bypass-"));
  const requests: RecordedRequest[] = [];

  const server = createServer((req, res) => {
    handleGhMockRequest(req, res, projectId, requests).catch((err: unknown) => {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : "server_err" }));
    });
  });
  await new Promise<void>((res, rej) => {
    server.once("error", rej);
    server.listen(0, "127.0.0.1", () => { res(); });
  });
  const addr = server.address();
  if (typeof addr !== "object" || addr === null) throw new Error("missing_addr");
  const mockOrigin = `http://127.0.0.1:${String(addr.port)}`;

  const aiHome = join(root, "ai-home");
  mkdirSync(aiHome, { recursive: true, mode: 0o700 });
  const repoDir = initBoundRepo(root);
  provisionRealAiAccount(root, aiHome, mockOrigin);

  const staged = await stageRoleAssets({
    roleInstanceId: RoleInstanceIdSchema.parse("rol:0194b8c2a1f0"),
    role: "worker",
    provider: "claude_code",
    model: "claude-sonnet-4-5",
    effort: undefined,
    launchCommand: ["claude"],
    accountSlot: null,
    cwd: repoDir,
    location: "local",
    machineName: null,
    machineCode: "m2",
    localBaseDir: join(root, "staged-roles"),
    backendUrl: `${mockOrigin}/api`,
    roleToken: ROLE_TOKEN,
    hookToken: null,
    herdrClient: UNUSED_HERDR_CLIENT,
    remoteExecTimeoutSeconds: 10,
  });

  return {
    repoDir,
    ghShimPath: join(aiHome, ".local/bin/gh"),
    roleEnv: {
      ...staged.env,
      HOME: aiHome,
      USER: "orca-ai",
      LOGNAME: "orca-ai",
      LANG: "C.UTF-8",
      PATH: `${join(aiHome, ".local/bin")}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
      HC_TERMINAL_ID: "t-role-97",
    },
    requests,
    close: () =>
      new Promise<void>((res) => {
        server.close(() => {
          rmSync(root, { recursive: true, force: true });
          res();
        });
      }),
  };
}

function runCommand(
  bin: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>>,
): Promise<CommandOutcome> {
  return new Promise((res, rej) => {
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => { outChunks.push(c); });
    child.stderr.on("data", (c: Buffer) => { errChunks.push(c); });
    child.once("error", rej);
    child.once("close", (code) => {
      res({ code, stdout: Buffer.concat(outChunks).toString("utf8"), stderr: Buffer.concat(errChunks).toString("utf8") });
    });
  });
}

let harness: GhShimHarness;

beforeAll(async () => {
  harness = await createGhShimHarness();
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  harness.requests.length = 0;
});

it("拒绝 orca gh 带 -R / --repo 跨仓读写或静默落入当前绑定仓库", async () => {
  const crossCases: ReadonlyArray<readonly string[]> = [
    ["issue", "comment", "97", "-R", "other-org/other-repo", "-b", "cross-repo comment"],
    ["pr", "view", "164", "--repo", "other-org/other-repo"],
    ["issue", "view", "97", "--repo=other-org/other-repo"],
    ["-R", "other-org/other-repo", "issue", "view", "97"],
  ];

  for (const args of crossCases) {
    const res = await runCommand(harness.ghShimPath, args, harness.repoDir, harness.roleEnv);
    expect(res.code, `跨仓参数必须被拒：gh ${args.join(" ")}`).not.toBe(0);
  }
  expect(
    harness.requests.filter((r) => r.path === "/api/front-gate/github"),
    "跨仓请求不得静默丢掉 -R/--repo 后发往当前绑定项目的前台接口",
  ).toEqual([]);
});

it("正常用法：本仓 gh issue view / pr view（含同仓 -R / --repo）经前台照常放行", async () => {
  const plainView = await runCommand(harness.ghShimPath, ["issue", "view", "97"], harness.repoDir, harness.roleEnv);
  expect(plainView.code, plainView.stderr).toBe(0);

  const sameRepoShort = await runCommand(
    harness.ghShimPath,
    ["issue", "view", "97", "-R", "acme/demo"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(sameRepoShort.code, sameRepoShort.stderr).toBe(0);

  const sameRepoLong = await runCommand(
    harness.ghShimPath,
    ["pr", "view", "164", "--repo", "acme/demo", "--comments"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(sameRepoLong.code, sameRepoLong.stderr).toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/github")).toHaveLength(3);
});
