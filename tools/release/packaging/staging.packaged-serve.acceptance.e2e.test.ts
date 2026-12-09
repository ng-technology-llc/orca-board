// #229 验收预写：第 3 条（发版包里的布局）。包里冒烟只跑 `orca --version`，碰不到 `orca serve` 往上找后台入口那段；
// 这里用发版打包同一套步骤搭出包里的 app/，配上包里同样的 bin/orca 启动脚本，真起 `orca serve`，后台 /health 要回 200。
// 数据全放临时目录，herdr-core 用替身和单独会话名。
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { afterEach, expect, it } from "vitest";
import { renderOrcaLauncherScript } from "./bundle.ts";
import { prepareStagedReleaseApp } from "./staging.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

async function writeExecutable(path: string, text: string): Promise<string> {
  await writeFile(path, text, { encoding: "utf8", mode: 0o755 });
  await chmod(path, 0o755);
  return path;
}

function writeFakeHc(root: string): Promise<string> {
  return writeExecutable(join(root, "fake-hc"), [
    "#!/usr/bin/env node",
    'import { createInterface } from "node:readline";',
    "const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const { id, method } = JSON.parse(line);",
    "  if (method === 'events.subscribe') reply(id, { seq: 1, terminals: [] });",
    "  else if (method === 'terminal.list') reply(id, { terminals: [], hidden_finished: 0, machines: [] });",
    "  else if (method === 'machine.list') reply(id, { machines: [] });",
    "  else reply(id, {});",
    "});",
    "",
  ].join("\n"));
}

// 包里的样子：<包>/bin/orca（发版打包写的同一份启动脚本）、<包>/bin/node、<包>/app/（发版打包搭的同一份 app）。
async function buildPackageLayout(work: string): Promise<string> {
  const packageDir = join(work, "package");
  const publicKeyPath = join(work, "release-signing.pub.pem");
  await writeFile(publicKeyPath, generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }));
  await prepareStagedReleaseApp({ repoRoot: REPO_ROOT, stagingAppDir: join(packageDir, "app"), publicKeyPath });
  await mkdir(join(packageDir, "bin"), { recursive: true });
  await symlink(process.execPath, join(packageDir, "bin", "node"));
  return writeExecutable(join(packageDir, "bin", "orca"), renderOrcaLauncherScript());
}

function isolatedEnv(root: string, fakeHc: string): Record<string, string> {
  return {
    PATH: process.env["PATH"] ?? "",
    HOME: join(root, "home"),
    XDG_CONFIG_HOME: join(root, "xdg", "config"),
    XDG_DATA_HOME: join(root, "xdg", "data"),
    XDG_STATE_HOME: join(root, "xdg", "state"),
    XDG_RUNTIME_DIR: join(root, "xdg", "run"),
    HC_SESSION: `orca-acceptance-229-${String(process.pid)}`,
    ORCA_LANG: "en",
    ORCA_HOME: join(root, "orca-home"),
    ORCA_PORT: "0",
    ORCA_HC_BIN: fakeHc,
  };
}

function waitForListening(child: ChildProcessByStdio<null, Readable, Readable>): Promise<{ readonly baseUrl: string | null; readonly output: string }> {
  let output = "";
  return new Promise((done) => {
    const onData = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)\//u.exec(output);
      if (match?.[1] !== undefined) done({ baseUrl: match[1], output });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (c: Buffer) => { output += c.toString("utf8"); });
    child.once("exit", (code) => { done({ baseUrl: null, output: `${output}\n[orca exited with ${String(code)}]` }); });
  });
}

it("第 3 条：发版包里的布局上，bin/orca serve 照样找得到并起来后台，/health 返回 200", async () => {
  const work = await mkdtemp(join(tmpdir(), "orca-acceptance-229-serve-"));
  cleanups.push(() => rm(work, { recursive: true, force: true }));
  const orcaBin = await buildPackageLayout(work);
  await mkdir(join(work, "home"), { recursive: true });
  const child = spawn(orcaBin, ["serve"], { env: isolatedEnv(work, await writeFakeHc(work)), stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise((done) => { child.once("exit", done); });
  cleanups.push(async () => {
    child.kill("SIGTERM");
    await exited;
  });
  const listening = await waitForListening(child);
  expect(listening.baseUrl, listening.output).not.toBeNull();
  const health = await fetch(`${listening.baseUrl ?? "http://127.0.0.1:1"}/health`);
  expect(health.status, listening.output).toBe(200);
});
