import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const INSTALL_SCRIPT = resolve(REPO_ROOT, "tools/testing/headless-browser/install-chromium-headless-shell.sh");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function getExpectedShellSubdir(): string {
  if (process.platform === "linux") {
    return process.arch === "arm64"
      ? "chrome-headless-shell-linux-arm64"
      : "chrome-headless-shell-linux64";
  }
  return process.arch === "arm64"
    ? "chrome-headless-shell-mac-arm64"
    : "chrome-headless-shell-mac-x64";
}

async function runInstaller(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly exitCode: number; readonly stderr: string; readonly stdout: string }> {
  try {
    const res = await execFileAsync("bash", [INSTALL_SCRIPT, ...args], {
      env: { ...process.env, ...env },
      timeout: 4_000,
    });
    return { exitCode: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err) {
      const code = typeof err.code === "number" ? err.code : 1;
      const stdout = "stdout" in err && typeof err.stdout === "string" ? err.stdout : "";
      const stderr = "stderr" in err && typeof err.stderr === "string" ? err.stderr : "";
      return { exitCode: code, stdout, stderr };
    }
    throw err;
  }
}

function startFakeZipServer(payload: Buffer): Promise<{ readonly server: Server; readonly baseUrl: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer((...args) => {
      const res = args[1];
      res.writeHead(200, { "content-type": "application/zip" });
      res.end(payload);
    });
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        rejectPromise(new Error("Unexpected server address"));
        return;
      }
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${String(addr.port)}` });
    });
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps pinned chromium-headless-shell revision and version aligned with playwright-core browsers.json", () => {
  const req = createRequire(resolve(REPO_ROOT, "apps/server/package.json"));
  const pwEntry = req.resolve("playwright-core");
  const browsersJsonPath = join(dirname(pwEntry), "browsers.json");
  const browsers = parseJson(
    readFileSync(browsersJsonPath, "utf8"),
    z.object({
      browsers: z.array(
        z.object({
          name: z.string(),
          revision: z.string(),
          browserVersion: z.string().optional(),
        }),
      ),
    }),
  );
  const shellEntry = browsers.browsers.find((b) => b.name === "chromium-headless-shell");
  expect(shellEntry).toBeDefined();
  const scriptText = readFileSync(INSTALL_SCRIPT, "utf8");
  expect(scriptText).toContain(`REVISION=${shellEntry?.revision ?? ""}`);
  expect(scriptText).toContain(`VERSION=${shellEntry?.browserVersion ?? ""}`);
  expect(scriptText).toContain("tree_sum=");
  expect(scriptText).toMatch(/mktemp -d "\$\{cache_root\}\//u);
});

it("rejects tampered download zip, partial cache dir, and tampered cached tree via SHA-256 verification", async () => {
  const cacheDir = makeTempDir("orca-pw-cache-");
  const fake = await startFakeZipServer(Buffer.from("not-a-valid-chromium-archive"));
  try {
    const badDownload = await runInstaller([cacheDir], {
      ORCA_PLAYWRIGHT_DOWNLOAD_BASE_URL: fake.baseUrl,
    });
    expect(badDownload.exitCode).not.toBe(0);
    expect(badDownload.stderr).toMatch(/SHA-256/u);
    expect(existsSync(join(cacheDir, "chromium_headless_shell-1255"))).toBe(false);

    const targetDir = join(cacheDir, "chromium_headless_shell-1255", getExpectedShellSubdir());
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(join(targetDir, "icudtl.dat"), "partial-extract-without-binary");

    const partialDir = await runInstaller([cacheDir], {
      ORCA_PLAYWRIGHT_DOWNLOAD_BASE_URL: fake.baseUrl,
    });
    expect(partialDir.exitCode).not.toBe(0);
    expect(partialDir.stderr).toMatch(/SHA-256.*cached-tree/u);

    const fakeBin = join(targetDir, "chrome-headless-shell");
    writeFileSync(fakeBin, "tampered-binary", { mode: 0o755 });

    const badCache = await runInstaller([cacheDir], {
      ORCA_PLAYWRIGHT_DOWNLOAD_BASE_URL: fake.baseUrl,
    });
    expect(badCache.exitCode).not.toBe(0);
    expect(badCache.stderr).toMatch(/SHA-256.*cached-tree/u);
  } finally {
    await new Promise<void>((resolveClose) => {
      fake.server.close(() => {
        resolveClose();
      });
    });
  }
});
