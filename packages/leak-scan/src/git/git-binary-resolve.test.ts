import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  MAX_SHIM_SCRIPT_BYTES,
  isShimScriptFileSync,
  resolveNonShimGitBinary,
} from "./git-binary-resolve.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "orca-git-binary-resolve-unit-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

async function writeExecutable(filePath: string, content: string | Buffer): Promise<void> {
  await writeFile(filePath, content);
  await chmod(filePath, 0o755);
}

function buildFakeBinary(size: number, trailingText = ""): Buffer {
  const buf = Buffer.alloc(size, 0x00);
  buf[0] = 0x7f;
  buf[1] = 0x45; // 'E'
  buf[2] = 0x4c; // 'L'
  buf[3] = 0x46; // 'F'
  if (trailingText.length > 0) {
    const tail = Buffer.from(trailingText, "utf8");
    tail.copy(buf, size - tail.length);
  }
  return buf;
}

it("多块读取（> 64 KiB）时仍能认出文件末尾的替身标记并跳过", async () => {
  const shimDir = join(tempDir, "shim");
  const realDir = join(tempDir, "real");
  await mkdir(shimDir);
  await mkdir(realDir);

  const shimPath = join(shimDir, "git");
  const realPath = join(realDir, "git");
  const body = `#!/bin/bash\n${"#".repeat(150 * 1024)}\nexec node /opt/shims/check-git-push.mjs "$@"\n`;
  await writeExecutable(shimPath, body);
  await writeExecutable(realPath, buildFakeBinary(16));

  expect(isShimScriptFileSync(shimPath, ["check-git-push.mjs"])).toBe(true);
  expect(resolveNonShimGitBinary("git", { PATH: [shimDir, realDir].join(delimiter) })).toBe(realPath);
});

it("超过 MAX_SHIM_SCRIPT_BYTES 上限的 #! 脚本按 fail-closed 当成替身跳过", async () => {
  const hugeScriptDir = join(tempDir, "huge-script");
  const realDir = join(tempDir, "real");
  await mkdir(hugeScriptDir);
  await mkdir(realDir);

  const hugeScript = join(hugeScriptDir, "git");
  const realPath = join(realDir, "git");
  const header = "#!/bin/sh\n";
  const oversized = Buffer.alloc(MAX_SHIM_SCRIPT_BYTES + 1, 0x23);
  oversized.write(header, 0, "utf8");
  await writeExecutable(hugeScript, oversized);
  await writeExecutable(realPath, buildFakeBinary(16));

  expect(isShimScriptFileSync(hugeScript, ["check-git-push.mjs"])).toBe(true);
  expect(resolveNonShimGitBinary("git", { PATH: [hugeScriptDir, realDir].join(delimiter) })).toBe(realPath);
});

it("恰好等于 MAX_SHIM_SCRIPT_BYTES 且无标记的普通 #! 脚本仍认成真程序", async () => {
  const scriptDir = join(tempDir, "exact-limit");
  const realDir = join(tempDir, "real");
  await mkdir(scriptDir);
  await mkdir(realDir);

  const exactScript = join(scriptDir, "git");
  const realPath = join(realDir, "git");
  const header = "#!/bin/sh\n";
  const exactBuf = Buffer.alloc(MAX_SHIM_SCRIPT_BYTES, 0x23);
  exactBuf.write(header, 0, "utf8");
  await writeExecutable(exactScript, exactBuf);
  await writeExecutable(realPath, buildFakeBinary(16));

  expect(isShimScriptFileSync(exactScript, ["check-git-push.mjs"])).toBe(false);
  expect(resolveNonShimGitBinary("git", { PATH: [scriptDir, realDir].join(delimiter) })).toBe(exactScript);
});

it("大于 MAX_SHIM_SCRIPT_BYTES 的非 #! 二进制只读前 2 字节即放行，不受脚本上限影响", async () => {
  const realDir = join(tempDir, "real-large-bin");
  await mkdir(realDir);

  const largeBin = join(realDir, "git");
  await writeExecutable(largeBin, buildFakeBinary(MAX_SHIM_SCRIPT_BYTES + 1024, "check-git-push.mjs"));

  expect(isShimScriptFileSync(largeBin, ["check-git-push.mjs"])).toBe(false);
  expect(resolveNonShimGitBinary("git", { PATH: realDir })).toBe(largeBin);
});

it("指向替身启动文件的软链也会被跳过，空文件不被误当替身", async () => {
  const targetDir = join(tempDir, "target");
  const linkDir = join(tempDir, "link");
  const realDir = join(tempDir, "real");
  await mkdir(targetDir);
  await mkdir(linkDir);
  await mkdir(realDir);

  const targetShim = join(targetDir, "git-launcher");
  const linkShim = join(linkDir, "git");
  const emptyBin = join(realDir, "git");
  await writeExecutable(targetShim, `#!/bin/bash\n${"#".repeat(8192)}\nORCA_BOARD_SHIM_DIGEST='x'\n`);
  await symlink(targetShim, linkShim);
  await writeExecutable(emptyBin, "");

  expect(isShimScriptFileSync(linkShim, ["ORCA_BOARD_SHIM_DIGEST"])).toBe(true);
  expect(isShimScriptFileSync(emptyBin, ["ORCA_BOARD_SHIM_DIGEST"])).toBe(false);
  expect(isShimScriptFileSync(targetDir, ["ORCA_BOARD_SHIM_DIGEST"])).toBe(true);
  expect(resolveNonShimGitBinary("git", { PATH: [linkDir, realDir].join(delimiter) })).toBe(emptyBin);
});
