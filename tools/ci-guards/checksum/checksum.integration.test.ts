import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const VERIFY_SCRIPT = resolve(import.meta.dirname, "verify-sha256.sh");
const INSTALLER_FILES = [
  "tools/install-gitleaks.sh",
  "tools/install-actionlint.sh",
  "tools/testing/headless-browser/install-chromium-headless-shell.sh",
] as const;

const BLOCKED_HASH_CMDS = /^(?:sha\d*|sha\d*sum|shasum.*)$/u;

let sandboxRoot = "";
let baseBinDir = "";
let sampleFile = "";
let sampleSha256 = "";
let runSeq = 0;

function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    return st.isFile() && (st.mode & 0o111) !== 0;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err) return false;
    throw err;
  }
}

function listDirEntries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err) return [];
    throw err;
  }
}

function buildSanitizedBaseBin(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const seen = new Set<string>();
  for (const pathDir of (process.env["PATH"] ?? "").split(delimiter)) {
    if (pathDir.length === 0) continue;
    for (const name of listDirEntries(pathDir)) {
      if (seen.has(name) || BLOCKED_HASH_CMDS.test(name)) continue;
      const full = join(pathDir, name);
      if (!isExecutableFile(full)) continue;
      seen.add(name);
      symlinkSync(full, join(dir, name));
    }
  }
}

function shQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function writeFakeHashTool(binDir: string, tool: "sha256sum" | "shasum", permissiveMalformed: boolean): void {
  const scriptPath = join(binDir, tool);
  const body = `#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const check = args.includes("-c") || args.includes("--check");
if (!check) process.exit(2);
const lines = readFileSync(0, "utf8").split(/\\r?\\n/).filter((l) => l.length > 0);
let formatted = 0;
let bad = 0;
for (const line of lines) {
  const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
  if (m === null) {
    process.stderr.write(${JSON.stringify(tool)} + ": WARNING: 1 line is improperly formatted\\n");
    continue;
  }
  formatted++;
  const actual = createHash("sha256").update(readFileSync(m[2])).digest("hex");
  if (actual !== m[1].toLowerCase()) bad++;
}
if (formatted === 0 && !${permissiveMalformed ? "true" : "false"}) process.exit(1);
process.exit(bad > 0 ? 1 : 0);
`;
  const scriptJs = join(binDir, `${tool}.mjs`);
  writeFileSync(scriptJs, body, "utf8");
  writeFileSync(scriptPath, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(scriptJs)} "$@"\n`, "utf8");
  chmodSync(scriptPath, 0o755);
}

function spawnBash(
  command: string,
  args: readonly string[],
  pathValue: string,
  cwd: string,
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn("bash", ["-c", command, "_", ...args], {
      cwd,
      env: { ...process.env, PATH: pathValue },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", rejectRun);
    child.on("close", (code) => {
      resolveRun({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

async function runVerify(params: {
  readonly expected: string;
  readonly target: string;
  readonly label?: string;
  readonly tools?: readonly ("sha256sum" | "shasum")[];
  readonly permissiveMalformed?: boolean;
  readonly sourcePath?: string;
}): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  runSeq += 1;
  const dir = join(sandboxRoot, `run-${String(runSeq)}`);
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  for (const tool of params.tools ?? ["sha256sum"]) {
    writeFakeHashTool(bin, tool, params.permissiveMalformed ?? false);
  }
  const sourceTarget = params.sourcePath ?? VERIFY_SCRIPT;
  const cmd = `set -euo pipefail; source ${shQuote(sourceTarget)}; verify_sha256 "$1" "$2" "$3"`;
  return spawnBash(
    cmd,
    [params.expected, params.target, params.label ?? "test-artifact"],
    [bin, baseBinDir].join(delimiter),
    dir,
  );
}

beforeAll(() => {
  sandboxRoot = mkdtempSync(join(tmpdir(), "orca-494-checksum-"));
  baseBinDir = join(sandboxRoot, "base-bin");
  buildSanitizedBaseBin(baseBinDir);
  sampleFile = join(sandboxRoot, "sample.bin");
  const payload = Buffer.from("orca-board-checksum-payload\n", "utf8");
  writeFileSync(sampleFile, payload);
  sampleSha256 = createHash("sha256").update(payload).digest("hex");
});

afterAll(() => {
  if (sandboxRoot.length > 0) {
    rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

it("分别只有 sha256sum、只有 shasum、或两者都有时，合法 64 位校验和均可通过（含大小写）", async () => {
  for (const tools of [["sha256sum"], ["shasum"], ["sha256sum", "shasum"]] as const) {
    const lower = await runVerify({ expected: sampleSha256, target: sampleFile, tools });
    expect(lower.code, lower.stderr).toBe(0);
    const upper = await runVerify({ expected: sampleSha256.toUpperCase(), target: sampleFile, tools });
    expect(upper.code, upper.stderr).toBe(0);
  }
});

it("复现 macOS /sbin/sha256sum 行为：即使 sha256sum 对格式错误校验行仍退出 0，非 64 位十六进制也必须拦截", async () => {
  const malformedInputs = [
    "",
    "bad",
    sampleSha256.slice(0, 63),
    `${sampleSha256}0`,
    "g".repeat(64),
    `${sampleSha256.slice(0, 63)}\n`,
    `${sampleSha256.slice(0, 63)} `,
  ];
  for (const badExpected of malformedInputs) {
    const res = await runVerify({
      expected: badExpected,
      target: sampleFile,
      tools: ["sha256sum"],
      permissiveMalformed: true,
      label: "malformed-check",
    });
    expect(res.code, `expected=${JSON.stringify(badExpected)} stderr=${res.stderr}`).not.toBe(0);
    expect(res.stderr).toContain("SHA-256");
  }
});

it("校验和不匹配、文件不存在或无任何校验工具时均返回非 0 并写 stderr", async () => {
  const mismatch = await runVerify({
    expected: "0".repeat(64),
    target: sampleFile,
    tools: ["shasum"],
    label: "mismatch",
  });
  expect(mismatch.code).not.toBe(0);
  expect(mismatch.stderr).toContain("SHA-256");

  const missingFile = await runVerify({
    expected: sampleSha256,
    target: join(sandboxRoot, "nonexistent.bin"),
    tools: ["sha256sum"],
    label: "missing",
  });
  expect(missingFile.code).not.toBe(0);
  expect(missingFile.stderr).toContain("SHA-256");

  const noTools = await runVerify({
    expected: sampleSha256,
    target: sampleFile,
    tools: [],
  });
  expect(noTools.code).not.toBe(0);
  expect(noTools.stderr).toContain("sha256sum");
});

it("经由符号链接目录调用 install-gitleaks.sh 所在路径树时仍可找到共用校验脚本", async () => {
  const linkDir = join(sandboxRoot, "repo-link");
  symlinkSync(REPO_ROOT, linkDir);
  const linkedVerify = join(linkDir, "tools/ci-guards/checksum/verify-sha256.sh");
  const res = await runVerify({
    expected: sampleSha256,
    target: sampleFile,
    sourcePath: linkedVerify,
  });
  expect(res.code, res.stderr).toBe(0);
});

it("三个安装脚本统一复用 verify-sha256.sh，不再各自复制 verify_sha256()", () => {
  for (const relPath of INSTALLER_FILES) {
    const text = readFileSync(join(REPO_ROOT, relPath), "utf8");
    expect(text, `${relPath} 应引用 verify-sha256.sh`).toContain("ci-guards/checksum/verify-sha256.sh");
    expect(text, `${relPath} 不应保留重复的 verify_sha256() 定义`).not.toMatch(/^verify_sha256\(\)/mu);
  }
});
