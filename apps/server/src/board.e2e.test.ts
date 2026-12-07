import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, parseJson } from "@orca-board/contract";
import react from "@vitejs/plugin-react";
import { chromium, type Browser, type Page } from "playwright-core";
import { build as viteBuild } from "vite";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { startServer, type RunningServer } from "./index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const BOARD_DIR = resolve(REPO_ROOT, "apps/board");
const DEFAULT_BOARD_DIST = resolve(BOARD_DIR, "dist");
const tempDirs: string[] = [];
let removeDefaultDistAfterTest = false;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function findPlaywrightCachedBinary(
  prefix: string,
  candidates: readonly (readonly string[])[],
): string | null {
  const cacheDir = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cacheDir)) return null;
  const entries = readdirSync(cacheDir)
    .filter((name) => name.startsWith(prefix))
    .sort()
    .reverse();
  for (const entry of entries) {
    for (const relParts of candidates) {
      const candidate = join(cacheDir, entry, ...relParts);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const SYSTEM_CHROMIUM_CANDIDATES: readonly string[] = [
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

const CHROMIUM_LAUNCH_ARGS: readonly string[] = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-gpu",
  "--disable-software-rasterizer",
  "--no-proxy-server",
];

function resolveChromiumExecutable(): string {
  const envPath = process.env["ORCA_PLAYWRIGHT_EXECUTABLE_PATH"]?.trim();
  if (envPath !== undefined && envPath.length > 0 && existsSync(envPath)) return envPath;
  const headlessShell = findPlaywrightCachedBinary("chromium_headless_shell-", [
    ["chrome-headless-shell-linux64", "chrome-headless-shell"],
    ["chrome-headless-shell-mac-arm64", "chrome-headless-shell"],
    ["chrome-headless-shell-mac-x64", "chrome-headless-shell"],
    ["chrome-linux", "headless_shell"],
  ]);
  if (headlessShell !== null) return headlessShell;
  const bundled = chromium.executablePath();
  if (existsSync(bundled)) return bundled;
  const cached = findPlaywrightCachedBinary("chromium-", [
    ["chrome-linux64", "chrome"],
    ["chrome-linux", "chrome"],
  ]);
  if (cached !== null) return cached;
  for (const candidate of SYSTEM_CHROMIUM_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("No Chromium/Chrome executable found for Playwright e2e test");
}

function buildFakeTerminals(alphaDir: string, zebraDir: string) {
  return [
    {
      address: "t1",
      name: "claude-reply",
      labels: {},
      argv: ["claude"],
      cwd: alphaDir,
      state: "live",
      created_ms: Date.parse("2026-12-06T10:00:00.000Z"),
      title: "",
      turn: 1,
      reported: true,
      status: { state: "done", app: "claude-code", msg: "Patch ready for review" },
      status_ms: Date.parse("2026-12-06T10:05:00.000Z"),
      foreground: null,
    },
    {
      address: "t2",
      name: "agy-wait",
      labels: {},
      argv: ["agy"],
      cwd: zebraDir,
      state: "live",
      created_ms: Date.parse("2026-12-06T10:01:00.000Z"),
      title: "",
      turn: 1,
      reported: true,
      status: { state: "blocked", kind: "permission", app: "antigravity", msg: "Approve test run" },
      status_ms: Date.parse("2026-12-06T10:02:00.000Z"),
      foreground: null,
    },
  ];
}

function writeFakeHcScript(params: {
  readonly dir: string;
  readonly alphaDir: string;
  readonly zebraDir: string;
  readonly sessionDumpFile: string;
  readonly pidFile: string;
}): string {
  const binPath = join(params.dir, "fake-hc");
  const terminals = buildFakeTerminals(params.alphaDir, params.zebraDir);
  const script = [
    "#!/usr/bin/env node",
    'import { writeFileSync } from "node:fs";',
    'import { createInterface } from "node:readline";',
    `writeFileSync(${JSON.stringify(params.sessionDumpFile)}, process.env.HC_SESSION ?? "", "utf8");`,
    `const terminals = ${JSON.stringify(terminals)};`,
    "let subscribed = false;",
    "const rl = createInterface({ input: process.stdin });",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const { id, method } = JSON.parse(line);",
    "  if (method === 'events.subscribe') {",
    "    subscribed = true;",
    `    writeFileSync(${JSON.stringify(params.pidFile)}, String(process.pid), "utf8");`,
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { seq: 1, terminals } }) + '\\n');",
    "  } else if (method === 'terminal.list') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { terminals, hidden_finished: 0, machines: [] } }) + '\\n');",
    "  } else if (method === 'machine.list') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { machines: [] } }) + '\\n');",
    "  }",
    "});",
    "process.on('SIGUSR1', () => {",
    "  if (!subscribed) return;",
    "  const notification = { jsonrpc: '2.0', method: 'event', params: { seq: 2, type: 'status', terminal: 't2', data: { status: { state: 'working', app: 'antigravity', msg: 'Live streaming update' }, reported: true, status_ms: Date.now() } } };",
    "  process.stdout.write(JSON.stringify(notification) + '\\n');",
    "});",
  ].join("\n");
  writeFileSync(binPath, `${script}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(binPath, 0o755);
  return binPath;
}

async function mintOneTimeCode(server: RunningServer): Promise<string> {
  const res = await fetch(`${server.baseUrl}/api/auth/one-time-code`, {
    method: "POST",
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      authorization: `Bearer ${server.ownerToken}`,
    },
  });
  expect(res.status).toBe(200);
  return parseJson(await res.text(), z.object({ code: z.string() })).code;
}

interface StepTimer {
  readonly mark: (step: string, detail?: string) => void;
}

function createStepTimer(): StepTimer {
  const startedAt = performance.now();
  let lastAt = startedAt;
  return {
    mark(step: string, detail?: string): void {
      const now = performance.now();
      const totalMs = Math.round(now - startedAt);
      const deltaMs = Math.round(now - lastAt);
      lastAt = now;
      const suffix = detail !== undefined ? ` ${detail}` : "";
      process.stdout.write(
        `[board.e2e] ${step} +${String(totalMs)}ms (${String(deltaMs)}ms)${suffix}\n`,
      );
    },
  };
}

async function setupE2eServer(timer: StepTimer) {
  const rootDir = makeTempDir("orca-board-e2e-");
  const orcaHome = join(rootDir, "orca-home");
  const alphaDir = join(rootDir, "alpha-repo");
  const zebraDir = join(rootDir, "zebra-repo");
  mkdirSync(alphaDir, { recursive: true });
  mkdirSync(zebraDir, { recursive: true });
  const sessionDumpFile = join(rootDir, "hc-session.txt");
  const pidFile = join(rootDir, "hc-events.pid");
  const fakeHc = writeFakeHcScript({ dir: rootDir, alphaDir, zebraDir, sessionDumpFile, pidFile });
  removeDefaultDistAfterTest = !existsSync(DEFAULT_BOARD_DIST);
  await viteBuild({
    root: BOARD_DIR,
    plugins: [react()],
    logLevel: "silent",
    build: { outDir: DEFAULT_BOARD_DIST, emptyOutDir: true },
  });
  timer.mark("vite_build");
  // Intentionally omit boardDistDir and ORCA_BOARD_DIST_DIR to verify default fallback (review #3)
  const server = await startServer({
    configOptions: {
      env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", ORCA_HC_BIN: fakeHc, HC_SESSION: "isolated-board-e2e-57" },
    },
  });
  timer.mark("start_server");
  return { server, sessionDumpFile, pidFile };
}

function attachNetworkTimingListeners(page: Page, timer: StepTimer): void {
  page.on("response", (response) => {
    const pathname = new URL(response.url()).pathname;
    if (pathname.endsWith("/api/auth/exchange")) {
      timer.mark("exchange_code", `status=${String(response.status())}`);
    } else if (pathname.endsWith("/api/events")) {
      timer.mark("sse_response", `status=${String(response.status())}`);
    }
  });
}

async function verifyBoardInteractions(
  page: Page,
  baseUrl: string,
  code: string,
  pidFile: string,
  timer: StepTimer,
): Promise<void> {
  attachNetworkTimingListeners(page, timer);
  await page.goto(`${baseUrl}/#code=${encodeURIComponent(code)}`);
  timer.mark("page_goto");
  await page.getByTestId("project-list").waitFor({ state: "visible" });
  expect(page.url()).toBe(`${baseUrl}/`);
  const headings = await page.locator("h2.project-name").allTextContents();
  expect(headings).toEqual(["zebra-repo", "alpha-repo"]);
  expect(await page.getByText("等你 · 要批准").isVisible()).toBe(true);
  expect(await page.getByText("有新回复").isVisible()).toBe(true);
  timer.mark("first_screen");

  // Verify narrow desktop split-screen (800px) does not clip the rightmost action hint (review #6)
  await page.setViewportSize({ width: 800, height: 800 });
  const hintBox = await page.locator(".agent-read-hint").boundingBox();
  const sectionBox = await page.locator("section.project-section").nth(1).boundingBox();
  expect(hintBox).not.toBeNull();
  expect(sectionBox).not.toBeNull();
  if (hintBox !== null && sectionBox !== null) {
    expect(hintBox.x + hintBox.width).toBeLessThanOrEqual(sectionBox.x + sectionBox.width + 1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  timer.mark("viewport_check");

  await page.getByRole("button", { name: "将 claude-reply 标为看过" }).click();
  await page.getByText("空着").waitFor({ state: "visible" });
  timer.mark("mark_read");

  await page.getByTestId("locale-toggle").click();
  await page.getByText("Waiting · Approval").waitFor({ state: "visible" });
  await page.getByText("Idle").waitFor({ state: "visible" });
  timer.mark("locale_switch");

  await page.reload();
  timer.mark("page_reload");
  await page.getByTestId("project-list").waitFor({ state: "visible" });
  await page.getByText("Waiting · Approval").waitFor({ state: "visible" });
  timer.mark("reload_screen");

  const eventsPid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
  process.kill(eventsPid, "SIGUSR1");
  await page.getByText("Live streaming update").waitFor({ state: "visible" });
  await page.getByText("Working").waitFor({ state: "visible" });
  timer.mark("live_sse_update");
}

afterEach(() => {
  if (removeDefaultDistAfterTest) {
    rmSync(DEFAULT_BOARD_DIST, { recursive: true, force: true });
    removeDefaultDistAfterTest = false;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("completes one-time-code login, renders sorted projects, marks read, switches locale, and receives live SSE updates", async () => {
  const timer = createStepTimer();
  const { server, sessionDumpFile, pidFile } = await setupE2eServer(timer);
  let browser: Browser | null = null;
  try {
    expect(readFileSync(sessionDumpFile, "utf8")).toBe("isolated-board-e2e-57");
    const code = await mintOneTimeCode(server);
    timer.mark("mint_code");
    const executablePath = resolveChromiumExecutable();
    browser = await chromium.launch({ executablePath, headless: true, args: [...CHROMIUM_LAUNCH_ARGS] });
    timer.mark("browser_launch", `bin=${basename(executablePath)}`);
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: "zh-CN",
    });
    const page = await context.newPage();
    timer.mark("new_page");
    await verifyBoardInteractions(page, server.baseUrl, code, pidFile, timer);
  } finally {
    if (browser !== null) {
      await browser.close();
      timer.mark("browser_close");
    }
    await server.stop();
    timer.mark("server_stop");
  }
});
