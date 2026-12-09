import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  analyzeGitArgs,
  findRealGitBinary,
  parsePrePushUpdates,
  runGitWrapper,
  stripInjectedHooksPathParam,
} from "../../check-git-push.ts";
import { writeExecutableScript } from "../../testing/fixtures/executable-script.ts";
import {
  GIT_AI_ENV_WHITELIST,
  GIT_FAST_PATH_REV_PARSE_FLAGS,
  GIT_GLOBAL_VALUE_FLAGS,
} from "./git-push-args.ts";
import { parseWrapperDepth } from "./shim-config.ts";
import { renderGitLauncherScript } from "../install-shims/shim-installer-render.ts";

const SHIM_SCRIPT_PATH = resolve(import.meta.dirname, "..", "..", "git-push-shim.sh");

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "orca-git-find-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

it("非 push、帮助与版本命令一律放行，push 正确拆分全局参数并处理 --no-verify", () => {
  const passthroughCases: ReadonlyArray<readonly string[]> = [
    [],
    ["status"],
    ["diff", "--stat"],
    ["log", "-n", "5"],
    ["commit", "-m", "fix push handling"],
    ["-C", "/tmp/repo", "rev-parse", "HEAD"],
    ["--version"],
    ["--version", "push"],
    ["--help", "push"],
    ["push", "--help"],
    ["push", "-h"],
  ];

  for (const args of passthroughCases) {
    expect(analyzeGitArgs(args), `应放行：git ${args.join(" ")}`).toEqual({
      kind: "passthrough",
    });
  }

  expect(
    analyzeGitArgs(["-C", "/tmp/repo", "push", "origin", "main"]),
  ).toEqual({
    kind: "push",
    globalArgs: ["-C", "/tmp/repo"],
    sanitizedPushArgs: ["origin", "main"],
    skipRepoHook: false,
  });

  expect(
    analyzeGitArgs(["-C", "/tmp/repo", "-c", "user.name=t", "push", "origin", "main"]),
  ).toMatchObject({
    kind: "deny",
    code: "disallowed_global_flag",
  });

  expect(analyzeGitArgs(["push", "--no-verify", "origin", "main"])).toEqual({
    kind: "push",
    globalArgs: [],
    sanitizedPushArgs: ["origin", "main"],
    skipRepoHook: true,
  });

  expect(analyzeGitArgs(["push", "--no-verify", "--verify", "origin", "main"])).toEqual({
    kind: "push",
    globalArgs: [],
    sanitizedPushArgs: ["--verify", "origin", "main"],
    skipRepoHook: false,
  });

  expect(analyzeGitArgs(["push", "origin", "--", "--no-verify"])).toEqual({
    kind: "push",
    globalArgs: [],
    sanitizedPushArgs: ["origin", "--", "--no-verify"],
    skipRepoHook: false,
  });
});

it("-o / --push-option / --repo 等参数值为 -h 或 --help 时不误判为帮助（#51 第 8 条）", () => {
  expect(
    analyzeGitArgs(["push", "-o", "-h", "--no-verify", "origin", "main"]),
  ).toEqual({
    kind: "push",
    globalArgs: [],
    sanitizedPushArgs: ["-o", "-h", "origin", "main"],
    skipRepoHook: true,
  });
  expect(
    analyzeGitArgs(["push", "--push-option", "--help", "--no-verify", "origin", "main"]),
  ).toEqual({
    kind: "push",
    globalArgs: [],
    sanitizedPushArgs: ["--push-option", "--help", "origin", "main"],
    skipRepoHook: true,
  });
  expect(
    analyzeGitArgs(["push", "-fo", "-h", "--no-verify", "origin", "main"]),
  ).toEqual({
    kind: "push",
    globalArgs: [],
    sanitizedPushArgs: ["-fo", "-h", "origin", "main"],
    skipRepoHook: true,
  });
  expect(analyzeGitArgs(["push", "--repo", "-h", "origin", "main"])).toEqual({
    kind: "push",
    globalArgs: [],
    sanitizedPushArgs: ["--repo", "-h", "origin", "main"],
    skipRepoHook: false,
  });
});

it("parsePrePushUpdates 用 Zod 校验 4 列格式与合法 SHA", () => {
  const shaA = "a".repeat(40);
  const shaB = "0".repeat(40);
  expect(
    parsePrePushUpdates(`refs/heads/main ${shaA} refs/heads/main ${shaB}\n\n`),
  ).toEqual([
    {
      localRef: "refs/heads/main",
      localSha: shaA,
      remoteRef: "refs/heads/main",
      remoteSha: shaB,
    },
  ]);

  expect(() => parsePrePushUpdates("bad-line-only-two-cols abc")).toThrow();
  expect(() =>
    parsePrePushUpdates(`refs/heads/main not-a-sha refs/heads/main ${shaB}`),
  ).toThrow();
});

it("stripInjectedHooksPathParam 只移除注入的 core.hooksPath，保留原有 -c 参数", () => {
  expect(
    stripInjectedHooksPathParam(
      "'core.hooksPath'='/tmp/injected-hooks'",
      "/tmp/injected-hooks",
    ),
  ).toBeUndefined();

  expect(
    stripInjectedHooksPathParam(
      "'user.name'='tester' 'core.hooksPath'='/tmp/injected-hooks'",
      "/tmp/injected-hooks",
    ),
  ).toBe("'user.name'='tester'");
});

it("跳过替身启动脚本和符号链接找到真 git，并支持 ORCA_BOARD_REAL_GIT 与递归保护", async () => {
  const shimDir = join(tempDir, "shim-bin");
  const linkDir = join(tempDir, "link-bin");
  const realDir = join(tempDir, "real-bin");
  await mkdir(shimDir);
  await mkdir(linkDir);
  await mkdir(realDir);

  const shimBin = join(shimDir, "git");
  await writeExecutableScript(
    shimBin,
    `#!/usr/bin/env bash\nexec "${SHIM_SCRIPT_PATH}" "$@"\n`,
  );
  await symlink(SHIM_SCRIPT_PATH, join(linkDir, "git"));
  const realBin = join(realDir, "git");
  await writeExecutableScript(realBin, "#!/usr/bin/env bash\necho real-git\n");

  const pathEnv = [shimDir, linkDir, realDir].join(delimiter);
  expect(await findRealGitBinary({ env: { PATH: pathEnv } })).toBe(realBin);
  expect(
    await findRealGitBinary({ env: { PATH: pathEnv, ORCA_BOARD_GIT_SHIM: shimBin } }),
  ).toBe(realBin);
  expect(
    await findRealGitBinary({ env: { PATH: "", ORCA_BOARD_REAL_GIT: realBin } }),
  ).toBe(realBin);
  expect(
    await findRealGitBinary({ env: { PATH: "", ORCA_BOARD_REAL_GIT: shimBin } }),
  ).toBeNull();

  let stderrOut = "";
  const code = await runGitWrapper(["status"], {
    env: { ORCA_BOARD_GIT_DEPTH: "4", ORCA_BOARD_REAL_GIT: realBin },
    homeDir: tempDir,
    cwd: tempDir,
    writeStderr: (t) => {
      stderrOut += t;
    },
  });
  expect(code).toBe(1);
  expect(stderrOut).toContain("递归");
});

it("带值全局参数表在 analyzeGitArgs、git-push-shim.sh 与内联启动脚本三处完全一致（含 --attr-source）", async () => {
  expect(
    analyzeGitArgs(["--attr-source", "HEAD", "push", "origin", "main"]),
  ).toEqual({
    kind: "push",
    globalArgs: ["--attr-source", "HEAD"],
    sanitizedPushArgs: ["origin", "main"],
    skipRepoHook: false,
  });

  const expectedSorted = [...GIT_GLOBAL_VALUE_FLAGS].sort();
  const shimSource = await readFile(SHIM_SCRIPT_PATH, "utf8");
  const shimMatch = /^\s+([^\n)]+)\)\n\s+skip_next=1/mu.exec(shimSource);
  expect(shimMatch).not.toBeNull();
  const shimFlags = (shimMatch?.[1] ?? "").split("|").sort();
  expect(shimFlags).toEqual(expectedSorted);

  const launcher = renderGitLauncherScript({
    version: "v1-deadbeef",
    digest: "a".repeat(64),
    bashBin: "/usr/bin/bash",
    nodeBin: "/usr/bin/node",
    realGit: "/usr/bin/git",
    realGh: "/usr/bin/gh",
    gitleaksBin: "/usr/bin/gitleaks",
    privateConfig: "/opt/private.toml",
    gitShimPath: "/opt/bin/git",
    ghShimPath: "/opt/bin/gh",
    releaseDir: "/opt/releases/v1-deadbeef",
  });
  const launcherMatch = /^\s+([^\n)]+)\)\s*skip_next=1\s*;;/mu.exec(launcher);
  expect(launcherMatch).not.toBeNull();
  const launcherFlags = (launcherMatch?.[1] ?? "").split("|").sort();
  expect(launcherFlags).toEqual(expectedSorted);
});

it("parseWrapperDepth 与 runGitWrapper 拒绝负数、小数与算术注入字符串", async () => {
  expect(parseWrapperDepth(undefined)).toEqual({ ok: true, depth: 0 });
  expect(parseWrapperDepth("2")).toEqual({ ok: true, depth: 2 });
  expect(parseWrapperDepth("-999999")).toEqual({ ok: false });
  expect(parseWrapperDepth("1.5")).toEqual({ ok: false });
  expect(parseWrapperDepth("skip_next[$(id)0]")).toEqual({ ok: false });

  let stderrOut = "";
  const code = await runGitWrapper(["--version"], {
    env: { ORCA_BOARD_GIT_DEPTH: "-999999", ORCA_BOARD_REAL_GIT: "/usr/bin/git" },
    cwd: tempDir,
    writeStderr: (t) => {
      stderrOut += t;
    },
  });
  expect(code).toBe(1);
  expect(stderrOut).toContain("非法");
});

it("rev-parse 快速通道安全参数表与环境变量白名单在 outbound-args、git-push-shim.sh 与内联启动脚本三处完全一致", async () => {
  const expectedRevFlags = [...GIT_FAST_PATH_REV_PARSE_FLAGS].sort();
  const expectedEnvWl = [...GIT_AI_ENV_WHITELIST].sort();
  const shimSource = await readFile(SHIM_SCRIPT_PATH, "utf8");
  const shimRevMatch = /if \[ "\$in_rev_parse" -eq 1 \]; then\n\s+case "\$arg" in\n\s+([^\n)]+)\)/mu.exec(shimSource);
  expect(shimRevMatch).not.toBeNull();
  expect((shimRevMatch?.[1] ?? "").split("|").sort()).toEqual(expectedRevFlags);

  const shimEnvMatches = [...shimSource.matchAll(/case "\$_orca_v" in\n\s+([^\n)]+)\)/gmu)];
  expect(shimEnvMatches.length).toBe(2);
  expect((shimEnvMatches[1]?.[1] ?? "").split("|").sort()).toEqual(expectedEnvWl);

  const launcher = renderGitLauncherScript({
    version: "v1-deadbeef",
    digest: "a".repeat(64),
    bashBin: "/usr/bin/bash",
    nodeBin: "/usr/bin/node",
    realGit: "/usr/bin/git",
    realGh: "/usr/bin/gh",
    gitleaksBin: "/usr/bin/gitleaks",
    privateConfig: "/opt/private.toml",
    gitShimPath: "/opt/bin/git",
    ghShimPath: "/opt/bin/gh",
    releaseDir: "/opt/releases/v1-deadbeef",
  });
  const launcherRevMatch = /if \[ "\$in_rev_parse" -eq 1 \]; then\n\s+case "\$arg" in\n\s+([^\n)]+)\)/mu.exec(launcher);
  expect(launcherRevMatch).not.toBeNull();
  expect((launcherRevMatch?.[1] ?? "").split("|").sort()).toEqual(expectedRevFlags);

  const launcherEnvMatches = [...launcher.matchAll(/case "\$_orca_v" in\n\s+([^\n)]+)\)/gmu)];
  expect(launcherEnvMatches.length).toBe(2);
  expect((launcherEnvMatches[1]?.[1] ?? "").split("|").sort()).toEqual(expectedEnvWl);
});
