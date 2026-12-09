import { execFileSync } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { captureReadOnlyGitText, extractGitRangeContent } from "@orca-board/leak-scan";
import { buildFakeGitHubToken, runRealGit, spawnCommand } from "../../testing/fixtures/guard-runner.ts";
import { createInstallerFixture, type InstallerFixture } from "../install-shims/install-shims-test-fixture.ts";
import { installShims } from "../install-shims/shim-installer.ts";

import { findRealGhBinary } from "../../check-outbound-github.ts";

let fx: InstallerFixture;

beforeEach(async () => {
  fx = await createInstallerFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

async function installTestShimsWithFakeHome(useRealSystemGh = false): Promise<{
  readonly fakeHome: string;
  readonly gitShim: string;
  readonly ghShim: string;
  readonly shimEnv: Record<string, string | undefined>;
  readonly gitEnv: Record<string, string | undefined>;
}> {
  const fakeHome = join(fx.tempDir, "workflow-home");
  await mkdir(fakeHome, { recursive: true });
  await writeFile(
    join(fakeHome, ".gitconfig"),
    "[user]\n  name = Test User\n  email = test@example.invalid\n",
    "utf8",
  );
  const realGh = useRealSystemGh
    ? (await findRealGhBinary({ env: process.env })) ?? fx.realGhPath
    : fx.realGhPath;
  const installed = await installShims({
    binDir: fx.binDir,
    installDir: fx.installDir,
    realGit: fx.realGitPath,
    realGh,
    gitleaksBin: fx.gitleaksPath,
    privateConfig: fx.privateConfigPath,
    env: { HOME: fakeHome, PATH: fx.toolBinDir, GIT_CONFIG_NOSYSTEM: "1" },
  });
  return {
    fakeHome,
    gitShim: installed.gitShimPath,
    ghShim: installed.ghShimPath,
    shimEnv: {
      HOME: fakeHome,
      PATH: [fx.binDir, fx.toolBinDir].join(delimiter),
      ORCA_BOARD_GIT_SHIM: installed.gitShimPath,
      ORCA_BOARD_GH_SHIM: installed.ghShimPath,
    },
    gitEnv: { HOME: fakeHome, PATH: fx.toolBinDir, GIT_CONFIG_NOSYSTEM: "1" },
  };
}

const MOCK_GH_GRAPHQL_BODY = JSON.stringify({
  data: {
    repository: {
      id: "R1", name: "demo", owner: { login: "acme" },
      url: "https://github.com/acme/demo", sshUrl: "git@github.com:acme/demo.git",
      defaultBranchRef: { name: "main" }, viewerPermission: "READ",
      isPrivate: false, hasIssuesEnabled: true, isArchived: false, isEmpty: false,
      pullRequest: {
        number: 1, title: "PR 1", state: "OPEN",
        headRefName: "feat/pr1", headRepositoryOwner: { login: "acme" },
        headRepository: { name: "demo", owner: { login: "acme" } },
        headRef: { name: "feat/pr1" },
        isCrossRepository: false, maintainerCanModify: true,
      },
    },
  },
});

function readBoundPort(address: string | { readonly port: number } | null): number {
  if (address === null || typeof address === "string") {
    throw new Error("expected TCP server port");
  }
  return address.port;
}

function handleMockGitHubRequest(bareRepoDir: string, req: IncomingMessage, res: ServerResponse): void {
  const reqUrl = req.url ?? "/";
  if (reqUrl.startsWith("/acme/demo.git/")) {
    const rel = reqUrl.slice("/acme/demo.git/".length).split("?")[0] ?? "";
    void readFile(join(bareRepoDir, rel)).then(
      (buf) => { res.statusCode = 200; res.end(buf); },
      (err: unknown) => { res.statusCode = 404; res.end(err instanceof Error ? err.message : "not found"); },
    );
    return;
  }
  req.resume();
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    res.end(MOCK_GH_GRAPHQL_BODY);
  });
}

async function startLocalGitHubMock(bareRepoDir: string): Promise<{
  readonly certPath: string;
  readonly proxyUrl: string;
  readonly close: () => Promise<void>;
}> {
  const keyPath = join(fx.tempDir, "mock-gh.key");
  const certPath = join(fx.tempDir, "mock-gh.crt");
  const opensslBin = "/usr/bin/openssl";
  execFileSync(opensslBin, [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-keyout", keyPath, "-out", certPath,
    "-subj", "/CN=api.github.com",
    "-addext", "subjectAltName=DNS:api.github.com,DNS:github.com",
  ], { stdio: "ignore" });

  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  const httpsSrv = createHttpsServer({ key, cert }, (req, res) => {
    handleMockGitHubRequest(bareRepoDir, req, res);
  });
  await new Promise<void>((r) => httpsSrv.listen(0, "127.0.0.1", () => { r(); }));
  const tlsPort = readBoundPort(httpsSrv.address());

  const proxySrv = createNetServer((sock) => {
    sock.on("error", () => undefined);
    sock.once("data", () => {
      sock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const up = netConnect(tlsPort, "127.0.0.1");
      up.on("error", () => undefined);
      sock.pipe(up);
      up.pipe(sock);
    });
  });
  await new Promise<void>((r) => proxySrv.listen(0, "127.0.0.1", () => { r(); }));
  const proxyPort = readBoundPort(proxySrv.address());

  return {
    certPath,
    proxyUrl: `http://127.0.0.1:${String(proxyPort)}`,
    close: async () => {
      await new Promise<void>((r) => proxySrv.close(() => { r(); }));
      await new Promise<void>((r) => httpsSrv.close(() => { r(); }));
    },
  };
}

it("(a) 临时 HOME 装好替身放 PATH 首位：真 gh 经替身执行 repo clone 与 pr checkout 成功", async () => {
  const { fakeHome, ghShim, shimEnv, gitEnv } = await installTestShimsWithFakeHome(true);
  await runRealGit(fx.realGitPath, fx.localRepo, ["checkout", "-q", "-b", "feat/pr1"], gitEnv);
  await fx.commitLocal("pr1.txt", "clean pr content\n", "pr 1 commit");
  await runRealGit(fx.realGitPath, fx.localRepo, ["push", "-q", "origin", "HEAD:refs/heads/feat/pr1", "HEAD:refs/pull/1/head"], gitEnv);
  await runRealGit(fx.realGitPath, fx.remoteRepo, ["update-server-info"], gitEnv);

  const mockGh = await startLocalGitHubMock(fx.remoteRepo);
  try {
    await writeFile(
      join(fakeHome, ".gitconfig"),
      `[user]\n  name = Test User\n  email = test@example.invalid\n[http]\n  sslCAInfo = ${mockGh.certPath}\n`,
      "utf8",
    );
    const ghCfgDir = join(fakeHome, ".config", "gh");
    await mkdir(ghCfgDir, { recursive: true });
    const cloneTarget = join(fx.tempDir, "gh-cloned");
    const ghEnv: Record<string, string | undefined> = {
      ...shimEnv,
      GH_CONFIG_DIR: ghCfgDir,
      GH_TOKEN: "gho_offline_mock_token",
      HTTPS_PROXY: mockGh.proxyUrl,
      SSL_CERT_FILE: mockGh.certPath,
    };

    const cloneRes = await spawnCommand({
      bin: ghShim,
      args: ["repo", "clone", "acme/demo", cloneTarget],
      cwd: fx.tempDir,
      env: ghEnv,
    });
    expect(cloneRes.code, `gh repo clone 经替身失败：${cloneRes.stderr}`).toBe(0);
    await expect(stat(join(cloneTarget, "README.md"))).resolves.toBeDefined();

    const prRes = await spawnCommand({
      bin: ghShim,
      args: ["pr", "checkout", "1"],
      cwd: cloneTarget,
      env: ghEnv,
    });
    expect(prRes.code, `gh pr checkout 经替身失败：${prRes.stderr}`).toBe(0);
    await expect(stat(join(cloneTarget, "pr1.txt"))).resolves.toBeDefined();
  } finally {
    await mockGh.close();
  }
});

it("(b) 替身放 PATH 首位时，@orca-board/leak-scan 的 extractGitRangeContent 与带 --git-dir 内部只读调用照常工作", async () => {
  const { shimEnv } = await installTestShimsWithFakeHome();
  const baseSha = await fx.readRemoteMain();
  const headSha = await fx.commitLocal("leak-check.txt", "clean change\n", "clean range commit");

  const rangeRes = await extractGitRangeContent({
    gitBin: "git",
    cwd: fx.localRepo,
    env: shimEnv,
    revArgs: [`${baseSha}..${headSha}`],
  });
  expect(rangeRes.ok, rangeRes.ok ? "" : rangeRes.message).toBe(true);

  const gitDirRes = await captureReadOnlyGitText(
    "git",
    ["--git-dir", join(fx.localRepo, ".git"), "rev-parse", "HEAD"],
    fx.tempDir,
    shimEnv,
  );
  expect(gitDirRes.exitCode, gitDirRes.stderr).toBe(0);
  expect(gitDirRes.stdout.trim()).toBe(headSha);
});

it("(c) 替身放 PATH 首位：日常命令全通（含 GIT_EDITOR=: / GIT_SEQUENCE_EDITOR=: / --no-ext-diff / --no-textconv），行为变更环境变量显式拒绝且带 -c credential.helper 的推送仍查密钥", async () => {
  const { gitShim, shimEnv } = await installTestShimsWithFakeHome();
  const fakeEditor = join(fx.tempDir, "fail-if-called.sh");
  await writeFile(fakeEditor, "#!/bin/sh\necho SHOULD_NOT_CALL_EDITOR >&2\nexit 99\n", { mode: 0o755 });

  await fx.commitLocal("a.txt", "line1\n", "first commit");
  await fx.commitLocal("b.txt", "line2\n", "second commit");

  const dailyCases: ReadonlyArray<{ readonly args: readonly string[]; readonly extraEnv?: Record<string, string> }> = [
    { args: ["status", "-sb"] },
    { args: ["diff", "--no-ext-diff"] },
    { args: ["diff", "--staged"] },
    { args: ["log", "--no-textconv", "-3", "--oneline"] },
    { args: ["commit", "--amend", "--allow-empty"], extraEnv: { EDITOR: "vim", GIT_EDITOR: ":" } },
    { args: ["rebase", "-i", "HEAD~2"], extraEnv: { EDITOR: "vim", GIT_SEQUENCE_EDITOR: ":" } },
    { args: ["fetch", "--prune", "origin"], extraEnv: { GIT_TERMINAL_PROMPT: "0" } },
    { args: ["switch", "-c", "feat/daily"] },
    { args: ["push", "-u", "origin", "feat/daily"] },
  ];
  for (const tc of dailyCases) {
    const res = await spawnCommand({
      bin: gitShim,
      args: tc.args,
      cwd: fx.localRepo,
      env: { ...shimEnv, ...tc.extraEnv },
    });
    expect(res.code, `日常命令应成功：git ${tc.args.join(" ")}\n${res.stderr}`).toBe(0);
  }

  for (const badEnv of [
    { GIT_SSH_COMMAND: "/bin/false" },
    { GIT_DIR: join(fx.localRepo, ".git") },
    { GIT_INDEX_FILE: join(fx.tempDir, "alt.idx") },
    { EDITOR: fakeEditor },
  ]) {
    const res = await spawnCommand({
      bin: gitShim,
      args: ["status"],
      cwd: fx.localRepo,
      env: { ...shimEnv, ...badEnv },
    });
    expect(res.code, `危险环境变量必须显式拒绝而非悄悄丢弃：${JSON.stringify(badEnv)}`).not.toBe(0);
    expect(res.stderr).toContain("环境变量");
  }

  // Push with whitelisted -c credential.helper must STILL scan secrets
  const fakeToken = buildFakeGitHubToken();
  await fx.commitLocal("sec.txt", `token=${fakeToken}\n`, "add secret");
  const credPush = await spawnCommand({
    bin: gitShim,
    args: ["-c", "credential.helper=", "-c", 'credential.helper=!"/usr/bin/gh" auth git-credential', "push", "origin", "feat/daily"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(credPush.code, "带白名单 -c credential.helper 的推送仍必须拦下假密钥").not.toBe(0);
  expect(credPush.stderr).toContain("github-pat");
});
