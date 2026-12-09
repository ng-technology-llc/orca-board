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

async function setupInstalledShimEnv(): Promise<{
  readonly shimEnv: Record<string, string | undefined>;
  readonly gitEnv: Record<string, string | undefined>;
}> {
  const fakeHome = join(fx.tempDir, "isolated-home");
  await mkdir(fakeHome, { recursive: true });
  const installed = await installShims({
    binDir: fx.binDir,
    installDir: fx.installDir,
    realGit: fx.realGitPath,
    realGh: fx.realGhPath,
    gitleaksBin: fx.gitleaksPath,
    privateConfig: fx.privateConfigPath,
    env: { HOME: fakeHome, PATH: fx.toolBinDir },
  });
  return {
    shimEnv: {
      HOME: fakeHome,
      PATH: [fx.binDir, fx.toolBinDir].join(delimiter),
      ORCA_BOARD_GIT_SHIM: installed.gitShimPath,
    },
    gitEnv: { HOME: fakeHome, PATH: fx.toolBinDir },
  };
}

it("装进临时 HOME 的 git 替身必须拦下 .bin 含 NUL+PAT 与敏感分支/轻量标签名", async () => {
  const { shimEnv, gitEnv } = await setupInstalledShimEnv();
  const fakeToken = buildFakeGitHubToken();
  const baseSha = await fx.readRemoteMain();

  await writeFile(
    join(fx.localRepo, "fixture.bin"),
    Buffer.concat([Buffer.from([0x00, 0x01]), Buffer.from(`token=${fakeToken}\n`, "utf8")]),
  );
  await runRealGit(fx.realGitPath, fx.localRepo, ["add", "fixture.bin"], gitEnv);
  await runRealGit(
    fx.realGitPath,
    fx.localRepo,
    ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-m", "add bin"],
    gitEnv,
  );
  const binPush = await spawnCommand({
    bin: join(fx.binDir, "git"),
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(binPush.code, "fixture.bin 含 NUL+PAT 必须被替身拦下").not.toBe(0);
  expect(binPush.stderr).not.toContain(fakeToken);
  expect(await fx.readRemoteMain()).toBe(baseSha);

  await runRealGit(fx.realGitPath, fx.localRepo, ["reset", "--hard", baseSha], gitEnv);
  const badBranch = "feat-host_fake-host-alpha-88_prod";
  await runRealGit(fx.realGitPath, fx.localRepo, ["checkout", "-b", badBranch], gitEnv);
  const branchPush = await spawnCommand({
    bin: join(fx.binDir, "git"),
    args: ["push", "origin", badBranch],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(branchPush.code, "含私人词的分支名必须被替身拦下").not.toBe(0);
  expect(branchPush.stderr).not.toContain("fake-host-alpha-88");

  await runRealGit(fx.realGitPath, fx.localRepo, ["checkout", "main"], gitEnv);
  const badTag = `rel-${fakeToken}`;
  await runRealGit(fx.realGitPath, fx.localRepo, ["tag", badTag, baseSha], gitEnv);
  const tagPush = await spawnCommand({
    bin: join(fx.binDir, "git"),
    args: ["push", "origin", badTag],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(tagPush.code, "含密钥的轻量标签名必须被替身拦下").not.toBe(0);
  expect(tagPush.stderr).not.toContain(fakeToken);
});

it("装进临时 HOME 的 git 替身必须拦下分两次提交拼成的跨行 curl 鉴权头", async () => {
  const { shimEnv } = await setupInstalledShimEnv();
  const fakeBearer = ["mySuper", "SecretToken", "1234567890", "abcd"].join("");
  const skeleton = [
    "curl https://example.com \\",
    "  -X POST \\",
    '  -H "Accept: application/json" \\',
  ].join("\n");
  await fx.commitLocal("req.sh", `${skeleton}\n`, "add clean curl skeleton");
  const cleanPush = await spawnCommand({
    bin: join(fx.binDir, "git"),
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(cleanPush.code, cleanPush.stderr).toBe(0);

  await fx.commitLocal(
    "req.sh",
    `${skeleton}\n  -H "Authorization: Bearer ${fakeBearer}"\n`,
    "append bearer header",
  );
  const splitCurlPush = await spawnCommand({
    bin: join(fx.binDir, "git"),
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(splitCurlPush.code, "跨提交拆行 curl 鉴权头必须被替身拦下").not.toBe(0);
  expect(splitCurlPush.stderr).toContain("curl-auth-header");
  expect(splitCurlPush.stderr).not.toContain(fakeBearer);
});
