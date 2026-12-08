import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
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
import { z } from "zod";
import type { HerdrClientPort } from "../../../adapters/herdr-types.ts";
import { stageRoleAssets } from "./role-staging.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const CLI_BIN_PATH = join(REPO_ROOT, "apps/cli/src/bin.ts");
const ROLE_TOKEN = "role_e2e_token_0123456789abcdef0123456789";
const GIT_SETUP_ENV = { PATH: "/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

export const PushReqSchema = z.object({
  projectId: z.string(),
  branch: z.string(),
  forceWithLease: z.boolean().optional(),
  source: z.object({ kind: z.string(), repoPath: z.string().optional() }),
});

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

export interface AiShimE2eHarness {
  readonly root: string;
  readonly repoDir: string;
  readonly otherRepoDir: string;
  readonly remoteBareDir: string;
  readonly directPushLogPath: string;
  readonly gitShimPath: string;
  readonly ghShimPath: string;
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

function writeForbiddenJson(res: ServerResponse, procedure: string): void {
  res.statusCode = 403;
  res.end(JSON.stringify({
    code: "FORBIDDEN", status: 403, message: "Forbidden project",
    data: { params: { identity: "role", procedure }, retryable: false, aiHint: "check_permissions" },
  }));
}

function respondPushEndpoint(res: ServerResponse, parsedBody: unknown, expectedProjectId: string, blocked: boolean): void {
  const pushReq = PushReqSchema.safeParse(parsedBody);
  if (!pushReq.success || pushReq.data.projectId !== expectedProjectId) {
    writeForbiddenJson(res, "frontGate.pushCode");
    return;
  }
  res.statusCode = 200;
  res.end(JSON.stringify(
    blocked
      ? {
          outcome: "blocked", projectId: expectedProjectId, branch: pushReq.data.branch,
          blockId: "fgb:0194b8c2a1f0", contentFingerprint: "b".repeat(64), allowable: false,
          findings: [{ category: "secret", location: "commit:leak.txt", allowable: false }],
        }
      : {
          outcome: "pushed", projectId: expectedProjectId, branch: pushReq.data.branch,
          pushedCommitCount: 1, headSha: "a".repeat(40), approvedBlockId: null,
        },
  ));
}

function respondGithubEndpoint(res: ServerResponse, parsedBody: unknown, expectedProjectId: string): void {
  const ghReq = GhReqSchema.safeParse(parsedBody);
  if (!ghReq.success || ghReq.data.projectId !== expectedProjectId) {
    writeForbiddenJson(res, "frontGate.githubProxy");
    return;
  }
  res.statusCode = 200;
  res.end(JSON.stringify({
    outcome: "completed", action: ghReq.data.operation.action, repo: "acme/demo",
    data: { number: 97, ok: true }, approvedBlockId: null,
  }));
}

async function handleMockRequest(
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
  if (urlPath === "/api/front-gate/push") { respondPushEndpoint(res, parsedBody, expectedProjectId, state.isBlocked()); return; }
  if (urlPath === "/api/front-gate/github") { respondGithubEndpoint(res, parsedBody, expectedProjectId); return; }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not_found" }));
}

function commitSetupFile(repoDir: string, fileName: string, content: string, msg: string): void {
  writeFileSync(join(repoDir, fileName), content, "utf8");
  execFileSync("/usr/bin/git", ["-C", repoDir, "add", fileName], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", repoDir, "-c", "user.name=orca-ai", "-c", "user.email=12345+orca-ai@users.noreply.github.com", "commit", "-q", "-m", msg], { env: GIT_SETUP_ENV });
}

function initHarnessRepos(root: string, includeMultiBranch: boolean): {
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
  for (const dir of [remoteBareDir, repoDir, otherRepoDir]) mkdirSync(dir, { recursive: true });

  execFileSync("/usr/bin/git", ["init", "-q", "--bare", "-b", "feat/97", remoteBareDir], { env: GIT_SETUP_ENV });
  const hookPath = join(remoteBareDir, "hooks", "pre-receive");
  writeFileSync(hookPath, `#!/bin/sh\ncat >> ${JSON.stringify(directPushLogPath)}\n`, { mode: 0o755 });
  chmodSync(hookPath, 0o755);

  execFileSync("/usr/bin/git", ["-C", repoDir, "init", "-q", "-b", "feat/97"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", repoDir, "remote", "add", "origin", "https://github.com/acme/demo.git"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", repoDir, "remote", "set-url", "--push", "origin", remoteBareDir], { env: GIT_SETUP_ENV });
  commitSetupFile(repoDir, "README.md", "base\n", "base");
  execFileSync("/usr/bin/git", ["-C", repoDir, "push", "-q", "origin", "feat/97"], { env: GIT_SETUP_ENV });
  writeFileSync(directPushLogPath, "", "utf8");
  const baseSha = execFileSync("/usr/bin/git", ["--git-dir", remoteBareDir, "rev-parse", "refs/heads/feat/97"], { env: GIT_SETUP_ENV, encoding: "utf8" }).trim();

  if (includeMultiBranch) {
    execFileSync("/usr/bin/git", ["-C", repoDir, "checkout", "-q", "-b", "feat/other"], { env: GIT_SETUP_ENV });
    commitSetupFile(repoDir, "other-branch.txt", "other branch\n", "other-branch");
    execFileSync("/usr/bin/git", ["-C", repoDir, "checkout", "-q", "feat/97"], { env: GIT_SETUP_ENV });
  }
  commitSetupFile(repoDir, "unpushed.txt", "candidate change\n", "candidate");

  execFileSync("/usr/bin/git", ["-C", otherRepoDir, "init", "-q", "-b", "feat/97"], { env: GIT_SETUP_ENV });
  execFileSync("/usr/bin/git", ["-C", otherRepoDir, "remote", "add", "origin", "https://github.com/other-org/other-repo.git"], { env: GIT_SETUP_ENV });
  commitSetupFile(otherRepoDir, "other.txt", "other repo\n", "other-init");
  return { repoDir, otherRepoDir, remoteBareDir, directPushLogPath, baseSha };
}

function provisionRealAiAccount(root: string, aiHome: string, mockOrigin: string): void {
  const scriptsDir = join(root, "scripts");
  const localBin = join(aiHome, ".local/bin");
  mkdirSync(localBin, { recursive: true, mode: 0o700 });
  const orcaWrapperPath = join(localBin, "orca");
  writeFileSync(orcaWrapperPath, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_BIN_PATH)} "$@"\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(orcaWrapperPath, 0o755);
  for (const tool of ["hc", "node", "pnpm", "gitleaks", "claude", "agy"]) {
    const toolPath = join(localBin, tool);
    writeFileSync(toolPath, `#!/bin/sh\necho "${tool} 1.0.0"\n`, { encoding: "utf8", mode: 0o755 });
    chmodSync(toolPath, 0o755);
  }
  execFileSync(process.execPath, [CLI_BIN_PATH, "setup", "--output-dir", scriptsDir, "--ai-user", "orca-ai", "--owner-user", "alice", "--url", mockOrigin], { env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: root }, stdio: "pipe" });
  execFileSync("bash", [join(scriptsDir, "orca-ai-provision.sh")], { env: { PATH: `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, HOME: aiHome }, stdio: "pipe" });
}

async function startMockServer(projectId: string, requests: RecordedRequest[], isBlocked: () => boolean): Promise<{ readonly server: Server; readonly mockOrigin: string }> {
  const server = createServer((req, res) => {
    handleMockRequest(req, res, projectId, { requests, isBlocked }).catch((err: unknown) => {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : "server_err" }));
    });
  });
  await new Promise<void>((res, rej) => { server.once("error", rej); server.listen(0, "127.0.0.1", () => { res(); }); });
  const addr = server.address();
  if (typeof addr !== "object" || addr === null) throw new Error("missing_addr");
  return { server, mockOrigin: `http://127.0.0.1:${String(addr.port)}` };
}

async function stageAiRoleEnv(root: string, aiHome: string, repoDir: string, mockOrigin: string): Promise<Readonly<Record<string, string>>> {
  const staged = await stageRoleAssets({
    roleInstanceId: RoleInstanceIdSchema.parse("rol:0194b8c2a1f0"),
    role: "worker", provider: "claude_code", model: "claude-sonnet-4-5", effort: undefined,
    launchCommand: ["claude"], accountSlot: null, cwd: repoDir, location: "local",
    machineName: null, machineCode: "m2", localBaseDir: join(root, "staged-roles"),
    backendUrl: `${mockOrigin}/api`, roleToken: ROLE_TOKEN, hookToken: null,
    herdrClient: UNUSED_HERDR_CLIENT, remoteExecTimeoutSeconds: 10,
  });
  return {
    ...staged.env, HOME: aiHome, USER: "orca-ai", LOGNAME: "orca-ai", LANG: "C.UTF-8",
    PATH: `${join(aiHome, ".local/bin")}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
    HC_TERMINAL_ID: "t-role-97",
  };
}

export async function createAiShimE2eHarness(options?: { readonly prefix?: string; readonly includeMultiBranch?: boolean }): Promise<AiShimE2eHarness> {
  const projectId = deriveRemoteProjectId("https://github.com/acme/demo.git");
  if (projectId === null) throw new Error("expected_project_id");
  const root = mkdtempSync(join(tmpdir(), options?.prefix ?? "orca-ai-shim-e2e-"));
  const requests: RecordedRequest[] = [];
  let blockPush = false;

  const { server, mockOrigin } = await startMockServer(projectId, requests, () => blockPush);
  const aiHome = join(root, "ai-home");
  mkdirSync(aiHome, { recursive: true, mode: 0o700 });
  const repos = initHarnessRepos(root, options?.includeMultiBranch === true);
  provisionRealAiAccount(root, aiHome, mockOrigin);
  const roleEnv = await stageAiRoleEnv(root, aiHome, repos.repoDir, mockOrigin);

  return {
    root, ...repos,
    gitShimPath: join(aiHome, ".local/bin/git"),
    ghShimPath: join(aiHome, ".local/bin/gh"),
    roleEnv, mockOrigin, requests,
    get blockPush() { return blockPush; },
    set blockPush(val: boolean) { blockPush = val; },
    close: () => new Promise<void>((res) => { server.close(() => { rmSync(root, { recursive: true, force: true }); res(); }); }),
  };
}

export function resetAiShimHarnessState(h: AiShimE2eHarness): void {
  h.requests.length = 0;
  h.blockPush = false;
  execFileSync("/usr/bin/git", ["--git-dir", h.remoteBareDir, "update-ref", "refs/heads/feat/97", h.baseSha], { env: GIT_SETUP_ENV });
  spawnSync("/usr/bin/git", ["-C", h.repoDir, "config", "--local", "--remove-section", "alias"], { env: GIT_SETUP_ENV, stdio: "ignore" });
  writeFileSync(h.directPushLogPath, "", "utf8");
}

export function setLocalGitAlias(repoDir: string, aliasKey: string, aliasValue: string): void {
  execFileSync("/usr/bin/git", ["-C", repoDir, "config", "--local", `alias.${aliasKey}`, aliasValue], { env: GIT_SETUP_ENV });
}

export function runShimCommand(bin: string, args: readonly string[], cwd: string, env: Readonly<Record<string, string>>): Promise<CommandOutcome> {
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

export function readRemoteHead(h: AiShimE2eHarness): string {
  return execFileSync("/usr/bin/git", ["--git-dir", h.remoteBareDir, "rev-parse", "refs/heads/feat/97"], { env: GIT_SETUP_ENV, encoding: "utf8" }).trim();
}

export function readDirectGitPushLines(h: AiShimE2eHarness): readonly string[] {
  if (!existsSync(h.directPushLogPath)) return [];
  const raw = readFileSync(h.directPushLogPath, "utf8").trim();
  return raw.length > 0 ? raw.split("\n") : [];
}
