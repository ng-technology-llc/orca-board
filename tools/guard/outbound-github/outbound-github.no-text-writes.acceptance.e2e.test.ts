/**
 * 验收预写测试：小单 #319（307-2）gh 替身认出「往外写但不带文字」的命令（端到端）。
 *
 * 做法：起替身启动脚本（tools/check-outbound-github.ts），真 gh 换成一个假脚本，
 * 假脚本把收到的参数逐个记进文件，并按环境变量 FAKE_REAL_GH_EXIT 的值退出。
 * 绑定仓库用 ORCA_BOARD_BOUND_REPO 设成假的 fake-owner/fake-repo。
 * 私人词与密钥都是测试里自己造的假值（见 tools/testing/fixtures/guard-runner.ts）。
 *
 * 判定用的纯函数测试在 packages/outbound-args/src/gh/command.no-text-writes.acceptance.test.ts。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  buildFakeGitHubToken,
  spawnCommand,
  writeExecutableScript,
} from "../../testing/fixtures/guard-runner.ts";
import {
  OUTBOUND_GH_SCRIPT,
  createOutboundGhFixture,
  type OutboundGhFixture,
} from "./outbound-gh-test-fixture.ts";

const BOUND_REPO = "fake-owner/fake-repo";
const ARG_SEP = "\u001f";

let fx: OutboundGhFixture;
let shimBin: string;
let recordFile: string;
let realGhPath: string;

beforeEach(async () => {
  fx = await createOutboundGhFixture();
  const shimDir = join(fx.tempDir, "shim-bin");
  const realDir = join(fx.tempDir, "real-bin");
  recordFile = join(fx.tempDir, "real-gh-calls.log");
  await mkdir(shimDir);
  await mkdir(realDir);
  await writeFile(recordFile, "", "utf8");

  shimBin = join(shimDir, "gh");
  await writeExecutableScript(
    shimBin,
    `#!/usr/bin/env bash\nexec env ORCA_BOARD_GH_SHIM="$0" "${process.execPath}" "${OUTBOUND_GH_SCRIPT}" "$@"\n`,
  );
  realGhPath = join(realDir, "gh");
  await writeExecutableScript(
    realGhPath,
    [
      "#!/usr/bin/env bash",
      `{ first=1; for a in "$@"; do if [ "$first" = 1 ]; then first=0; else printf '\\037'; fi; printf '%s' "$a"; done; printf '\\n'; } >> "${recordFile}"`,
      'exit "${FAKE_REAL_GH_EXIT:-0}"',
      "",
    ].join("\n"),
  );
});

afterEach(async () => {
  await fx.cleanup();
});

function shimEnv(realGhExit: number): Record<string, string | undefined> {
  return {
    PATH: [join(fx.tempDir, "shim-bin"), join(fx.tempDir, "real-bin"), fx.toolBinDir].join(delimiter),
    HOME: fx.fakeHomeDir,
    ORCA_BOARD_REAL_GH: realGhPath,
    ORCA_BOARD_GITLEAKS_BIN: fx.gitleaksPath,
    ORCA_BOARD_PRIVATE_GITLEAKS: fx.fakePrivateConfigPath,
    ORCA_BOARD_BOUND_REPO: BOUND_REPO,
    FAKE_REAL_GH_EXIT: String(realGhExit),
  };
}

async function readRealGhCalls(): Promise<readonly (readonly string[])[]> {
  const text = await readFile(recordFile, "utf8");
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.split(ARG_SEP));
}

function runShim(args: readonly string[], realGhExit = 0): ReturnType<typeof spawnCommand> {
  return spawnCommand({ bin: shimBin, args, cwd: fx.tempDir, env: shimEnv(realGhExit) });
}

const PASS_THROUGH_CASES: ReadonlyArray<readonly string[]> = [
  ["run", "rerun", "123"],
  ["run", "rerun", "123", "--failed"],
  ["run", "rerun", "123", "--job", "456"],
  ["run", "cancel", "123"],
  ["api", "-X", "POST", `repos/${BOUND_REPO}/actions/runs/123/rerun-failed-jobs`],
];

for (const args of PASS_THROUGH_CASES) {
  for (const realGhExit of [0, 37]) {
    it(`标准1：经替身跑 gh ${args.join(" ")}，不拦、参数原样交给真 gh、退出码跟真 gh 一样（真 gh 退 ${String(realGhExit)}）`, async () => {
      const res = await runShim(args, realGhExit);
      expect(res.stderr, "替身不应拦下").not.toContain("已拦下");
      expect(res.code, `退出码应跟真 gh 一样；stderr：${res.stderr}`).toBe(realGhExit);
      expect(await readRealGhCalls(), "真 gh 应只被调一次，参数原样").toEqual([[...args]]);
    });
  }
}

async function expectBlocked(
  args: readonly string[],
  check?: (stderr: string) => void,
): Promise<void> {
  const res = await runShim(args, 0);
  expect(res.code, `应拦下：gh ${args.join(" ")}；stderr：${res.stderr}`).toBe(1);
  expect(res.stderr).toContain("已拦下");
  expect(await readRealGhCalls(), "拦下时不应调真 gh").toEqual([]);
  check?.(res.stderr);
}

it("标准2：带外发文字的照查——gh pr comment 1 --body 含假密钥，照样拦且不回显原值", async () => {
  const fakeToken = buildFakeGitHubToken();
  await expectBlocked(["pr", "comment", "1", "--body", `token=${fakeToken}`], (stderr) => {
    expect(stderr).not.toContain(fakeToken);
  });
});

it("标准2：带外发文字的照查——gh issue create --title t --body 含私人词，照样拦且不回显原值", async () => {
  await expectBlocked(
    ["issue", "create", "--title", "t", "--body", "部署在 fake-host-alpha-88 上测试通过"],
    (stderr) => {
      expect(stderr).not.toContain("fake-host-alpha-88");
    },
  );
});

it("标准2：不认识的子命令照样拦（gh foo bar），拦的理由点出 foo", async () => {
  await expectBlocked(["foo", "bar"], (stderr) => {
    expect(stderr).toContain("foo");
  });
});

it("标准2：gh run rerun 123 --bogus 照样拦，拦的理由点出 --bogus", async () => {
  await expectBlocked(["run", "rerun", "123", "--bogus"], (stderr) => {
    expect(stderr).toContain("--bogus");
  });
});

it("标准2：gh run rerun 123 -R other/repo（绑定仓库以外）照样拦，拦的理由点出 other/repo", async () => {
  await expectBlocked(["run", "rerun", "123", "-R", "other/repo"], (stderr) => {
    expect(stderr).toContain("other/repo");
  });
});
