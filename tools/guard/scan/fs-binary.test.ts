import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MAX_SHIM_SCRIPT_BYTES } from "@orca-board/leak-scan";
import { findRealBinary, verifyExplicitRealBinary } from "./fs-binary.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "orca-fs-binary-unit-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

async function writeExecutable(filePath: string, content: string | Buffer): Promise<void> {
  await writeFile(filePath, content);
  await chmod(filePath, 0o755);
}

function buildFakeBinary(size: number): Buffer {
  const buf = Buffer.alloc(size, 0x00);
  buf[0] = 0x7f;
  buf[1] = 0x45;
  buf[2] = 0x4c;
  buf[3] = 0x46;
  return buf;
}

it("verifyExplicitRealBinary 拒绝标记在第 4096 字节之后的替身启动文件", async () => {
  const launcher = join(tempDir, "git");
  const content = `#!/bin/bash\n${"#".repeat(8192)}\nexec /usr/bin/node /opt/shims/check-git-push.mjs "$@"\n`;
  await writeExecutable(launcher, content);

  const ok = await verifyExplicitRealBinary({
    candidatePath: launcher,
    env: {},
    shimEnvVar: "ORCA_BOARD_GIT_SHIM",
    selfPaths: [],
    wrapperMarkers: ["check-git-push.mjs"],
  });
  expect(ok).toBe(false);
});

it("超过 MAX_SHIM_SCRIPT_BYTES 的 #! 脚本被 findRealBinary 跳过并被 verifyExplicitRealBinary 拒绝", async () => {
  const hugeDir = join(tempDir, "huge");
  const realDir = join(tempDir, "real");
  await mkdir(hugeDir);
  await mkdir(realDir);

  const hugeScript = join(hugeDir, "git");
  const realBin = join(realDir, "git");
  const buf = Buffer.alloc(MAX_SHIM_SCRIPT_BYTES + 1, 0x23);
  buf.write("#!/bin/sh\n", 0, "utf8");
  await writeExecutable(hugeScript, buf);
  await writeExecutable(realBin, buildFakeBinary(32));

  expect(
    await verifyExplicitRealBinary({
      candidatePath: hugeScript,
      env: {},
      shimEnvVar: "ORCA_BOARD_GIT_SHIM",
      selfPaths: [],
      wrapperMarkers: ["check-git-push.mjs"],
    }),
  ).toBe(false);

  expect(
    await findRealBinary({
      binaryName: "git",
      env: { PATH: [hugeDir, realDir].join(delimiter) },
      shimEnvVar: "ORCA_BOARD_GIT_SHIM",
      realEnvVar: "ORCA_BOARD_REAL_GIT",
      selfPaths: [],
      wrapperMarkers: ["check-git-push.mjs"],
    }),
  ).toBe(realBin);
});

it("大于 MAX_SHIM_SCRIPT_BYTES 的非 #! 二进制仍被 verifyExplicitRealBinary 与 findRealBinary 放行", async () => {
  const realDir = join(tempDir, "real-large");
  await mkdir(realDir);

  const largeBin = join(realDir, "gh");
  await writeExecutable(largeBin, buildFakeBinary(MAX_SHIM_SCRIPT_BYTES + 1024));

  expect(
    await verifyExplicitRealBinary({
      candidatePath: largeBin,
      env: {},
      shimEnvVar: "ORCA_BOARD_GH_SHIM",
      selfPaths: [],
      wrapperMarkers: ["check-outbound-github.mjs"],
    }),
  ).toBe(true);

  expect(
    await findRealBinary({
      binaryName: "gh",
      env: { PATH: realDir },
      shimEnvVar: "ORCA_BOARD_GH_SHIM",
      realEnvVar: "ORCA_BOARD_REAL_GH",
      selfPaths: [],
      wrapperMarkers: ["check-outbound-github.mjs"],
    }),
  ).toBe(largeBin);
});
