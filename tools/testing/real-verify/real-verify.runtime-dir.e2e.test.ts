import { spawn } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import {
  XDG_RUNTIME_DIR_ENV,
  deriveRealVerifyRuntimeDir,
} from "@orca-board/host-runtime";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import {
  createSandbox,
  exists,
  runEntry,
  type RunResult,
  type Sandbox,
} from "./real-verify.acceptance.e2e-helper.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const REAL_VERIFY_ENTRY = resolve(REPO_ROOT, "tools", "testing", "real-verify", "real-verify.ts");
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function runEntryUnsettingRuntimeDir(
  sb: Sandbox,
  args: readonly string[],
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<RunResult> {
  return new Promise((done, fail) => {
    const child = spawn("env", ["-u", XDG_RUNTIME_DIR_ENV, process.execPath, REAL_VERIFY_ENTRY, ...args], {
      cwd: REPO_ROOT,
      env: { ...sb.env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const signal = AbortSignal.timeout(15_000);
    const onTimeout = (): void => { timedOut = true; child.kill("SIGKILL"); };
    signal.addEventListener("abort", onTimeout, { once: true });
    child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
    child.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
    child.once("error", (err) => { signal.removeEventListener("abort", onTimeout); fail(err); });
    child.once("close", (code) => { signal.removeEventListener("abort", onTimeout); done({ code, stdout, stderr, timedOut }); });
  });
}

async function writeRuntimeProbeStub(sb: Sandbox): Promise<string> {
  const stubPath = join(sb.root, "rt-stub.mjs");
  await writeFile(
    stubPath,
    'process.stdout.write("RT-PROBE " + JSON.stringify({ xdgRuntimeDir: process.env.XDG_RUNTIME_DIR ?? null }) + "\\n");\n',
    "utf8",
  );
  return stubPath;
}

function parseRuntimeProbe(stdout: string): string | null {
  const line = stdout.split("\n").find((l) => l.startsWith("RT-PROBE "));
  if (line === undefined) return null;
  return parseJson(line.slice("RT-PROBE ".length), z.object({ xdgRuntimeDir: z.string().nullable() })).xdgRuntimeDir;
}

it("creates an owned 0700 runtime dir before launching when XDG_RUNTIME_DIR is unset and deletes it on --clean", async () => {
  const sb = await createSandbox();
  cleanups.push(sb.cleanup);
  const instanceDir = join(sb.verifyRoot, "rt-wire");
  const expectedRuntimeDir = deriveRealVerifyRuntimeDir(instanceDir);
  cleanups.push(async () => { await rm(expectedRuntimeDir, { recursive: true, force: true }); });

  expect(await exists(expectedRuntimeDir)).toBe(false);
  const stubPath = await writeRuntimeProbeStub(sb);
  const serve = await runEntryUnsettingRuntimeDir(sb, ["--instance", "rt-wire", "serve"], { ORCA_SERVER_ENTRY: stubPath });
  expect(serve.code, `${serve.stdout}\n${serve.stderr}`).toBe(0);
  expect(parseRuntimeProbe(serve.stdout)).toBe(expectedRuntimeDir);
  expect(await exists(expectedRuntimeDir)).toBe(true);
  expect(((await stat(expectedRuntimeDir)).mode & 0o777)).toBe(0o700);

  const clean = await runEntryUnsettingRuntimeDir(sb, ["--instance", "rt-wire", "--clean"]);
  expect(clean.code, `${clean.stdout}\n${clean.stderr}`).toBe(0);
  expect(await exists(expectedRuntimeDir)).toBe(false);
});

it("ignores an inherited /tmp/ov-* XDG_RUNTIME_DIR from another instance so --clean never deletes the other instance's dir", async () => {
  const sb = await createSandbox();
  cleanups.push(sb.cleanup);
  const dirA = join(sb.verifyRoot, "inst-a");
  const dirB = join(sb.verifyRoot, "inst-b");
  const rtA = deriveRealVerifyRuntimeDir(dirA);
  const rtB = deriveRealVerifyRuntimeDir(dirB);
  expect(rtA).not.toBe(rtB);
  cleanups.push(async () => {
    await rm(rtA, { recursive: true, force: true });
    await rm(rtB, { recursive: true, force: true });
  });

  await mkdir(rtA, { mode: 0o700 });
  const stubPath = await writeRuntimeProbeStub(sb);
  const serveB = await runEntry(sb, ["--instance", "inst-b", "serve"], {
    ORCA_SERVER_ENTRY: stubPath,
    [XDG_RUNTIME_DIR_ENV]: rtA,
  });
  expect(serveB.code, `${serveB.stdout}\n${serveB.stderr}`).toBe(0);
  expect(parseRuntimeProbe(serveB.stdout)).toBe(rtB);
  expect(await exists(rtB)).toBe(true);

  const cleanB = await runEntry(sb, ["--instance", "inst-b", "--clean"], {
    [XDG_RUNTIME_DIR_ENV]: rtA,
  });
  expect(cleanB.code, `${cleanB.stdout}\n${cleanB.stderr}`).toBe(0);
  expect(await exists(rtB)).toBe(false);
  expect(await exists(rtA)).toBe(true);
});
