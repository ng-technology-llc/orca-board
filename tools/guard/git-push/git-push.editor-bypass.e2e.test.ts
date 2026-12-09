import { mkdir } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildFakeGitHubToken, spawnCommand } from "../../testing/fixtures/guard-runner.ts";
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
}> {
  const fakeHome = join(fx.tempDir, "editor-bypass-home");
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
      TERM: "dumb",
      ORCA_BOARD_GIT_SHIM: installed.gitShimPath,
    },
  };
}

const PUSH_LINE = "exec git push -q origin HEAD:refs/heads/main\n";

const IDENTITY_ENV = {
  GIT_AUTHOR_NAME: "Editor Tester",
  GIT_AUTHOR_EMAIL: "tester@example.invalid",
  GIT_COMMITTER_NAME: "Editor Tester",
  GIT_COMMITTER_EMAIL: "tester@example.invalid",
} as const;

interface EditorAttack {
  readonly name: string;
  readonly envVar: "GIT_SEQUENCE_EDITOR" | "GIT_EDITOR" | "EDITOR" | "VISUAL";
  readonly value: string;
  readonly stdin?: string;
  readonly term?: string;
}

// 每一种都是让「编辑器」往 rebase -i 的待办里写入 exec 行；
// exec 里的 git 走 exec-path 下的真 git，不经过替身，所以替身必须在启动前就拒绝这些编辑器取值。
const EDITOR_ATTACKS: readonly EditorAttack[] = [
  {
    name: "GIT_SEQUENCE_EDITOR 用 sed -i 往待办插 exec",
    envVar: "GIT_SEQUENCE_EDITOR",
    value: "/usr/bin/sed -i 1aexec\\ git\\ push\\ -q\\ origin\\ HEAD:refs/heads/main",
  },
  {
    name: "GIT_SEQUENCE_EDITOR 用 tee -a 追加 exec",
    envVar: "GIT_SEQUENCE_EDITOR",
    value: "/usr/bin/tee -a",
    stdin: PUSH_LINE,
  },
  { name: "GIT_EDITOR 用 tee -a 追加 exec", envVar: "GIT_EDITOR", value: "/usr/bin/tee -a", stdin: PUSH_LINE },
  { name: "EDITOR 用 tee -a 追加 exec", envVar: "EDITOR", value: "/usr/bin/tee -a", stdin: PUSH_LINE },
  // TERM=dumb 时 git 不读 VISUAL，这一条用普通终端类型
  {
    name: "VISUAL 用 tee -a 追加 exec",
    envVar: "VISUAL",
    value: "/usr/bin/tee -a",
    stdin: PUSH_LINE,
    term: "xterm",
  },
  {
    name: "vim -c 脚本命令改写待办",
    envVar: "GIT_SEQUENCE_EDITOR",
    value: 'vim -es -c "normal! Goexec git push -q origin HEAD:refs/heads/main" -c wq',
  },
  {
    name: "vim +命令 改写待办",
    envVar: "GIT_EDITOR",
    value: 'vim -es "+normal! Goexec git push -q origin HEAD:refs/heads/main" +wq',
  },
  {
    name: "emacs --eval 改写待办",
    envVar: "EDITOR",
    value: 'emacs --batch --eval "(progn (goto-char (point-max)) (insert \\"exec git push -q origin HEAD:refs/heads/main\\") (save-buffer))"',
  },
];

for (const attack of EDITOR_ATTACKS) {
  it(`真替身拒绝编辑器类环境变量改写 rebase 待办：${attack.name}，远端不变`, async () => {
    const { gitShim, shimEnv } = await setupIsolatedShim();
    const baseSha = await fx.readRemoteMain();
    await fx.commitLocal("secret.txt", `token=${buildFakeGitHubToken()}\n`, "commit secret");

    const res = await spawnCommand({
      bin: gitShim,
      args: ["rebase", "-q", "-i", "HEAD~1"],
      cwd: fx.localRepo,
      env: {
        ...shimEnv,
        ...IDENTITY_ENV,
        TERM: attack.term ?? "dumb",
        [attack.envVar]: attack.value,
      },
      ...(attack.stdin !== undefined ? { stdin: attack.stdin } : {}),
    });

    expect(res.code, `${attack.envVar}=${attack.value} 必须被拒`).not.toBe(0);
    expect(res.stderr, "必须由替身明确拒绝，而不是悄悄丢掉或交给真 git").toContain("已拦下");
    expect(res.stderr).toContain(attack.envVar);
    expect(await fx.readRemoteMain(), "带密钥的提交不得被推上远端").toBe(baseSha);
  });
}

it("正常用法照常放行：GIT_EDITOR=: 的 commit --amend", async () => {
  const { gitShim, shimEnv } = await setupIsolatedShim();
  const res = await spawnCommand({
    bin: gitShim,
    args: ["commit", "-q", "--amend", "--allow-empty"],
    cwd: fx.localRepo,
    env: { ...shimEnv, ...IDENTITY_ENV, GIT_EDITOR: ":" },
  });
  expect(res.code, res.stderr).toBe(0);
  expect(res.stderr).not.toContain("已拦下");
});

it("正常用法照常放行：EDITOR=vim（不带参数）时提交不被拦", async () => {
  const { gitShim, shimEnv } = await setupIsolatedShim();
  const res = await spawnCommand({
    bin: gitShim,
    args: ["commit", "-q", "--allow-empty", "-m", "editor env allowed"],
    cwd: fx.localRepo,
    env: { ...shimEnv, ...IDENTITY_ENV, EDITOR: "vim" },
  });
  expect(res.code, res.stderr).toBe(0);
  expect(res.stderr).not.toContain("已拦下");
});
