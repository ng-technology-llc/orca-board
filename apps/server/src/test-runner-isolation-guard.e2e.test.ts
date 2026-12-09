// #216 验收标准第 5 条长期测试（e2e 项目，真实后台进程，不手动设 ORCA_ISOLATED_RUN）：
// 验证测试运行器自动补给子进程的标记，能拦下「HOME 指回系统账号家目录起后台」和「起后台听默认端口 47821」。
import { spawn } from "node:child_process";
import { access, chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_SERVER_PORT } from "@orca-board/host-runtime";
import { afterEach, describe, expect, it } from "vitest";

const SERVER_ENTRY = resolve(dirname(fileURLToPath(import.meta.url)), "index.ts");
const PORT_ZERO_HINT = /(?:\bport\b|ORCA_PORT|端口)[\s=:"'`]*0\b|listen\(\s*0\s*\)/iu;
const PREFIX = "orca-216-e2e-guard-";
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), PREFIX));
  cleanups.push(async () => {
    if (dir.startsWith(`${tmpdir()}${sep}${PREFIX}`)) {
      await rm(dir, { recursive: true, force: true });
    }
  });
  return dir;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return false;
    throw err;
  }
}

async function writeFakeHc(root: string): Promise<string> {
  const target = join(root, "fake-hc");
  await writeFile(target, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await chmod(target, 0o755);
  return target;
}

function runBackendSubprocess(
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly code: number | null; readonly stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env: { ...env },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 8_000,
      killSignal: "SIGKILL",
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.once("error", fail);
    child.once("close", (code) => { done({ code, stderr }); });
  });
}

describe("#216 5 e2e 长期测试：真实后台进程（不手动设标记）拦下默认端口与默认数据目录", () => {
  it("用默认端口 47821 起后台（临时 ORCA_HOME，不手动设标记）：开锁开库前被拦并写明改用端口 0", async () => {
    const root = await makeTempRoot();
    const fakeHc = await writeFakeHc(root);
    const orcaHome = join(root, "iso-home");
    const res = await runBackendSubprocess({
      PATH: process.env["PATH"],
      HOME: join(root, "home"),
      ORCA_HOME: orcaHome,
      ORCA_PORT: String(DEFAULT_SERVER_PORT),
      ORCA_HC_BIN: fakeHc,
    });
    expect(res.code).not.toBe(0);
    expect(res.stderr).toContain(String(DEFAULT_SERVER_PORT));
    expect(res.stderr).toMatch(PORT_ZERO_HINT);
    expect(res.stderr).toContain("verify:real");
    expect(await exists(join(orcaHome, "data"))).toBe(false);
    expect(await exists(join(orcaHome, "state", "server.lock"))).toBe(false);
  });

  it("HOME 指回系统账号家目录起后台（端口 0，不手动设标记）：先探针确认守门生效，再验证开锁开库前被拦", async () => {
    const root = await makeTempRoot();
    const fakeHc = await writeFakeHc(root);
    const probeHome = join(root, "probe-iso");
    const probe = await runBackendSubprocess({
      PATH: process.env["PATH"],
      HOME: join(root, "home"),
      ORCA_HOME: probeHome,
      ORCA_PORT: String(DEFAULT_SERVER_PORT),
      ORCA_HC_BIN: fakeHc,
    });
    if (probe.code === 0 || !probe.stderr.includes("verify:real") || (await exists(join(probeHome, "data")))) {
      throw new Error(`后台自动隔离守门探针未生效，拒绝继续：${probe.stderr}`);
    }

    const res = await runBackendSubprocess({
      PATH: process.env["PATH"],
      HOME: userInfo().homedir,
      ORCA_PORT: "0",
      ORCA_HC_BIN: fakeHc,
    });
    expect(res.code).not.toBe(0);
    expect(res.stderr).toContain("ORCA_HOME");
    expect(res.stderr).toContain("verify:real");
  });
});
