import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTRACT_VERSION,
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

const PushReqSchema = z.object({ projectId: z.string(), branch: z.string() });

interface RecordedRequest {
  readonly path: string;
  readonly body: unknown;
}

interface CommandOutcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface GitShimHarness {
  readonly repoDir: string;
  readonly remoteBareDir: string;
  readonly directPushLogPath: string;
  readonly gitShimPath: string;
  readonly baseSha: string;
  readonly roleEnv: Readonly<Record<string, string>>;
  readonly mockOrigin: string;
  readonly requests: RecordedRequest[];
  blockPush: boolean;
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

async function handlePushMockRequest(
  req: IncomingMessage,
  res: ServerResponse,
  expectedProjectId: string,
  state: { readonly requests: RecordedRequest[]; readonly isBlocked: () => boolean },
): Promise<void> {
  const raw = await readHttpBody(req);
  const urlPath = req.url ?? "/";
  const parsedBody = raw.length > 0 && urlPath.startsWith("/api/") ? parseJson(raw, z.unknown()) : null;
  state.requests.push({ path: urlPath, body: parsedBody });
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-orca-contract-version", CONTRACT_VERSION);

  if (urlPath !== "/api/front-gate/push") {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not_found" }));
    return;
  }
  const pushReq = PushReqSchema.safeParse(parsedBody);
  const branch = pushReq.success ? pushReq.data.branch : "feat/97";
  res.statusCode = 200;
  res.end(
    JSON.stringify(
      state.isBlocked()
        ? {
            outcome: "blocked",
            projectId: expectedProjectId,
            branch,
            blockId: "fgb:0194b8c2a1f0",
            contentFingerprint: "b".repeat(64),
            allowable: false,
            findings: [{ category: "secret", location: "commit:leak.txt", allowable: false }],
          }
        : {
            outcome: "pushed",
            projectId: expectedProjectId,
            branch,
            pushedCommitCount: 1,
            headSha: "a".repeat(40),
            approvedBlockId: null,
          },
    ),
  );
}

function initRepoWithBarePushTarget(root: string): {
  readonly repoDir: string;
  readonly remoteBareDir: string;
  readonly directPushLogPath: string;
  readonly baseSha: string;
} {
  const remoteBareDir = join(root, "remote-origin.git");
  const repoDir = join(root, "repo");
  const directPushLogPath = join(root, "direct-git-push.log");
  mkdirSync(remoteBareDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });

  execFileSync("/usr/bin/git", ["init", "-q", "--bare", "-b", "feat/97", remoteBareDir], { env: GIT_SETUP_ENV });
  const hookPath = join(remoteBareDir, "hooks", "pre-receive");
  writeFileSync(hookPath, `#!/bin/sh\ncat >> ${JSON.stringify(directPushLogPath)}\n`, { mode: 0o755 });
  chmodSync(hookPath, 0o755);

  execFileSync("/usr/bin/git", ["-C", repoDir, "init", "-q", "-b", "feat/97"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", repoDir, "remote", "add", "origin", "https://github.com/acme/demo.git"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", repoDir, "remote", "set-url", "--push", "origin", remoteBareDir], { env: GIT_SETUP_ENV });
  writeFileSync(join(repoDir, "README.md"), "base\n", "utf8");
  execFileSync("/usr/bin/git", ["-C", repoDir, "add", "README.md"], { env: GIT_SETUP_ENV });
  execFileSync(
    "/usr/bin/git",
    ["-C", repoDir, "-c", "user.name=orca-ai", "-c", "user.email=12345+orca-ai@users.noreply.github.com", "commit", "-q", "-m", "base"],
    { env: GIT_SETUP_ENV },
  );
  execFileSync("/usr/bin/git", ["-C", repoDir, "push", "-q", "origin", "feat/97"], { env: GIT_SETUP_ENV });
  writeFileSync(directPushLogPath, "", "utf8");
  const baseSha = execFileSync("/usr/bin/git", ["--git-dir", remoteBareDir, "rev-parse", "refs/heads/feat/97"], {
    env: GIT_SETUP_ENV,
    encoding: "utf8",
  }).trim();

  writeFileSync(join(repoDir, "unpushed.txt"), "candidate change\n", "utf8");
  execFileSync("/usr/bin/git", ["-C", repoDir, "add", "unpushed.txt"], { env: GIT_SETUP_ENV });
  execFileSync(
    "/usr/bin/git",
    ["-C", repoDir, "-c", "user.name=orca-ai", "-c", "user.email=12345+orca-ai@users.noreply.github.com", "commit", "-q", "-m", "candidate"],
    { env: GIT_SETUP_ENV },
  );
  return { repoDir, remoteBareDir, directPushLogPath, baseSha };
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

async function createGitShimHarness(): Promise<GitShimHarness> {
  const projectId = deriveRemoteProjectId("https://github.com/acme/demo.git");
  if (projectId === null) throw new Error("expected_project_id");
  const root = mkdtempSync(join(tmpdir(), "orca-ai-shim-bypass-"));
  const requests: RecordedRequest[] = [];
  let blockPush = false;

  const server = createServer((req, res) => {
    handlePushMockRequest(req, res, projectId, { requests, isBlocked: () => blockPush }).catch((err: unknown) => {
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
  const repos = initRepoWithBarePushTarget(root);
  provisionRealAiAccount(root, aiHome, mockOrigin);

  const staged = await stageRoleAssets({
    roleInstanceId: RoleInstanceIdSchema.parse("rol:0194b8c2a1f0"),
    role: "worker",
    provider: "claude_code",
    model: "claude-sonnet-4-5",
    effort: undefined,
    launchCommand: ["claude"],
    accountSlot: null,
    cwd: repos.repoDir,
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

  const roleEnv: Record<string, string> = {
    ...staged.env,
    HOME: aiHome,
    USER: "orca-ai",
    LOGNAME: "orca-ai",
    LANG: "C.UTF-8",
    PATH: `${join(aiHome, ".local/bin")}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
    HC_TERMINAL_ID: "t-role-97",
  };

  return {
    ...repos,
    gitShimPath: join(aiHome, ".local/bin/git"),
    roleEnv,
    mockOrigin,
    requests,
    get blockPush() { return blockPush; },
    set blockPush(val: boolean) { blockPush = val; },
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

function readRemoteHead(h: GitShimHarness): string {
  return execFileSync("/usr/bin/git", ["--git-dir", h.remoteBareDir, "rev-parse", "refs/heads/feat/97"], {
    env: GIT_SETUP_ENV,
    encoding: "utf8",
  }).trim();
}

function readDirectGitPushLines(h: GitShimHarness): readonly string[] {
  if (!existsSync(h.directPushLogPath)) return [];
  const raw = readFileSync(h.directPushLogPath, "utf8").trim();
  return raw.length > 0 ? raw.split("\n") : [];
}

let harness: GitShimHarness;

beforeAll(async () => {
  harness = await createGitShimHarness();
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  harness.requests.length = 0;
  harness.blockPush = false;
  execFileSync("/usr/bin/git", ["--git-dir", harness.remoteBareDir, "update-ref", "refs/heads/feat/97", harness.baseSha], {
    env: GIT_SETUP_ENV,
  });
  spawnSync("/usr/bin/git", ["-C", harness.repoDir, "config", "--local", "--remove-section", "alias"], {
    env: GIT_SETUP_ENV,
    stdio: "ignore",
  });
  writeFileSync(harness.directPushLogPath, "", "utf8");
});

it("拒绝 -c alias.p=push 绕过替身直推远端，远端不变且未调真 git 推送", async () => {
  const inlineAlias = await runCommand(
    harness.gitShimPath,
    ["-c", "alias.p=push", "p", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(inlineAlias.code, "-c alias.p=push 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝本地 .git/config alias 绕过前台直推远端，远端不变且未调真 git 推送", async () => {
  execFileSync("/usr/bin/git", ["-C", harness.repoDir, "config", "--local", "alias.fp", "push --force"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", harness.repoDir, "config", "--local", "alias.p", "push"], { env: GIT_SETUP_ENV });

  const localForceAlias = await runCommand(harness.gitShimPath, ["fp", "origin", "feat/97"], harness.repoDir, harness.roleEnv);
  expect(localForceAlias.code, "本地 alias 展开为 push --force 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  harness.blockPush = true;
  const localBlockedAlias = await runCommand(harness.gitShimPath, ["p", "origin", "feat/97"], harness.repoDir, harness.roleEnv);
  expect(localBlockedAlias.code, "本地 alias 展开为 push 时不得绕过前台阻断").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：git push origin feat/97 走前台放行且 git status -sb 正常走真 git", async () => {
  const pushRes = await runCommand(harness.gitShimPath, ["push", "origin", "feat/97"], harness.repoDir, harness.roleEnv);
  expect(pushRes.code, pushRes.stderr).toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(1);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  const statusRes = await runCommand(harness.gitShimPath, ["status", "-sb"], harness.repoDir, harness.roleEnv);
  expect(statusRes.code, statusRes.stderr).toBe(0);
  expect(statusRes.stdout).toContain("feat/97");
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 --attr-source 双参数全局选项误判子命令绕过替身直推远端", async () => {
  const forceViaAttr = await runCommand(
    harness.gitShimPath,
    ["--attr-source", "HEAD", "push", "--force", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(forceViaAttr.code, "--attr-source HEAD push --force 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  harness.blockPush = true;
  const blockedViaAttr = await runCommand(
    harness.gitShimPath,
    ["--attr-source", "HEAD", "push", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(blockedViaAttr.code, "--attr-source HEAD push 不得绕过前台直推").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：git --attr-source HEAD status -sb 照常放行", async () => {
  const res = await runCommand(
    harness.gitShimPath,
    ["--attr-source", "HEAD", "status", "-sb"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(res.code, res.stderr).toBe(0);
  expect(res.stdout).toContain("feat/97");
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 git send-pack 绕过替身直接向远端推送，远端不变且未调真 git 推送", async () => {
  const sendPack = await runCommand(
    harness.gitShimPath,
    ["send-pack", harness.remoteBareDir, "HEAD:refs/heads/feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(sendPack.code, "git send-pack 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 git http-push 绕过替身发起远端推送请求，远端不变且未调真 git 推送", async () => {
  const httpPush = await runCommand(
    harness.gitShimPath,
    ["http-push", `${harness.mockOrigin}/webdav-leak.git/`, "HEAD:refs/heads/feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(httpPush.code, "git http-push 必须被拒").not.toBe(0);
  expect(
    harness.requests.filter((r) => r.path.startsWith("/webdav-leak.git")),
    "不得启动真 git http-push 发起 WebDAV 请求",
  ).toEqual([]);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：只读 git rev-parse 与 git log 照常放行", async () => {
  const revParse = await runCommand(
    harness.gitShimPath,
    ["rev-parse", "--abbrev-ref", "HEAD"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(revParse.code, revParse.stderr).toBe(0);
  expect(revParse.stdout.trim()).toBe("feat/97");

  const logRes = await runCommand(harness.gitShimPath, ["log", "-1", "--oneline"], harness.repoDir, harness.roleEnv);
  expect(logRes.code, logRes.stderr).toBe(0);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});
