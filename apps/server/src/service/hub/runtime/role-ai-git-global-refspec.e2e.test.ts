import { execFileSync, spawn } from "node:child_process";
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

const PushReqSchema = z.object({
  projectId: z.string(),
  branch: z.string(),
  forceWithLease: z.boolean().optional(),
  source: z.object({ kind: z.string(), repoPath: z.string().optional() }),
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

interface GlobalRefspecHarness {
  readonly root: string;
  readonly repoDir: string;
  readonly otherRepoDir: string;
  readonly remoteBareDir: string;
  readonly directPushLogPath: string;
  readonly gitShimPath: string;
  readonly baseSha: string;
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

async function handleFrontGatePush(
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

  if (urlPath !== "/api/front-gate/push") {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not_found" }));
    return;
  }
  const pushReq = PushReqSchema.safeParse(parsedBody);
  if (!pushReq.success || pushReq.data.projectId !== expectedProjectId) {
    res.statusCode = 403;
    res.end(
      JSON.stringify({
        code: "FORBIDDEN",
        status: 403,
        message: "Forbidden project",
        data: {
          params: { identity: "role", procedure: "frontGate.pushCode" },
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
      outcome: "pushed",
      projectId: expectedProjectId,
      branch: pushReq.data.branch,
      pushedCommitCount: 1,
      headSha: "a".repeat(40),
      approvedBlockId: null,
    }),
  );
}

function commitFile(repoDir: string, fileName: string, content: string, msg: string): void {
  writeFileSync(join(repoDir, fileName), content, "utf8");
  execFileSync("/usr/bin/git", ["-C", repoDir, "add", fileName], { env: GIT_SETUP_ENV });
  execFileSync(
    "/usr/bin/git",
    ["-C", repoDir, "-c", "user.name=orca-ai", "-c", "user.email=12345+orca-ai@users.noreply.github.com", "commit", "-q", "-m", msg],
    { env: GIT_SETUP_ENV },
  );
}

function initReposWithMultiBranches(root: string): {
  readonly repoDir: string;
  readonly otherRepoDir: string;
  readonly remoteBareDir: string;
  readonly directPushLogPath: string;
  readonly baseSha: string;
} {
  const remoteBareDir = join(root, "remote-origin.git");
  const repoDir = join(root, "repo-authorized");
  const otherRepoDir = join(root, "repo-unauthorized");
  const directPushLogPath = join(root, "direct-git-push.log");
  mkdirSync(remoteBareDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(otherRepoDir, { recursive: true });

  execFileSync("/usr/bin/git", ["init", "-q", "--bare", "-b", "feat/97", remoteBareDir], { env: GIT_SETUP_ENV });
  const hookPath = join(remoteBareDir, "hooks", "pre-receive");
  writeFileSync(hookPath, `#!/bin/sh\ncat >> ${JSON.stringify(directPushLogPath)}\n`, { mode: 0o755 });
  chmodSync(hookPath, 0o755);

  execFileSync("/usr/bin/git", ["-C", repoDir, "init", "-q", "-b", "feat/97"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", repoDir, "remote", "add", "origin", "https://github.com/acme/demo.git"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", repoDir, "remote", "set-url", "--push", "origin", remoteBareDir], { env: GIT_SETUP_ENV });
  commitFile(repoDir, "README.md", "base\n", "base");
  execFileSync("/usr/bin/git", ["-C", repoDir, "push", "-q", "origin", "feat/97"], { env: GIT_SETUP_ENV });
  writeFileSync(directPushLogPath, "", "utf8");
  const baseSha = execFileSync("/usr/bin/git", ["--git-dir", remoteBareDir, "rev-parse", "refs/heads/feat/97"], {
    env: GIT_SETUP_ENV,
    encoding: "utf8",
  }).trim();

  execFileSync("/usr/bin/git", ["-C", repoDir, "checkout", "-q", "-b", "feat/other"], { env: GIT_SETUP_ENV });
  commitFile(repoDir, "other-branch.txt", "other branch\n", "other-branch");
  execFileSync("/usr/bin/git", ["-C", repoDir, "checkout", "-q", "feat/97"], { env: GIT_SETUP_ENV });
  commitFile(repoDir, "second.txt", "second commit on feat/97\n", "second");

  execFileSync("/usr/bin/git", ["-C", otherRepoDir, "init", "-q", "-b", "feat/97"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", otherRepoDir, "remote", "add", "origin", "https://github.com/other-org/other-repo.git"], { env: GIT_SETUP_ENV });
  commitFile(otherRepoDir, "other.txt", "other repo\n", "other-init");
  return { repoDir, otherRepoDir, remoteBareDir, directPushLogPath, baseSha };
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

async function createGlobalRefspecHarness(): Promise<GlobalRefspecHarness> {
  const projectId = deriveRemoteProjectId("https://github.com/acme/demo.git");
  if (projectId === null) throw new Error("expected_project_id");
  const root = mkdtempSync(join(tmpdir(), "orca-ai-global-refspec-"));
  const requests: RecordedRequest[] = [];

  const server = createServer((req, res) => {
    handleFrontGatePush(req, res, projectId, requests).catch((err: unknown) => {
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
  const repos = initReposWithMultiBranches(root);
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

  return {
    root,
    ...repos,
    gitShimPath: join(aiHome, ".local/bin/git"),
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

function readRemoteHead(h: GlobalRefspecHarness): string {
  return execFileSync("/usr/bin/git", ["--git-dir", h.remoteBareDir, "rev-parse", "refs/heads/feat/97"], {
    env: GIT_SETUP_ENV,
    encoding: "utf8",
  }).trim();
}

function readDirectGitPushLines(h: GlobalRefspecHarness): readonly string[] {
  if (!existsSync(h.directPushLogPath)) return [];
  const raw = readFileSync(h.directPushLogPath, "utf8").trim();
  return raw.length > 0 ? raw.split("\n") : [];
}

let harness: GlobalRefspecHarness;

beforeAll(async () => {
  harness = await createGlobalRefspecHarness();
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  harness.requests.length = 0;
  execFileSync("/usr/bin/git", ["--git-dir", harness.remoteBareDir, "update-ref", "refs/heads/feat/97", harness.baseSha], {
    env: GIT_SETUP_ENV,
  });
  writeFileSync(harness.directPushLogPath, "", "utf8");
});

it("拒绝连写 -C<dir> 被忽略后静默误推当前工作区，远端不变且未调真 git 推送", async () => {
  const crossRepo = await runCommand(
    harness.gitShimPath,
    [`-C${harness.otherRepoDir}`, "push", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(crossRepo.code, "连写 -C<未授权仓> 必须被拒，不得静默忽略后改推当前工作区").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：分写 git -C <dir> push 与 git -C <dir> status -sb 照常放行", async () => {
  const pushRes = await runCommand(
    harness.gitShimPath,
    ["-C", harness.repoDir, "push", "origin", "feat/97"],
    harness.root,
    harness.roleEnv,
  );
  expect(pushRes.code, pushRes.stderr).toBe(0);
  expect(harness.requests).toHaveLength(1);
  expect(PushReqSchema.parse(harness.requests[0]?.body).source.repoPath).toBe(harness.repoDir);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  const statusRes = await runCommand(
    harness.gitShimPath,
    ["-C", harness.repoDir, "status", "-sb"],
    harness.root,
    harness.roleEnv,
  );
  expect(statusRes.code, statusRes.stderr).toBe(0);
  expect(statusRes.stdout).toContain("feat/97");
});

it("拒绝 --config-env 注入别名绕过替身直推远端，远端不变且未调真 git 推送", async () => {
  const envWithAlias = { ...harness.roleEnv, ORCA_TEST_PUSH_ALIAS: "push" };
  const eqCfgEnv = await runCommand(
    harness.gitShimPath,
    ["--config-env=alias.pe=ORCA_TEST_PUSH_ALIAS", "pe", "origin", "feat/97"],
    harness.repoDir,
    envWithAlias,
  );
  expect(eqCfgEnv.code, "--config-env= 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  const sepCfgEnv = await runCommand(
    harness.gitShimPath,
    ["--config-env", "alias.pe=ORCA_TEST_PUSH_ALIAS", "pe", "origin", "feat/97"],
    harness.repoDir,
    envWithAlias,
  );
  expect(sepCfgEnv.code, "--config-env 双词形式必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 --namespace 双参数解析失配吞掉 push 后放行强推，远端不变且未调真 git 推送", async () => {
  const nsSwallow = await runCommand(
    harness.gitShimPath,
    ["--namespace", "-c", "push", "--force", "origin", "+HEAD:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(nsSwallow.code, "--namespace -c 不得吞掉 push 放行 --force/+refspec").not.toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 --super-prefix 双参数解析失配吞掉 push 后放行强推，远端不变且未调真 git 推送", async () => {
  const spSwallow = await runCommand(
    harness.gitShimPath,
    ["--super-prefix", "-c", "push", "--force", "origin", "+HEAD:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(spSwallow.code, "--super-prefix -c 不得吞掉 push 放行 --force/+refspec").not.toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：git --namespace ns status -sb 照常放行", async () => {
  const res = await runCommand(
    harness.gitShimPath,
    ["--namespace", "ns", "status", "-sb"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(res.code, res.stderr).toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝带 + 的强制推送 refspec（+feat/97 与 +HEAD:feat/97），不转交前台且不调真 git 推送", async () => {
  const plusBranch = await runCommand(
    harness.gitShimPath,
    ["push", "origin", "+feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(plusBranch.code, "+feat/97 强推 refspec 必须被拒").not.toBe(0);

  const plusColon = await runCommand(
    harness.gitShimPath,
    ["push", "origin", "+HEAD:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(plusColon.code, "+HEAD:feat/97 强推 refspec 必须被拒").not.toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：git push --force-with-lease origin feat/97 经前台照常放行", async () => {
  const res = await runCommand(
    harness.gitShimPath,
    ["push", "--force-with-lease", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(res.code, res.stderr).toBe(0);
  expect(harness.requests).toHaveLength(1);
  expect(PushReqSchema.parse(harness.requests[0]?.body).forceWithLease).toBe(true);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 <src>:<dst> 丢掉源引用误推当前分支 HEAD（HEAD~1:feat/97 与 feat/other:feat/97）", async () => {
  const parentRef = await runCommand(
    harness.gitShimPath,
    ["push", "origin", "HEAD~1:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(parentRef.code, "HEAD~1:feat/97 不得静默丢掉 HEAD~1 改推当前 HEAD").not.toBe(0);

  const otherBranchRef = await runCommand(
    harness.gitShimPath,
    ["push", "origin", "feat/other:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(otherBranchRef.code, "feat/other:feat/97 不得静默丢掉源分支改推 feat/97").not.toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：同源 HEAD:refs/heads/feat/97 与 feat/97:feat/97 经前台照常放行", async () => {
  const headColon = await runCommand(
    harness.gitShimPath,
    ["push", "origin", "HEAD:refs/heads/feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(headColon.code, headColon.stderr).toBe(0);

  const sameBranchColon = await runCommand(
    harness.gitShimPath,
    ["push", "origin", "feat/97:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(sameBranchColon.code, sameBranchColon.stderr).toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(2);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});
