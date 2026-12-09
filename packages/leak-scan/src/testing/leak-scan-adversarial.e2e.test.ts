import { afterEach, beforeEach, expect, it } from "vitest";
import {
  extractGitCommitFiles,
  extractGitRangeContent,
  scanContentItems,
  scanLines,
  scanVirtualFiles,
} from "../index.ts";
import {
  FAKE_PRIV_ASCII,
  buildFakeBearerToken,
  buildFakeGitHubToken,
  buildFakeStripeKey,
  createLeakScanTestFixture,
  findLeakedPlaintext,
  runTestGit,
  type LeakScanTestFixture,
} from "./leak-scan.e2e-helper.ts";

const FAKE_PRIV_CN = ["内部", "测试", "代号甲"].join("");

let fx: LeakScanTestFixture;

beforeEach(async () => {
  fx = await createLeakScanTestFixture(FAKE_PRIV_CN);
});

afterEach(async () => {
  await fx.cleanup();
});

it("反例 1：含 NUL 字节的小文件（开头 NUL、中插 NUL）含密钥与私人词必须拦下", async () => {
  const fakeToken = buildFakeGitHubToken();
  const { repoDir, baseSha } = await fx.initRepoWithBase();
  const headSha = await fx.commitFile(
    repoDir,
    "nul-leading.dat",
    Buffer.from(`\0token=${fakeToken}\nhost=${FAKE_PRIV_ASCII}\n`, "utf8"),
    "add nul file",
  );
  const extracted = await extractGitCommitFiles({
    gitBin: "git",
    cwd: repoDir,
    env: { PATH: process.env["PATH"] },
    revArgs: [`${baseSha}..${headSha}`],
  });
  expect(extracted.ok).toBe(true);
  if (!extracted.ok) return;

  const res = await scanVirtualFiles({
    files: extracted.files,
    env: { PATH: process.env["PATH"] },
    gitleaksBin: "gitleaks",
    privateConfigPath: fx.privateConfigPath,
  });
  expect(res.kind).toBe("leaks");
  if (res.kind !== "leaks") return;
  expect(res.findings.some((f) => f.category === "secret")).toBe(true);
  expect(res.findings.some((f) => f.category === "private_word")).toBe(true);
  expect(findLeakedPlaintext(res, [fakeToken, FAKE_PRIV_ASCII])).toBeNull();

  const midNulRes = await scanContentItems({
    items: [
      {
        locationPrefix: "mid-nul",
        bytes: Buffer.from(`token=${fakeToken.slice(0, 6)}\0${fakeToken.slice(6)}\n`, "utf8"),
      },
    ],
    env: { PATH: process.env["PATH"] },
    gitleaksBin: "gitleaks",
    privateConfigPath: fx.privateConfigPath,
  });
  expect(midNulRes.kind).toBe("leaks");
  expect(findLeakedPlaintext(midNulRes, [fakeToken])).toBeNull();
});

it("反例 2：带 BOM 的 UTF-16LE 与 UTF-16BE 文件（含 ASCII 密钥与中文私人词）必须拦下", async () => {
  const fakeToken = buildFakeGitHubToken();
  const { repoDir, baseSha } = await fx.initRepoWithBase();

  const utf16LeBom = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(`token=${fakeToken}\n备注：${FAKE_PRIV_CN}\n`, "utf16le"),
  ]);
  const leHead = await fx.commitFile(repoDir, "utf16le-bom.txt", utf16LeBom, "add utf16le bom");

  const utf16BePayload = Buffer.from(`token=${fakeToken}\n备注：${FAKE_PRIV_CN}\n`, "utf16le");
  utf16BePayload.swap16();
  const utf16BeBom = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16BePayload]);
  const beHead = await fx.commitFile(repoDir, "utf16be-bom.txt", utf16BeBom, "add utf16be bom");

  for (const [label, range] of [
    ["UTF-16LE BOM", `${baseSha}..${leHead}`],
    ["UTF-16BE BOM", `${leHead}..${beHead}`],
  ] as const) {
    const extracted = await extractGitCommitFiles({
      gitBin: "git",
      cwd: repoDir,
      env: { PATH: process.env["PATH"] },
      revArgs: [range],
    });
    expect(extracted.ok, label).toBe(true);
    if (!extracted.ok) return;
    const res = await scanVirtualFiles({
      files: extracted.files,
      env: { PATH: process.env["PATH"] },
      gitleaksBin: "gitleaks",
      privateConfigPath: fx.privateConfigPath,
    });
    expect(res.kind, label).toBe("leaks");
    if (res.kind !== "leaks") return;
    expect(res.findings.some((f) => f.category === "secret"), `${label} secret`).toBe(true);
    expect(res.findings.some((f) => f.category === "private_word"), `${label} cn`).toBe(true);
    expect(findLeakedPlaintext(res, [fakeToken, FAKE_PRIV_CN]), label).toBeNull();
  }
});

it("反例 3：文件路径含密钥/私人词、纯改名路径及路径+正文双命中均须拦下且绝不泄露原文", async () => {
  const fakeToken = buildFakeGitHubToken();
  const fakeStripe = buildFakeStripeKey();
  const { repoDir, baseSha } = await fx.initRepoWithBase();

  const addSha = await fx.commitFile(
    repoDir,
    `notes/${fakeToken}.txt`,
    `body=${fakeStripe}\n`,
    "add secret path and body",
  );
  const extractedAdd = await extractGitRangeContent({
    gitBin: "git",
    cwd: repoDir,
    env: { PATH: process.env["PATH"] },
    revArgs: [`${baseSha}..${addSha}`],
  });
  expect(extractedAdd.ok).toBe(true);
  if (!extractedAdd.ok) return;
  const addRes = await scanVirtualFiles({
    files: extractedAdd.virtualFiles,
    env: { PATH: process.env["PATH"] },
    gitleaksBin: "gitleaks",
    privateConfigPath: fx.privateConfigPath,
  });
  expect(addRes.kind).toBe("leaks");
  expect(findLeakedPlaintext(addRes, [fakeToken, fakeStripe])).toBeNull();

  const cleanSha = await fx.commitFile(repoDir, "clean-src.txt", "clean body\n", "add clean");
  expect(
    (await runTestGit(repoDir, ["mv", "clean-src.txt", `renamed-${FAKE_PRIV_ASCII}.txt`])).code,
  ).toBe(0);
  expect((await runTestGit(repoDir, ["commit", "-m", "rename only"])).code).toBe(0);
  const renameSha = (await runTestGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

  const extractedRename = await extractGitRangeContent({
    gitBin: "git",
    cwd: repoDir,
    env: { PATH: process.env["PATH"] },
    revArgs: [`${cleanSha}..${renameSha}`],
  });
  expect(extractedRename.ok).toBe(true);
  if (!extractedRename.ok) return;
  expect(extractedRename.commits[0]?.changedFiles[0]?.status).toBe("R");
  expect(extractedRename.commits[0]?.changedFiles[0]?.oldPath).toBe("clean-src.txt");
  const renameRes = await scanVirtualFiles({
    files: extractedRename.virtualFiles,
    env: { PATH: process.env["PATH"] },
    gitleaksBin: "gitleaks",
    privateConfigPath: fx.privateConfigPath,
  });
  expect(renameRes.kind).toBe("leaks");
  expect(findLeakedPlaintext(renameRes, [FAKE_PRIV_ASCII])).toBeNull();
});

it("反例 4：跨行 5 行 curl 鉴权头必须命中 curl-auth-header", async () => {
  const fakeBearer = buildFakeBearerToken();
  const multiLineCurl = [
    "curl https://example.com \\",
    "  -X POST \\",
    '  -H "Accept: application/json" \\',
    '  -H "User-Agent: test" \\',
    `  -H "Authorization: Bearer ${fakeBearer}"`,
  ];
  const res = await scanLines({
    lines: multiLineCurl.map((text, i) => ({ location: `line ${String(i + 1)}`, text })),
    env: { PATH: process.env["PATH"] },
    gitleaksBin: "gitleaks",
    privateConfigPath: fx.privateConfigPath,
  });
  expect(res.kind).toBe("leaks");
  if (res.kind !== "leaks") return;
  expect(res.findings.some((f) => f.ruleId === "curl-auth-header")).toBe(true);
  expect(findLeakedPlaintext(res, [fakeBearer])).toBeNull();
});

it("反例 5：假 Stripe 密钥紧贴英文句号、中文字符与中文句号必须拦下", async () => {
  const fakeStripe = buildFakeStripeKey();
  const samples = [
    `check ${fakeStripe}.`,
    `这里有${fakeStripe}结束`,
    `配置里写了${fakeStripe}。`,
    `(${fakeStripe})`,
  ];
  for (const text of samples) {
    const res = await scanLines({
      lines: [{ location: "body line 1", text }],
      env: { PATH: process.env["PATH"] },
      gitleaksBin: "gitleaks",
      privateConfigPath: fx.privateConfigPath,
    });
    expect(res.kind, text).toBe("leaks");
    expect(findLeakedPlaintext(res, [fakeStripe]), text).toBeNull();
  }
});

it("反例 6：按 docs/privacy-words.md 写的 \\b 私人词拼下划线（host_<私人词>_prod）必须拦下", async () => {
  const sample = `host_${FAKE_PRIV_ASCII}_prod`;
  const res = await scanLines({
    lines: [{ location: "body line 1", text: sample }],
    env: { PATH: process.env["PATH"] },
    gitleaksBin: "gitleaks",
    privateConfigPath: fx.privateConfigPath,
  });
  expect(res.kind, sample).toBe("leaks");
  if (res.kind !== "leaks") return;
  expect(res.findings.some((f) => f.category === "private_word")).toBe(true);
  expect(findLeakedPlaintext(res, [FAKE_PRIV_ASCII])).toBeNull();
});
