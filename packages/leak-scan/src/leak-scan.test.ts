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
  isProtectedPath,
  normalizeLineForScan,
  normalizeUnderscoreBoundary,
  parseDiffAddedLines,
  parseDiffEntries,
  parsePrePushUpdates,
  parseRawDiffTreeZ,
  resolvePrivateConfigPath,
} from "./index.ts";

it("buildScanPayload 保持原文块连续在前，规整块、下划线边界块与去 NUL 块顺序附后并精确映射行号", () => {
  const payload = buildScanPayload([
    { location: "line-1", text: "curl https://example.com \\" },
    { location: "line-2", text: "  -H 'host_fakebox_prod.'" },
    { location: "line-3", text: "pre\0mid_val" },
  ]);
  const lines = payload.buffer.toString("utf8").trimEnd().split("\n");
  expect(lines.slice(0, 3)).toEqual([
    "curl https://example.com \\",
    "  -H 'host_fakebox_prod.'",
    "pre mid_val",
  ]);
  expect(payload.locate(1)).toBe("line-1");
  expect(payload.locate(2)).toBe("line-2");
  expect(payload.locate(3)).toBe("line-3");

  const normStart = 3 + BLOCK_SEPARATOR_LINES;
  expect(lines[normStart + 1]).toContain("host_fakebox_prod .");
  expect(payload.locate(normStart + 2)).toBe("line-2");

  const underscoreLineIdx = lines.findIndex((l) => l.includes("host _ fakebox _ prod"));
  expect(underscoreLineIdx).toBeGreaterThan(normStart);
  expect(payload.locate(underscoreLineIdx + 1)).toBe("line-2");

  const nulStrippedIdx = lines.findIndex((l) => l === "premid_val");
  expect(nulStrippedIdx).toBeGreaterThan(underscoreLineIdx);
  expect(payload.locate(nulStrippedIdx + 1)).toBe("line-3");
});

it("normalizeLineForScan 与 normalizeUnderscoreBoundary 正确处理中文、标点与下划线边界", () => {
  expect(normalizeLineForScan("请看 my-host.internal.")).toContain("my-host.internal .");
  expect(normalizeLineForScan("这是abc结束")).toBe("这是 abc 结束");
  expect(normalizeLineForScan("这是sk_live_abc。")).toContain("sk_live_abc");
  expect(normalizeUnderscoreBoundary("host_fakebox_prod.")).toContain("host _ fakebox _ prod .");
});

it("detectBinaryBytes 扫描全量字节（拦住前 8200 字节 ASCII + 后置 NUL 的绕过）", () => {
  const plain = Buffer.from("a".repeat(16_384), "utf8");
  expect(detectBinaryBytes(plain)).toBe(false);

  const lateNul = Buffer.concat([Buffer.from("a".repeat(8_200), "utf8"), Buffer.from([0x00, 0x00])]);
  expect(detectBinaryBytes(lateNul)).toBe(true);
});

it("detectTextEncoding 与 decodeBytesToScanLines 正确解码 UTF-16LE/BE（有/无 BOM、含中文）与伪造 BOM 兜底", () => {
  const utf16LeBom = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from("key=abc\n中文私人词\n", "utf16le"),
  ]);
  expect(detectTextEncoding(utf16LeBom)).toBe("utf16le-bom");
  const leLines = decodeBytesToScanLines(utf16LeBom, "f.txt");
  expect(leLines.some((l) => l.text === "key=abc")).toBe(true);
  expect(leLines.some((l) => l.text === "中文私人词")).toBe(true);

  const utf16BeBody = Buffer.from("key=xyz\n中文测试\n", "utf16le");
  utf16BeBody.swap16();
  const utf16BeBom = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16BeBody]);
  expect(detectTextEncoding(utf16BeBom)).toBe("utf16be-bom");
  const beLines = decodeBytesToScanLines(utf16BeBom, "b.txt");
  expect(beLines.some((l) => l.text === "key=xyz")).toBe(true);
  expect(beLines.some((l) => l.text === "中文测试")).toBe(true);

  const noBomLe = Buffer.from("token=12345678\n", "utf16le");
  expect(detectTextEncoding(noBomLe)).toBe("utf16le-nobom");
  expect(decodeBytesToScanLines(noBomLe, "nb.txt")[0]?.text).toBe("token=12345678");

  const forgedBom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("token=utf8secret\n", "utf8")]);
  const forgedLines = decodeBytesToScanLines(forgedBom, "forged.txt");
  expect(forgedLines.some((l) => l.text.includes("token=utf8secret"))).toBe(true);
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

it("assertReadOnlyGitArgs 仅放行只读 git 子命令，拒绝 push/fetch/pull/clone 与写 config", () => {
  expect(() => {
    assertReadOnlyGitArgs(["--version"]);
  }).not.toThrow();
  expect(() => {
    assertReadOnlyGitArgs(["-c", "core.quotepath=false", "diff", "--cached"]);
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
  expect(classifyProtectedPath("apps/cli/src/release/release-signing.pub.pem")).toEqual({
    kind: "full",
    category: "release_public_key",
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
});
