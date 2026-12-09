import { expect, it } from "vitest";
import {
  BLOCK_SEPARATOR_LINES,
  assertReadOnlyGitArgs,
  buildScanPayload,
  classifyProtectedPath,
  decodeBytesToScanLines,
  detectBinaryBytes,
  detectTextEncoding,
  inspectWorkspacePackageJsonChange,
  isGitleaksControlRelPath,
  isProtectedPath,
  isValidUtf8Bytes,
  normalizeLineForScan,
  normalizePathForScan,
  normalizeUnderscoreBoundary,
  parseDiffAddedLines,
  parseDiffEntries,
  parsePrePushUpdates,
  parseRawDiffTreeZ,
  resolvePrivateConfigPath,
} from "../index.ts";

it("buildScanPayload 保持原文块连续在前，规整块、路径分词块、下划线块与去 NUL 块顺序附后", () => {
  const payload = buildScanPayload([
    { location: "line-1", text: "curl https://example.com \\" },
    { location: "line-2", text: "  -H 'host_fakebox_prod.'" },
    { location: "line-3", text: "pre\0mid_val" },
    { location: "path-4", text: "docs/sk_live_mock123.txt", isPath: true },
  ]);
  const lines = payload.buffer.toString("utf8").trimEnd().split("\n");
  expect(lines.slice(0, 4)).toEqual([
    "curl https://example.com \\",
    "  -H 'host_fakebox_prod.'",
    "pre mid_val",
    "docs/sk_live_mock123.txt",
  ]);
  expect(payload.locate(1)).toBe("line-1");
  expect(payload.locate(4)).toBe("path-4");

  const normStart = 4 + BLOCK_SEPARATOR_LINES;
  expect(lines[normStart + 1]).toContain("host_fakebox_prod .");
  expect(payload.locate(normStart + 2)).toBe("line-2");

  const pathSplitIdx = lines.findIndex((l) => l === "docs sk_live_mock123 txt");
  expect(pathSplitIdx).toBeGreaterThan(normStart);
  expect(payload.locate(pathSplitIdx + 1)).toBe("path-4");

  const underscoreLineIdx = lines.findIndex((l) => l.includes("host _ fakebox _ prod"));
  expect(underscoreLineIdx).toBeGreaterThan(pathSplitIdx);
  expect(payload.locate(underscoreLineIdx + 1)).toBe("line-2");

  const nulStrippedIdx = lines.findIndex((l) => l === "premid_val");
  expect(nulStrippedIdx).toBeGreaterThan(underscoreLineIdx);
  expect(payload.locate(nulStrippedIdx + 1)).toBe("line-3");
});

it("normalizeLineForScan、normalizePathForScan 与 normalizeUnderscoreBoundary 正确处理边界", () => {
  expect(normalizeLineForScan("请看 my-host.internal.")).toContain("my-host.internal .");
  expect(normalizeLineForScan("这是abc结束")).toBe("这是 abc 结束");
  expect(normalizePathForScan("docs/sk_live_abc123.txt")).toBe("docs sk_live_abc123 txt");
  expect(normalizeUnderscoreBoundary("host_fakebox_prod.")).toContain("host _ fakebox _ prod .");
});

it("isGitleaksControlRelPath 隔离根与子目录的 .gitleaksignore、.gitleaks.toml 与 gitleaks.toml", () => {
  for (const p of [
    ".gitleaksignore",
    "sub/.gitleaksignore",
    ".gitleaks.toml",
    "sub/.gitleaks.toml",
    "gitleaks.toml",
    "nested/dir/gitleaks.toml",
  ]) {
    expect(isGitleaksControlRelPath(p), p).toBe(true);
  }
  expect(isGitleaksControlRelPath("docs/readme.md")).toBe(false);
});

it("detectBinaryBytes 与 isValidUtf8Bytes 准确识别后置 NUL 与非法 UTF-8", () => {
  const plain = Buffer.from("a".repeat(16_384), "utf8");
  expect(detectBinaryBytes(plain)).toBe(false);
  expect(isValidUtf8Bytes(plain)).toBe(true);

  const lateNul = Buffer.concat([Buffer.from("a".repeat(8_200), "utf8"), Buffer.from([0x00, 0x00])]);
  expect(detectBinaryBytes(lateNul)).toBe(true);

  const noBomCnLe = Buffer.from("内部测试代号甲", "utf16le");
  expect(isValidUtf8Bytes(noBomCnLe)).toBe(false);
});

it("decodeBytesToScanLines 解码 UTF-16LE/BE（含无 BOM 中文、3 字节二进制头与伪造 BOM）", () => {
  const utf16LeBom = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from("key=abc\n中文私人词\n", "utf16le"),
  ]);
  expect(detectTextEncoding(utf16LeBom)).toBe("utf16le-bom");
  const leLines = decodeBytesToScanLines(utf16LeBom, "f.txt");
  expect(leLines.some((l) => l.text === "中文私人词")).toBe(true);

  const noBomCnLe = Buffer.from("内部测试代号甲", "utf16le");
  expect(decodeBytesToScanLines(noBomCnLe, "cn-le.txt").some((l) => l.text.includes("内部测试代号甲"))).toBe(true);

  const noBomCnBe = Buffer.from("内部测试代号甲", "utf16le");
  noBomCnBe.swap16();
  expect(decodeBytesToScanLines(noBomCnBe, "cn-be.txt").some((l) => l.text.includes("内部测试代号甲"))).toBe(true);

  const oddHeaderUtf16 = Buffer.concat([
    Buffer.from([0xde, 0xad, 0xbe]),
    Buffer.from([0xff, 0xfe]),
    Buffer.from("内部测试代号甲", "utf16le"),
  ]);
  expect(
    decodeBytesToScanLines(oddHeaderUtf16, "odd.bin").some((l) => l.text.includes("内部测试代号甲")),
  ).toBe(true);

  const forgedBom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("token=utf8secret\n", "utf8")]);
  expect(
    decodeBytesToScanLines(forgedBom, "forged.txt").some((l) => l.text.includes("token=utf8secret")),
  ).toBe(true);
});

it("parseDiffEntries 正确提取纯改名路径、含空格和 b/ 的路径及合并提交新增行", () => {
  const renameDiff = [
    "diff --git a/old.txt b/dir b/renamed-secret.txt",
    "similarity index 100%",
    "rename from old.txt",
    "rename to dir b/renamed-secret.txt",
  ].join("\n");
  const renamed = parseDiffEntries(renameDiff, "commit 1234, ");
  expect(renamed).toHaveLength(1);
  expect(renamed[0]?.relPath).toBe("dir b/renamed-secret.txt");

  const combinedDiff = [
    "diff --cc m.txt",
    "--- a/m.txt",
    "+++ b/m.txt",
    "@@@ -1,1 -1,1 +1,2 @@@",
    "--removed",
    "++line-one",
    " +line-two",
  ].join("\n");
  expect(parseDiffAddedLines(combinedDiff, "")).toEqual([
    { location: "file m.txt line 1", text: "line-one" },
    { location: "file m.txt line 2", text: "line-two" },
  ]);
});

it("parseRawDiffTreeZ 解析新增、修改、改名与子模块条目", () => {
  const sha = "a".repeat(40);
  const zero = "0".repeat(40);
  const raw = [
    `:000000 100644 ${zero} ${sha} A`,
    "src/new.ts",
    `:100644 100644 ${sha} ${sha} R100`,
    "old/name.ts",
    "new/name.ts",
    `:000000 160000 ${zero} ${sha} A`,
    "vendor/sub",
    "",
  ].join("\0");
  expect(parseRawDiffTreeZ(raw)).toEqual([
    { status: "A", oldMode: "000000", newMode: "100644", newSha: sha, path: "src/new.ts" },
    { status: "R", oldMode: "100644", newMode: "100644", newSha: sha, oldPath: "old/name.ts", path: "new/name.ts" },
    { status: "A", oldMode: "000000", newMode: "160000", newSha: sha, path: "vendor/sub" },
  ]);
});

it("assertReadOnlyGitArgs 白名单化 -c 与子命令，拒绝 diff.external、hooksPath 与写/网络命令", () => {
  expect(() => {
    assertReadOnlyGitArgs(["--version"]);
  }).not.toThrow();
  expect(() => {
    assertReadOnlyGitArgs(["-c", "core.quotepath=false", "-c", "diff.noprefix=false", "diff", "--cached"]);
  }).not.toThrow();
  expect(() => {
    assertReadOnlyGitArgs(["config", "--get", "remote.origin.url"]);
  }).not.toThrow();

  for (const bad of [
    ["push", "origin", "main"],
    ["fetch", "origin"],
    ["pull"],
    ["clone", "https://example.com/repo.git"],
    ["config", "user.name", "attacker"],
    ["ls-remote", "origin"],
    ["-c", "diff.external=/bin/sh", "diff"],
    ["-c", "core.hooksPath=/tmp/evil", "log"],
    ["-c", "core.fsmonitor=true", "diff"],
    ["-c", "core.sshCommand=id", "log"],
    ["--config-env=diff.external=EVIL", "diff"],
  ]) {
    expect(() => {
      assertReadOnlyGitArgs(bad);
    }, bad.join(" ")).toThrow();
  }
});

it("classifyProtectedPath 覆盖 ADR 0012 全量受保护路径（含发版公钥、验收测试与 packages/leak-scan）", () => {
  const mustProtect = [
    "apps/cli/src/release/release-signing.pub.pem",
    "package.json",
    "packages/leak-scan/src/index.ts",
    "packages/leak-scan/package.json",
    "packages/outbound-args/src/index.ts",
    "packages/outbound-args/package.json",
    "tools/check-layout.ts",
    ".github/workflows/ci.yml",
    ".githooks/pre-commit",
    ".gitleaks.toml",
    ".dependency-cruiser.mjs",
    "apps/server/src/front-gate.acceptance.test.ts",
    "apps/server/acceptance/seg6.test.ts",
    "pnpm-workspace.yaml",
    "apps/server/package.json",
  ];
  for (const p of mustProtect) {
    expect(isProtectedPath(p), p).toBe(true);
  }
  expect(classifyProtectedPath("packages/leak-scan/src/payload.ts")).toEqual({
    kind: "full",
    category: "leak_scan_package",
  });
  expect(classifyProtectedPath("packages/outbound-args/src/git-command.ts")).toEqual({
    kind: "full",
    category: "outbound_args_package",
  });
  expect(isProtectedPath("apps/server/src/index.ts")).toBe(false);

  expect(
    inspectWorkspacePackageJsonChange({
      path: "apps/server/package.json",
      baseContent: '{"name":"@orca-board/server"}',
      headContent: '{"name":"@orca-board/server","dependencies":{"@orca-board/leak-scan":"workspace:*"}}',
    }),
  ).toEqual({ ok: true });
  expect(
    inspectWorkspacePackageJsonChange({
      path: "apps/server/package.json",
      baseContent: '{"name":"@orca-board/server"}',
      headContent: '{"name":"@orca-board/server","scripts":{"postinstall":"echo x"}}',
    }).ok,
  ).toBe(false);
});

it("parsePrePushUpdates 与 resolvePrivateConfigPath 行为正确", () => {
  const sha = "a".repeat(40);
  const zero = "0".repeat(40);
  expect(parsePrePushUpdates(`refs/heads/main ${sha} refs/heads/main ${zero}\n`)).toEqual([
    { localRef: "refs/heads/main", localSha: sha, remoteRef: "refs/heads/main", remoteSha: zero },
  ]);
  expect(
    resolvePrivateConfigPath({ ORCA_BOARD_PRIVATE_GITLEAKS: "/tmp/custom.toml" }, "/fake/home"),
  ).toBe("/tmp/custom.toml");
  expect(resolvePrivateConfigPath({}, "/fake/home")).toBe(
    "/fake/home/.config/orca-board/gitleaks-private.toml",
  );
  expect(
    resolvePrivateConfigPath({ XDG_CONFIG_HOME: "/fake/xdg" }, "/fake/home"),
  ).toBe("/fake/xdg/orca-board/gitleaks-private.toml");
  expect(
    resolvePrivateConfigPath({ XDG_CONFIG_HOME: "rel/xdg" }, "/fake/home"),
  ).toBe("/fake/home/.config/orca-board/gitleaks-private.toml");
  expect(
    resolvePrivateConfigPath({ ORCA_HOME: "/fake/orca" }, "/fake/home"),
  ).toBe("/fake/home/.config/orca-board/gitleaks-private.toml");
});
