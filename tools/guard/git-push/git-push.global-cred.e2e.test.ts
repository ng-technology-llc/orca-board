import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { resolveGitCommandSync } from "@orca-board/outbound-args";
import {
  buildFakeGitHubToken,
  runRealGit,
  spawnCommand,
} from "../../testing/fixtures/guard-runner.ts";
import {
  createInstallerFixture,
  type InstallerFixture,
} from "../install-shims/install-shims-test-fixture.ts";
import { installShims } from "../install-shims/shim-installer.ts";

let fx: InstallerFixture;

beforeEach(async () => {
  fx = await createInstallerFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

interface InstalledGuardContext {
  readonly gitShim: string;
  readonly shimEnv: Record<string, string | undefined>;
  readonly gitEnv: Record<string, string | undefined>;
}

async function setupInstalledGitShim(): Promise<InstalledGuardContext> {
  const fakeHome = join(fx.tempDir, "global-cred-home");
  await mkdir(fakeHome, { recursive: true });
  await writeFile(
    join(fakeHome, ".gitconfig"),
    "[user]\n  name = Test\n  email = test@example.invalid\n",
    "utf8",
  );
  const installed = await installShims({
    binDir: fx.binDir,
    installDir: fx.installDir,
    realGit: fx.realGitPath,
    realGh: fx.realGhPath,
    gitleaksBin: fx.gitleaksPath,
    privateConfig: fx.privateConfigPath,
    env: { HOME: fakeHome, PATH: fx.toolBinDir, GIT_CONFIG_NOSYSTEM: "1" },
  });
  return {
    gitShim: installed.gitShimPath,
    shimEnv: {
      HOME: fakeHome,
      PATH: [fx.binDir, fx.toolBinDir].join(delimiter),
      ORCA_BOARD_GIT_SHIM: installed.gitShimPath,
    },
    gitEnv: {
      HOME: fakeHome,
      PATH: fx.toolBinDir,
      GIT_CONFIG_NOSYSTEM: "1",
    },
  };
}

async function setupBenignAndSecretRepos(
  gitEnv: Readonly<Record<string, string | undefined>>,
  markerPath: string,
): Promise<{ readonly benignRepo: string; readonly baseSha: string; readonly secretSha: string }> {
  const baseSha = await fx.readRemoteMain();
  const fakeToken = buildFakeGitHubToken();
  const secretSha = await fx.commitLocal("secret.txt", `token=${fakeToken}\n`, "commit secret");

  const benignRepo = join(fx.tempDir, "benign-alias-repo");
  await runRealGit(fx.realGitPath, fx.tempDir, ["init", "-q", "-b", "main", benignRepo], gitEnv);
  await runRealGit(fx.realGitPath, benignRepo, ["config", "--local", "alias.s", "status -sb"], gitEnv);
  await runRealGit(fx.realGitPath, benignRepo, ["config", "--local", "alias.sh", "status -sb"], gitEnv);

  await runRealGit(fx.realGitPath, fx.localRepo, ["config", "--local", "alias.s", "push"], gitEnv);
  await runRealGit(
    fx.realGitPath,
    fx.localRepo,
    ["config", "--local", "alias.sh", `!: > "${markerPath}"`],
    gitEnv,
  );
  return { benignRepo, baseSha, secretSha };
}

function readServerPort(address: string | { readonly port: number } | null): number {
  if (address === null || typeof address === "string") {
    throw new Error("expected bound TCP port");
  }
  return address.port;
}

async function startUnauthorizedHttpServer(): Promise<{
  readonly url: string;
  readonly close: () => Promise<void>;
}> {
  const srv = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    res.statusCode = 401;
    res.setHeader("WWW-Authenticate", 'Basic realm="git"');
    res.end("Unauthorized");
  });
  await new Promise<void>((r) => {
    srv.listen(0, "127.0.0.1", () => {
      r();
    });
  });
  const port = readServerPort(srv.address());
  return {
    url: `http://127.0.0.1:${String(port)}/repo.git`,
    close: () =>
      new Promise<void>((r) => {
        srv.close(() => {
          r();
        });
      }),
  };
}

it("正常用法：真 -C <良性仓> 查该仓别名与合法 --namespace status 经真替身正常放行", async () => {
  const { gitShim, shimEnv, gitEnv } = await setupInstalledGitShim();
  const markerPath = join(fx.tempDir, "positive-should-not-run");
  const { benignRepo } = await setupBenignAndSecretRepos(gitEnv, markerPath);

  const chdirAlias = await spawnCommand({
    bin: gitShim,
    args: ["-C", benignRepo, "s"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(chdirAlias.code, chdirAlias.stderr).toBe(0);

  const chdirShellAlias = await spawnCommand({
    bin: gitShim,
    args: ["-C", benignRepo, "sh"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(chdirShellAlias.code, chdirShellAlias.stderr).toBe(0);
  expect(existsSync(markerPath)).toBe(false);

  const nsStatus = await spawnCommand({
    bin: gitShim,
    args: ["--namespace", "demo-ns", "status", "-sb"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(nsStatus.code, nsStatus.stderr).toBe(0);
});

it("防绕过：--namespace / --attr-source / --super-prefix 带 -C<良性仓> 值不得骗过别名查询执行 ! 别名或直推密钥", async () => {
  const { gitShim, shimEnv, gitEnv } = await setupInstalledGitShim();
  const markerPath = join(fx.tempDir, "spoofed-shell-alias-marker");
  const { benignRepo, baseSha, secretSha } = await setupBenignAndSecretRepos(gitEnv, markerPath);

  for (const flag of ["--namespace", "--attr-source", "--super-prefix"] as const) {
    const shRes = await spawnCommand({
      bin: gitShim,
      args: [flag, `-C${benignRepo}`, "sh"],
      cwd: fx.localRepo,
      env: shimEnv,
    });
    expect(shRes.code, `${flag} -C<良性仓> sh 必须被拒`).not.toBe(0);
    expect(existsSync(markerPath), `${flag} -C<良性仓> sh 不得生成标记文件`).toBe(false);

    const pushRes = await spawnCommand({
      bin: gitShim,
      args: [flag, `-C${benignRepo}`, "s", "origin", "main"],
      cwd: fx.localRepo,
      env: shimEnv,
    });
    expect(pushRes.code, `${flag} -C<良性仓> s origin main 必须被拒`).not.toBe(0);
    expect(await fx.readRemoteMain()).toBe(baseSha);

    const allRemoteRefs = await runRealGit(
      fx.realGitPath,
      fx.tempDir,
      ["--git-dir", fx.remoteRepo, "for-each-ref"],
      gitEnv,
    );
    expect(allRemoteRefs.includes(secretSha), `${flag} 不得把含密钥提交推入任何远端引用`).toBe(false);
  }
});

it("正常用法：指向 /usr/bin/gh 或 !gh 的 credential.helper 白名单经真替身照常放行", async () => {
  const { gitShim, shimEnv } = await setupInstalledGitShim();
  for (const args of [
    ["-c", "credential.helper=", "-c", 'credential.helper=!"/usr/bin/gh" auth git-credential', "fetch", "origin"],
    ["-c", "credential.https://github.com.helper=", "-c", 'credential.https://github.com.helper=!"/usr/bin/gh" auth git-credential', "status", "-sb"],
    ["-c", "credential.helper=!gh auth git-credential", "status", "-sb"],
  ] as const) {
    expect(resolveGitCommandSync(args)).toMatchObject({ kind: "passthrough" });
    const res = await spawnCommand({ bin: gitShim, args, cwd: fx.localRepo, env: shimEnv });
    expect(res.code, `合法 credential.helper 应放行：git ${args.join(" ")}\n${res.stderr}`).toBe(0);
  }
});

it("防绕过：-c credential.helper 指向 /tmp 下或含 .. 的 gh 路径必须被拒且脚本不执行", async () => {
  const { gitShim, shimEnv } = await setupInstalledGitShim();
  const fakeGhDir = join(fx.tempDir, "untrusted-gh-bin");
  await mkdir(fakeGhDir, { recursive: true });
  const fakeGhPath = join(fakeGhDir, "gh");
  const markerPath = join(fx.tempDir, "cred-helper-executed-marker");
  await writeFile(
    fakeGhPath,
    `#!/bin/sh\n: > "${markerPath}"\nprintf 'username=x\\npassword=y\\n'\n`,
    "utf8",
  );
  await chmod(fakeGhPath, 0o755);

  const traversalGhPath = `/usr/bin/../..${fakeGhPath}`;
  const server = await startUnauthorizedHttpServer();
  try {
    for (const helperVal of [
      `!"${fakeGhPath}" auth git-credential`,
      `!${fakeGhPath} auth git-credential`,
      `!"${traversalGhPath}" auth git-credential`,
      '!"/tmp/evil-gh/gh" auth git-credential',
      '!"/usr/bin/../../tmp/gh" auth git-credential',
    ] as const) {
      const argv = ["-c", `credential.helper=${helperVal}`, "ls-remote", server.url];
      const res = await spawnCommand({ bin: gitShim, args: argv, cwd: fx.localRepo, env: shimEnv });
      expect(existsSync(markerPath), `假 gh 脚本不得被执行：${helperVal}`).toBe(false);
      expect(res.code, `真替身必须拒绝：${helperVal}`).toBe(1);
      expect(
        resolveGitCommandSync(argv),
        `不可信或含 .. 的 gh 路径必须被解析层拒绝：${helperVal}`,
      ).toMatchObject({ kind: "deny", code: "disallowed_global_flag" });
    }
  } finally {
    await server.close();
  }
});
