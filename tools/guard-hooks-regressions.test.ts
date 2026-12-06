import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildFakeGitHubToken, buildFakeStripeKey } from "./guard-test-helpers.ts";
import {
  E2E_TIMEOUT_MS,
  createHooksTestFixture,
  type HooksTestFixture,
} from "./guard/hooks-test-fixture.ts";

let fx: HooksTestFixture;

beforeEach(async () => {
  fx = await createHooksTestFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

async function stageAndRunPreCommit(
  relPath: string,
  content: string | Buffer,
  env?: Record<string, string | undefined>,
): Promise<{ readonly code: number | null; readonly stderr: string }> {
  await writeFile(join(fx.repoDir, relPath), content);
  await fx.git(["add", relPath]);
  const res = await fx.runPreCommit(env);
  await fx.git(["reset", "-q", "HEAD", "--", relPath]);
  await rm(join(fx.repoDir, relPath));
  return { code: res.code, stderr: res.stderr };
}

it(
  "拦下 ++ 开头行与 NUL / UTF-16LE / .gitattributes binary / -diff 文件（#51 第 1、2 条）",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    expect(
      (await stageAndRunPreCommit("plus.txt", `++ prefix\ntoken=${fakeToken}\n`)).code,
      "++ 开头行后的密钥应被拦",
    ).not.toBe(0);
    expect(
      (await stageAndRunPreCommit("plus.txt", `++ token=${fakeToken}\n`)).code,
      "++ 开头行自身含密钥应被拦",
    ).not.toBe(0);

    await writeFile(join(fx.repoDir, ".gitattributes"), "*.dat binary\n*.nodiff -diff\n", "utf8");
    await fx.git(["add", ".gitattributes"]);
    for (const [name, content] of [
      ["nul.txt", Buffer.from(`abc\0token=${fakeToken}\n`)],
      ["utf16.txt", Buffer.from(`token=${fakeToken}\n`, "utf16le")],
      ["secret.dat", Buffer.from(`token=${fakeToken}\n`)],
      ["secret.nodiff", Buffer.from(`token=${fakeToken}\n`)],
    ] as const) {
      expect((await stageAndRunPreCommit(name, content)).code, `${name} 应被拦`).not.toBe(0);
    }
    await fx.git(["reset", "-q", "HEAD", "--", ".gitattributes"]);
    await rm(join(fx.repoDir, ".gitattributes"));
  },
  E2E_TIMEOUT_MS,
);

it(
  "拦下按路径匹配的内置规则、私人词路径规则与文件名含私人词（#51 第 3 条）",
  async () => {
    expect(
      (await stageAndRunPreCommit("cert.p12", "dummy\n")).code,
      "cert.p12 应命中 pkcs12-file",
    ).not.toBe(0);
    expect(
      (
        await stageAndRunPreCommit(
          "nuget.config",
          '<configuration><packageSourceCredentials><f><add key="ClearTextPassword" value="SuperSecretPass123!" /></f></packageSourceCredentials></configuration>\n',
        )
      ).code,
      "nuget.config 应命中 nuget-config-password",
    ).not.toBe(0);
    expect(
      (await stageAndRunPreCommit("fake-host-alpha-88.txt", "干净内容\n")).code,
      "文件名含私人词应被拦",
    ).not.toBe(0);

    const pathPrivConfig = join(fx.tempDir, "path-priv.toml");
    await writeFile(
      pathPrivConfig,
      `[[rules]]\nid = "priv-path-rule"\npath = '''(?i)secret-notes\\.txt$'''\n`,
      "utf8",
    );
    expect(
      (
        await stageAndRunPreCommit("secret-notes.txt", "干净内容\n", {
          ...fx.baseEnv,
          ORCA_BOARD_PRIVATE_GITLEAKS: pathPrivConfig,
        })
      ).code,
      "私人词路径规则应生效",
    ).not.toBe(0);
  },
  E2E_TIMEOUT_MS,
);

it(
  "拦下扩展标点、伪造旧固定分隔串、/bin/true 替换与空私人词配置（#51 第 6、7 条）",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    const fakeStripe = buildFakeStripeKey();

    for (const line of [
      `|${fakeStripe}|`,
      `**${fakeStripe}**`,
      `~${fakeStripe}~`,
      `https://example.com/${fakeStripe}/path`,
      `https://example.com/?k=${fakeStripe}&a=1`,
      `k=${fakeStripe}=end`,
    ]) {
      expect((await stageAndRunPreCommit("p6.md", `${line}\n`)).code, `标点场景应被拦：${line}`).not.toBe(0);
    }

    const baseSha = await fx.git(["rev-parse", "HEAD"]);
    const forgedSha = await fx.commitFile(
      "forged.txt",
      "干净内容\n",
      `标题\n\x1eORCA_MSG_END\n泄漏 ${fakeToken}\n`,
    );
    expect(
      (await fx.runPrePush({ newSha: forgedSha, oldSha: baseSha })).code,
      "含旧固定分隔串的提交说明仍应被拦",
    ).not.toBe(0);
    await fx.git(["reset", "--hard", baseSha]);

    await writeFile(join(fx.repoDir, "t7.txt"), `token=${fakeToken}\n`, "utf8");
    await fx.git(["add", "t7.txt"]);
    for (const [envKey, label] of [
      ["ORCA_BOARD_NODE_BIN", "ORCA_BOARD_NODE_BIN=/bin/true 不应绕过 pre-commit"],
      ["ORCA_BOARD_GITLEAKS_BIN", "ORCA_BOARD_GITLEAKS_BIN=/bin/true 不应空跑放行"],
      ["ORCA_BOARD_REAL_GIT", "ORCA_BOARD_REAL_GIT=/bin/true 不应空跑放行"],
    ] as const) {
      expect((await fx.runPreCommit({ ...fx.baseEnv, [envKey]: "/bin/true" })).code, label).not.toBe(0);
    }

    const emptyPriv = join(fx.tempDir, "empty-priv.toml");
    await writeFile(emptyPriv, "# 只有注释，没有规则\n", "utf8");
    await writeFile(join(fx.repoDir, "t7.txt"), "干净内容\n", "utf8");
    await fx.git(["add", "t7.txt"]);
    expect(
      (await fx.runPreCommit({ ...fx.baseEnv, ORCA_BOARD_PRIVATE_GITLEAKS: emptyPriv })).code,
      "不含任何规则的空私人词配置应被拦下",
    ).not.toBe(0);
  },
  E2E_TIMEOUT_MS,
);

it(
  "拦下跨行规则、^ 锚定路径规则、TMPDIR 含 node_modules 与同提交暂存 .gitleaksignore（#51 复查）",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    const fakeBearer = ["mySuper", "SecretToken", "1234567890", "abcd"].join("");

    const curlScript = [
      "curl https://example.com \\",
      "  -X POST \\",
      '  -H "Accept: application/json" \\',
      '  -H "User-Agent: test" \\',
      `  -H "Authorization: Bearer ${fakeBearer}"`,
      "",
    ].join("\n");
    const curlRes = await stageAndRunPreCommit("req.sh", curlScript);
    expect(curlRes.code, "5 行 curl-auth-header 应被拦").not.toBe(0);
    expect(curlRes.stderr).toContain("curl-auth-header");
    expect(curlRes.stderr).not.toContain(fakeBearer);

    const anchoredPriv = join(fx.tempDir, "anchored-priv.toml");
    await writeFile(
      anchoredPriv,
      `[[rules]]\nid = "anchored-secret-path"\npath = '''^config/secret\\.txt$'''\n`,
      "utf8",
    );
    await mkdir(join(fx.repoDir, "config"), { recursive: true });
    const anchoredRes = await stageAndRunPreCommit("config/secret.txt", "干净内容\n", {
      ...fx.baseEnv,
      ORCA_BOARD_PRIVATE_GITLEAKS: anchoredPriv,
    });
    expect(anchoredRes.code, "^ 锚定路径规则应命中 config/secret.txt").not.toBe(0);
    expect(anchoredRes.stderr).toContain("anchored-secret-path");
    await rm(join(fx.repoDir, "config"), { recursive: true, force: true });

    const nmTmpDir = join(fx.tempDir, "node_modules", "tmp");
    await mkdir(nmTmpDir, { recursive: true });
    await writeFile(join(fx.repoDir, "s.txt"), `token=${fakeToken}\n`, "utf8");
    await fx.git(["add", "s.txt"]);
    const resNmTmp = await fx.runPreCommit({ ...fx.baseEnv, TMPDIR: nmTmpDir });
    expect(resNmTmp.code, "TMPDIR 含 node_modules 时仍应拦下假密钥").not.toBe(0);
    expect(resNmTmp.stderr).toContain("github-pat");

    await writeFile(join(fx.repoDir, ".gitleaksignore"), "s.txt:github-pat:1\n", "utf8");
    await fx.git(["add", ".gitleaksignore"]);
    const resStagedIgnore = await fx.runPreCommit();
    expect(resStagedIgnore.code, "同提交里暂存 .gitleaksignore 不得放行 s.txt").not.toBe(0);
    expect(resStagedIgnore.stderr).toContain("github-pat");
  },
  E2E_TIMEOUT_MS,
);
