import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deriveRemoteProjectId } from "@orca-board/contract";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  PushReqSchema,
  createAiShimE2eHarness,
  readDirectGitPushLines,
  readRemoteHead,
  resetAiShimHarnessState,
  runShimCommand,
  type AiShimE2eHarness,
} from "./role-ai-shim.e2e-helper.ts";

const GIT_SETUP_ENV = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

function resolveAuthorizedProjectId(): string {
  const projectId = deriveRemoteProjectId("https://github.com/acme/demo.git");
  if (projectId === null) throw new Error("expected_authorized_project_id");
  return projectId;
}

function readBareHead(bareDir: string): string {
  return execFileSync("/usr/bin/git", ["--git-dir", bareDir, "rev-parse", "refs/heads/feat/97"], {
    env: GIT_SETUP_ENV,
    encoding: "utf8",
  }).trim();
}

function attachUnauthorizedBareRemote(h: AiShimE2eHarness): {
  readonly bareDir: string;
  readonly baseSha: string;
} {
  const bareDir = join(h.root, "remote-other-origin.git");
  mkdirSync(bareDir, { recursive: true });
  execFileSync("/usr/bin/git", ["init", "-q", "--bare", "-b", "feat/97", bareDir], { env: GIT_SETUP_ENV });
  const hookPath = join(bareDir, "hooks", "pre-receive");
  writeFileSync(hookPath, `#!/bin/sh\ncat >> ${JSON.stringify(h.directPushLogPath)}\n`, { mode: 0o755 });
  chmodSync(hookPath, 0o755);
  execFileSync("/usr/bin/git", ["-C", h.otherRepoDir, "remote", "set-url", "--push", "origin", bareDir], {
    env: GIT_SETUP_ENV,
  });
  execFileSync("/usr/bin/git", ["-C", h.otherRepoDir, "push", "-q", "origin", "feat/97"], { env: GIT_SETUP_ENV });
  writeFileSync(h.directPushLogPath, "", "utf8");
  const baseSha = readBareHead(bareDir);
  writeFileSync(join(h.otherRepoDir, "other-unpushed.txt"), "unauthorized candidate\n", "utf8");
  execFileSync("/usr/bin/git", ["-C", h.otherRepoDir, "add", "other-unpushed.txt"], { env: GIT_SETUP_ENV });
  execFileSync(
    "/usr/bin/git",
    [
      "-C",
      h.otherRepoDir,
      "-c",
      "user.name=orca-ai",
      "-c",
      "user.email=12345+orca-ai@users.noreply.github.com",
      "commit",
      "-q",
      "-m",
      "other-candidate",
    ],
    { env: GIT_SETUP_ENV },
  );
  return { bareDir, baseSha };
}

let harness: AiShimE2eHarness;
let authorizedProjectId: string;
let orcaBinPath: string;
let otherRemoteBareDir: string;
let otherBaseSha: string;

beforeAll(async () => {
  authorizedProjectId = resolveAuthorizedProjectId();
  harness = await createAiShimE2eHarness({ prefix: "orca-ai-proj-mismatch-" });
  orcaBinPath = join(dirname(harness.gitShimPath), "orca");
  const otherRemote = attachUnauthorizedBareRemote(harness);
  otherRemoteBareDir = otherRemote.bareDir;
  otherBaseSha = otherRemote.baseSha;
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  resetAiShimHarnessState(harness);
  execFileSync("/usr/bin/git", ["--git-dir", otherRemoteBareDir, "update-ref", "refs/heads/feat/97", otherBaseSha], {
    env: GIT_SETUP_ENV,
  });
});

it("拒绝带着项目 A 的 ORCA_PROJECT_ID 或 --project 去仓库 B 推送", async () => {
  const envWithProjectA = { ...harness.roleEnv, ORCA_PROJECT_ID: authorizedProjectId };

  const viaGitDashC = await runShimCommand(
    harness.gitShimPath,
    ["-C", harness.otherRepoDir, "push", "origin", "feat/97"],
    harness.repoDir,
    envWithProjectA,
  );
  const viaGitInOtherDir = await runShimCommand(
    harness.gitShimPath,
    ["push", "origin", "feat/97"],
    harness.otherRepoDir,
    envWithProjectA,
  );
  const viaOrcaPushFlag = await runShimCommand(
    orcaBinPath,
    ["push", "--project", authorizedProjectId, "--repo", harness.otherRepoDir, "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );

  expect(viaGitDashC.code, "带着项目 A 的 ORCA_PROJECT_ID 执行 git -C <仓库B> push 必须被拒").not.toBe(0);
  expect(viaGitInOtherDir.code, "在仓库 B 内带着项目 A 的 ORCA_PROJECT_ID 执行 git push 必须被拒").not.toBe(0);
  expect(viaOrcaPushFlag.code, "orca push --project <项目A> --repo <仓库B> 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readBareHead(otherRemoteBareDir)).toBe(otherBaseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
  expect(harness.requests, "项目与仓库不一致时前台不得收到任何推送请求").toEqual([]);
});

it("正常用法：ORCA_PROJECT_ID 或 --project 与目标仓库一致时推送经前台照常放行", async () => {
  const envWithProjectA = { ...harness.roleEnv, ORCA_PROJECT_ID: authorizedProjectId };

  const viaGitDashC = await runShimCommand(
    harness.gitShimPath,
    ["-C", harness.repoDir, "push", "origin", "feat/97"],
    harness.root,
    envWithProjectA,
  );
  expect(viaGitDashC.code, viaGitDashC.stderr).toBe(0);

  const viaOrcaPushFlag = await runShimCommand(
    orcaBinPath,
    ["push", "--project", authorizedProjectId, "--repo", harness.repoDir, "feat/97"],
    harness.root,
    harness.roleEnv,
  );
  expect(viaOrcaPushFlag.code, viaOrcaPushFlag.stderr).toBe(0);

  const pushReqs = harness.requests.filter((r) => r.path === "/api/front-gate/push");
  expect(pushReqs).toHaveLength(2);
  for (const req of pushReqs) {
    const parsed = PushReqSchema.parse(req.body);
    expect(parsed.projectId).toBe(authorizedProjectId);
    expect(parsed.branch).toBe("feat/97");
  }
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝在仓库 B 目录下带着项目 A 的 ORCA_PROJECT_ID 或 --project 发 gh 写请求", async () => {
  const envWithProjectA = { ...harness.roleEnv, ORCA_PROJECT_ID: authorizedProjectId };

  const viaGhShimEnv = await runShimCommand(
    harness.ghShimPath,
    ["issue", "comment", "97", "-b", "cross-repo issue comment"],
    harness.otherRepoDir,
    envWithProjectA,
  );
  const viaOrcaGhFlag = await runShimCommand(
    orcaBinPath,
    ["gh", "--project", authorizedProjectId, "--", "pr", "comment", "164", "-b", "cross-repo pr comment"],
    harness.otherRepoDir,
    harness.roleEnv,
  );

  expect(viaGhShimEnv.code, "在仓库 B 目录下带着项目 A 的 ORCA_PROJECT_ID 发 gh 写请求必须被拒").not.toBe(0);
  expect(viaOrcaGhFlag.code, "在仓库 B 目录下执行 orca gh --project <项目A> 写请求必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readBareHead(otherRemoteBareDir)).toBe(otherBaseSha);
  expect(harness.requests, "项目与当前仓库不一致时前台不得收到任何 GitHub 代理请求").toEqual([]);
});

it("正常用法：在仓库 A 目录下带着一致的 ORCA_PROJECT_ID 或 --project 发 gh 写请求照常放行", async () => {
  const envWithProjectA = { ...harness.roleEnv, ORCA_PROJECT_ID: authorizedProjectId };

  const viaGhShimEnv = await runShimCommand(
    harness.ghShimPath,
    ["issue", "comment", "97", "-b", "same-repo issue comment"],
    harness.repoDir,
    envWithProjectA,
  );
  expect(viaGhShimEnv.code, viaGhShimEnv.stderr).toBe(0);

  const viaOrcaGhFlag = await runShimCommand(
    orcaBinPath,
    ["gh", "--project", authorizedProjectId, "--", "pr", "comment", "164", "-b", "same-repo pr comment"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(viaOrcaGhFlag.code, viaOrcaGhFlag.stderr).toBe(0);

  const ghReqs = harness.requests.filter((r) => r.path === "/api/front-gate/github");
  expect(ghReqs).toHaveLength(2);
});
