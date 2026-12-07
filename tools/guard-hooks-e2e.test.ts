import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  buildFakeGitHubToken,
  buildFakeStripeKey,
  createWarningGitDir,
  spawnCommand,
  writeExecutableScript,
} from "./guard-test-helpers.ts";
import {
  E2E_TIMEOUT_MS,
  SECRETS_WORKFLOW,
  createHooksTestFixture,
  extractSecretsScanRunCommand,
  type HooksTestFixture,
} from "./guard/hooks-test-fixture.ts";

let fx: HooksTestFixture;

beforeEach(async () => {
  fx = await createHooksTestFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

it(
  ".githooks/pre-commit 拦下 gitleaks:allow、尾随标点与 .gitleaksignore（#37 / #41）",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    const fakeStripe = buildFakeStripeKey();

    await writeFile(join(fx.repoDir, "a.txt"), `token=${fakeToken} # gitleaks:allow\n`, "utf8");
    await fx.git(["add", "a.txt"]);
    expect((await fx.runPreCommit()).code).not.toBe(0);

    await writeFile(join(fx.repoDir, "a.txt"), "主机 fake-host-alpha-88 # gitleaks:allow\n", "utf8");
    await fx.git(["add", "a.txt"]);
    expect((await fx.runPreCommit()).code).not.toBe(0);

    await writeFile(join(fx.repoDir, "a.txt"), `请检查 (${fakeStripe}).\n`, "utf8");
    await fx.git(["add", "a.txt"]);
    expect((await fx.runPreCommit()).code).not.toBe(0);

    await writeFile(join(fx.repoDir, "a.txt"), `token=${fakeToken}\n`, "utf8");
    await fx.git(["add", "a.txt"]);
    await writeFile(join(fx.repoDir, ".gitleaksignore"), "a.txt:github-pat:1\n", "utf8");
    expect((await fx.runPreCommit()).code).not.toBe(0);
    await rm(join(fx.repoDir, ".gitleaksignore"));
  },
  E2E_TIMEOUT_MS,
);

it(
  ".githooks/pre-commit 拦下 git 警告与失败，仅删除旧密钥行时放行（#37 / #41）",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    await writeFile(join(fx.repoDir, "a.txt"), `token=${fakeToken}\n`, "utf8");
    await fx.git(["add", "a.txt"]);

    const warnDir = join(fx.tempDir, "warn-bin");
    await createWarningGitDir(warnDir, fx.realGitPath);
    expect(
      (await fx.runPreCommit({ ...fx.baseEnv, PATH: [warnDir, fx.toolBinDir].join(delimiter) }))
        .code,
    ).not.toBe(0);

    const failDir = join(fx.tempDir, "fail-bin");
    await mkdir(failDir);
    await writeExecutableScript(
      join(failDir, "git"),
      '#!/usr/bin/env bash\necho "fatal: simulated git failure" >&2\nexit 128\n',
    );
    expect(
      (await fx.runPreCommit({ ...fx.baseEnv, PATH: [failDir, fx.toolBinDir].join(delimiter) }))
        .code,
    ).not.toBe(0);

    await fx.git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "temp secret",
    ]);
    await writeFile(join(fx.repoDir, "a.txt"), "已删掉密钥的干净内容\n", "utf8");
    await fx.git(["add", "a.txt"]);
    const resClean = await fx.runPreCommit();
    expect(resClean.code, resClean.stderr).toBe(0);
  },
  E2E_TIMEOUT_MS,
);

it(
  ".githooks/pre-push 拦下 gitleaks:allow、尾随标点、.gitleaksignore 与 git 警告，放行干净提交（#37 / #41）",
  async () => {
    const baseSha = await fx.git(["rev-parse", "HEAD"]);
    const fakeToken = buildFakeGitHubToken();
    const fakeStripe = buildFakeStripeKey();

    const shaAllowSecret = await fx.commitFile(
      "s.txt",
      `token=${fakeToken} # gitleaks:allow\n`,
      "allow secret",
    );
    expect((await fx.runPrePush({ newSha: shaAllowSecret, oldSha: baseSha })).code).not.toBe(0);

    await fx.git(["reset", "--hard", baseSha]);
    const shaAllowPriv = await fx.commitFile(
      "p.txt",
      "主机 fake-host-alpha-88 # gitleaks:allow\n",
      "allow priv",
    );
    expect((await fx.runPrePush({ newSha: shaAllowPriv, oldSha: baseSha })).code).not.toBe(0);

    await fx.git(["reset", "--hard", baseSha]);
    const shaPunct = await fx.commitFile("punct.md", `结果见 ${fakeStripe}, 谢谢。\n`, "punct");
    expect((await fx.runPrePush({ newSha: shaPunct, oldSha: baseSha })).code).not.toBe(0);

    await fx.git(["reset", "--hard", baseSha]);
    const shaPlain = await fx.commitFile("plain.txt", `token=${fakeToken}\n`, "plain secret");
    await writeFile(join(fx.repoDir, ".gitleaksignore"), `${shaPlain}:plain.txt:github-pat:1\n`, "utf8");
    expect((await fx.runPrePush({ newSha: shaPlain, oldSha: baseSha })).code).not.toBe(0);
    await rm(join(fx.repoDir, ".gitleaksignore"));

    const warnDir = join(fx.tempDir, "warn-bin-push");
    await createWarningGitDir(warnDir, fx.realGitPath);
    expect(
      (
        await fx.runPrePush({
          newSha: shaPlain,
          oldSha: baseSha,
          env: { ...fx.baseEnv, PATH: [warnDir, fx.toolBinDir].join(delimiter) },
        })
      ).code,
    ).not.toBe(0);

    await fx.git(["reset", "--hard", baseSha]);
    const shaClean = await fx.commitFile("ok.txt", "干净提交\n", "clean");
    const cleanRes = await fx.runPrePush({ newSha: shaClean, oldSha: baseSha });
    expect(cleanRes.code, cleanRes.stderr).toBe(0);
  },
  E2E_TIMEOUT_MS,
);

it(
  ".github/workflows/secrets.yml 扫描命令拦下 gitleaks:allow、尾随标点、.gitleaksignore 与 git 警告（#37 / #41）",
  async () => {
    const scanCmd = extractSecretsScanRunCommand(await readFile(SECRETS_WORKFLOW, "utf8"));
    const baseSha = await fx.git(["rev-parse", "HEAD"]);
    const fakeToken = buildFakeGitHubToken();
    const fakeStripe = buildFakeStripeKey();
    const runScan = (env: Record<string, string | undefined> = fx.baseEnv) =>
      spawnCommand({
        bin: join(fx.toolBinDir, "bash"),
        args: ["-euo", "pipefail", "-c", scanCmd],
        cwd: fx.repoDir,
        env,
      });

    const cleanRes = await runScan();
    expect(cleanRes.code, cleanRes.stderr).toBe(0);

    await fx.commitFile("ci-allow.txt", `token=${fakeToken} # gitleaks:allow\n`, "ci allow");
    expect((await runScan()).code).not.toBe(0);

    await fx.git(["reset", "--hard", baseSha]);
    await fx.commitFile("ci-punct.md", `请看 ${fakeStripe}.\n`, "ci punct");
    expect((await runScan()).code).not.toBe(0);

    await fx.git(["reset", "--hard", baseSha]);
    const shaPlain = await fx.commitFile("ci-plain.txt", `token=${fakeToken}\n`, "ci plain");
    await writeFile(join(fx.repoDir, ".gitleaksignore"), `${shaPlain}:ci-plain.txt:github-pat:1\n`, "utf8");
    expect((await runScan()).code).not.toBe(0);
    await rm(join(fx.repoDir, ".gitleaksignore"));

    const warnDir = join(fx.tempDir, "warn-bin-ci");
    await createWarningGitDir(warnDir, fx.realGitPath);
    expect(
      (await runScan({ ...fx.baseEnv, PATH: [warnDir, fx.toolBinDir].join(delimiter) })).code,
    ).not.toBe(0);
  },
  E2E_TIMEOUT_MS,
);
