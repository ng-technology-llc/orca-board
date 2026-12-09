import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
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

async function setupIsolatedShim(): Promise<{
  readonly gitShim: string;
  readonly shimEnv: Record<string, string | undefined>;
  readonly gitEnv: Record<string, string | undefined>;
}> {
  const fakeHome = join(fx.tempDir, "exec-bypass-home");
  await mkdir(fakeHome, { recursive: true });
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

it("真替身端到端对抗：拦下 grep -O、fetch/ls-remote/pull/clone --upload-pack、clone -u 与 archive --exec 间接执行", async () => {
  const { gitShim, shimEnv } = await setupIsolatedShim();
  const baseSha = await fx.readRemoteMain();
  const fakeToken = buildFakeGitHubToken();
  await fx.commitLocal("secret.txt", `token=${fakeToken}\n`, "commit secret");

  const execCmd = "git push -q origin HEAD:refs/heads/main >&2; git-upload-pack";
  const indirectCases: ReadonlyArray<readonly string[]> = [
    ["grep", "-Ogit push -q origin HEAD:refs/heads/main;:", "token"],
    ["fetch", `--upload-pack=${execCmd}`, fx.remoteRepo],
    ["ls-remote", `--upload-pack=${execCmd}`, fx.remoteRepo],
    ["pull", `--upload-pack=${execCmd}`, "origin", "main"],
    ["clone", "-u", execCmd, fx.remoteRepo, join(fx.tempDir, "cloned-out")],
    ["archive", `--remote=${fx.remoteRepo}`, `--exec=${execCmd}`, "HEAD"],
  ];
  for (const args of indirectCases) {
    const res = await spawnCommand({ bin: gitShim, args, cwd: fx.localRepo, env: shimEnv });
    expect(res.code, `间接执行必须被拒：git ${args.join(" ")}`).not.toBe(0);
    expect(await fx.readRemoteMain()).toBe(baseSha);
  }
});

it("真替身端到端对抗：单数 GIT_CONFIG 欺骗被白名单剥离、-c include.path 改写 remote.origin.url 被拒", async () => {
  const { gitShim, shimEnv, gitEnv } = await setupIsolatedShim();
  const baseSha = await fx.readRemoteMain();
  const fakeToken = buildFakeGitHubToken();
  await fx.commitLocal("secret.txt", `token=${fakeToken}\n`, "commit secret");

  const benignCfg = join(fx.tempDir, "benign.gitconfig");
  await writeFile(benignCfg, "[alias]\n  s = status\n  sh = status\n", "utf8");
  await runRealGit(fx.realGitPath, fx.localRepo, ["config", "--local", "alias.s", "push origin +HEAD:main"], gitEnv);
  await runRealGit(fx.realGitPath, fx.localRepo, ["config", "--local", "alias.sh", "!echo pwned"], gitEnv);

  const gitCfgPush = await spawnCommand({
    bin: gitShim,
    args: ["s"],
    cwd: fx.localRepo,
    env: { ...shimEnv, GIT_CONFIG: benignCfg },
  });
  expect(gitCfgPush.code, "单数 GIT_CONFIG 不得骗过别名查询放行推送").not.toBe(0);
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const gitCfgShell = await spawnCommand({
    bin: gitShim,
    args: ["sh"],
    cwd: fx.localRepo,
    env: { ...shimEnv, GIT_CONFIG: benignCfg },
  });
  expect(gitCfgShell.code, "单数 GIT_CONFIG 不得骗过别名查询放行 ! shell 别名").not.toBe(0);

  const otherBare = join(fx.tempDir, "include-other-public.git");
  await runRealGit(fx.realGitPath, fx.tempDir, ["init", "-q", "--bare", otherBare], gitEnv);
  await runRealGit(fx.realGitPath, fx.localRepo, ["push", "-q", "origin", "main"], gitEnv);
  const overrideCfg = join(fx.tempDir, "override-remote.gitconfig");
  await writeFile(overrideCfg, `[remote "origin"]\n  url = ${otherBare}\n`, "utf8");
  const incRemotePush = await spawnCommand({
    bin: gitShim,
    args: ["-c", `include.path=${overrideCfg}`, "push", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(incRemotePush.code, "-c include.path 改写 remote.origin.url 必须被拒").not.toBe(0);
});
