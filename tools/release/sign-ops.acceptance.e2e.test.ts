// #194 验收预写：第 6 条。发版私钥默认位置。
// 做法：在期望位置先放一个占位文件，再真跑 `node tools/release-sign.ts keygen`（不给 --private-key）：
// 默认位置算对了，命令会因为「私钥文件已存在」拒绝并报出这个路径；算错了就会去要密码，报错里没有这个路径。
// 子进程脱离控制终端运行，读不到密码就退出；HOME / XDG / ORCA_HOME 全在临时目录里，公钥也指到临时目录。
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

const RELEASE_SIGN_SCRIPT = resolve(import.meta.dirname, "..", "release-sign.ts");
const KEY_SUFFIX = "orca-board/release-keys/release-signing.key.pem";
const PLACEHOLDER = "acceptance placeholder, not a key\n";

interface KeyLocationCase {
  readonly name: string;
  readonly env: (root: string) => Readonly<Record<string, string>>;
  readonly expected: (root: string) => string;
}

const KEY_LOCATION_CASES: readonly KeyLocationCase[] = [
  { name: "只设 HOME → ~/.config/orca-board/release-keys/release-signing.key.pem", env: (r) => ({ HOME: `${r}/home` }), expected: (r) => `${r}/home/.config/${KEY_SUFFIX}` },
  { name: "绝对路径的 XDG_CONFIG_HOME → 跟着它", env: (r) => ({ HOME: `${r}/home`, XDG_CONFIG_HOME: `${r}/xdg-config` }), expected: (r) => `${r}/xdg-config/${KEY_SUFFIX}` },
  { name: "相对路径的 XDG_CONFIG_HOME → 当没设", env: (r) => ({ HOME: `${r}/home`, XDG_CONFIG_HOME: "rel-xdg-config" }), expected: (r) => `${r}/home/.config/${KEY_SUFFIX}` },
  { name: "设了 ORCA_HOME → 不变", env: (r) => ({ HOME: `${r}/home`, ORCA_HOME: `${r}/orca-home` }), expected: (r) => `${r}/home/.config/${KEY_SUFFIX}` },
];

const tempRoots: string[] = [];

afterEach(async () => {
  for (const dir of tempRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function runKeygenWithoutTerminal(params: {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly publicKeyPath: string;
}): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [RELEASE_SIGN_SCRIPT, "keygen", "--public-key", params.publicKeyPath], {
      cwd: params.cwd,
      env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", ...params.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      resolvePromise({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    });
  });
}

for (const item of KEY_LOCATION_CASES) {
  it(`第 6 条：发版私钥默认位置，${item.name}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "orca-acceptance-release-key-"));
    tempRoots.push(root);
    await mkdir(join(root, "home"), { recursive: true });
    const expected = item.expected(root);
    await mkdir(dirname(expected), { recursive: true, mode: 0o700 });
    await writeFile(expected, PLACEHOLDER, { encoding: "utf8", mode: 0o600 });

    const res = await runKeygenWithoutTerminal({ cwd: root, env: item.env(root), publicKeyPath: join(root, "release-public.pem") });
    expect(res.code).not.toBe(0);
    expect(res.stderr, "默认私钥位置不是期望位置").toContain(expected);
    expect(await readFile(expected, "utf8")).toBe(PLACEHOLDER);
  });
}
