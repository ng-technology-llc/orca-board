import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  ISOLATION_CHECK_NAMES,
  parseJson,
} from "@orca-board/contract";
import react from "@vitejs/plugin-react";
import { chromium, type Browser, type Page } from "playwright-core";
import { build as viteBuild } from "vite";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { HerdrDispatchPort } from "./adapters/herdr-dispatch.ts";
import { fakeHcExecResult } from "./adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort, HerdrMachineView, HerdrTerminal } from "./adapters/herdr-types.ts";
import { CHROMIUM_LAUNCH_ARGS, resolveBoardBrowserExecutable } from "./board-browser-test-fixture.ts";
import { startServer, type RunningServer } from "./index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const BOARD_DIR = resolve(REPO_ROOT, "apps/board");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildMultiFailureProbeJson(failCount: number): string {
  const checks = ISOLATION_CHECK_NAMES.filter((n) => n !== "public_tmp_hygiene").map((name, idx) => ({
    name,
    status: idx < failCount ? "fail" : "pass",
    code: idx < failCount ? "failed_probe" : "blocked",
  }));
  return JSON.stringify({ aiUid: 1099, checks });
}

function createFakeHerdr(params: {
  readonly repoDir: string;
  readonly machines: readonly HerdrMachineView[];
  readonly getProbeJson: () => string;
}): { readonly client: HerdrClientPort; readonly dispatch: HerdrDispatchPort } {
  const terminal: HerdrTerminal = {
    address: "t1",
    name: "claude-mobile",
    labels: {},
    argv: ["claude"],
    cwd: params.repoDir,
    state: "live",
    created_ms: Date.parse("2026-12-07T10:00:00.000Z"),
    title: "",
    turn: 1,
    reported: true,
    status: { state: "done", app: "claude-code", msg: "Ready for input" },
    status_ms: Date.parse("2026-12-07T10:01:00.000Z"),
    foreground: null,
  };
  const client: HerdrClientPort = {
    start: async (handlers) => {
      await handlers.onSnapshot({ source: "initial", seq: 1, terminals: [terminal], machines: params.machines });
    },
    listTerminals: () => Promise.resolve({ terminals: [terminal], hidden_finished: 0, machines: [...params.machines] }),
    listMachines: () => Promise.resolve([...params.machines]),
    execOnMachine: () => Promise.resolve(fakeHcExecResult({ stdout: params.getProbeJson(), ms: 5 })),
    isConnected: () => true,
    close: () => Promise.resolve(),
  };
  const dispatch: HerdrDispatchPort = {
    runTerminal: () => Promise.resolve(terminal),
    sendToTerminal: () => Promise.resolve({ started: true, status: "working", turn: 2 }),
  };
  return { client, dispatch };
}

async function mintOneTimeCode(server: RunningServer): Promise<string> {
  const res = await fetch(`${server.baseUrl}/api/auth/one-time-code`, {
    method: "POST",
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, authorization: `Bearer ${server.ownerToken}` },
  });
  expect(res.status).toBe(200);
  return parseJson(await res.text(), z.object({ code: z.string() })).code;
}

const BannerMetricsSchema = z.object({
  height: z.number(),
  scrollHeight: z.number(),
  clientHeight: z.number(),
  overflowY: z.string(),
});

async function readBannerScrollMetrics(page: Page) {
  const raw: unknown = await page.evaluate(`(() => {
    const el = document.querySelector('[data-testid="isolation-red-banner"]');
    if (!el) return null;
    return {
      height: el.getBoundingClientRect().height,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      overflowY: getComputedStyle(el).overflowY,
    };
  })()`);
  return BannerMetricsSchema.parse(raw);
}

async function verifyMobileViewport(
  page: Page,
  viewport: { readonly width: number; readonly height: number },
): Promise<void> {
  await page.setViewportSize(viewport);
  const banner = page.getByTestId("isolation-red-banner");
  await banner.waitFor({ state: "visible" });
  const bannerText = (await banner.textContent()) ?? "";
  expect(bannerText).toContain("交办人家目录隔离");
  expect(bannerText).toContain("本机回环端口隔离");
  for (const rawId of ISOLATION_CHECK_NAMES) {
    expect(bannerText).not.toContain(rawId);
  }
  const listMetrics = await readBannerScrollMetrics(page);
  expect(listMetrics.height).toBeLessThanOrEqual(125);
  expect(listMetrics.scrollHeight).toBeGreaterThan(listMetrics.clientHeight);
  expect(listMetrics.overflowY).toBe("auto");

  await page.getByRole("button", { name: "打开 claude-mobile 的对话" }).click();
  const detailBannerBox = await banner.boundingBox();
  expect(detailBannerBox).not.toBeNull();
  if (detailBannerBox !== null) expect(detailBannerBox.height).toBeLessThanOrEqual(96);
  const composerBox = await page.getByTestId("composer-textarea").boundingBox();
  expect(composerBox).not.toBeNull();
  if (composerBox !== null) {
    expect(composerBox.y + composerBox.height).toBeLessThanOrEqual(viewport.height + 1);
    expect(composerBox.height).toBeGreaterThanOrEqual(24);
  }
  const mainBox = await page.locator("main.board-main").boundingBox();
  expect(mainBox).not.toBeNull();
  if (mainBox !== null) expect(mainBox.height).toBeGreaterThanOrEqual(320);

  await page.getByTestId("nav-questions-button").click();
  const inboxMainBox = await page.locator("main.board-main").boundingBox();
  expect(inboxMainBox).not.toBeNull();
  if (inboxMainBox !== null) expect(inboxMainBox.height).toBeGreaterThanOrEqual(320);
  await page.getByTestId("nav-questions-button").click();
}

async function startRestartedMultiFailureServer(): Promise<RunningServer> {
  const root = makeTempDir("orca-board-iso-e2e-");
  const fakeOwnerHome = join(root, "owner-home");
  const repoDir = join(root, "demo-repo");
  const orcaHome = join(root, "orca-home");
  const distDir = join(root, "board-dist");
  mkdirSync(fakeOwnerHome, { recursive: true, mode: 0o700 });
  chmodSync(fakeOwnerHome, 0o700);
  const fakeTmpDir = join(root, "fake-tmp");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(fakeTmpDir, { recursive: true, mode: 0o700 });
  await viteBuild({
    root: BOARD_DIR,
    plugins: [react()],
    logLevel: "silent",
    build: { outDir: distDir, emptyOutDir: true },
  });
  const aiMachine: HerdrMachineView = {
    name: "orca-ai", target: "via:sudo -n -u orca-ai env -i sh -c",
    id: "ai-m1", host: hostname(), version: "0.9.0", state: "connected",
  };
  const firstHerdr = createFakeHerdr({ repoDir, machines: [aiMachine], getProbeJson: () => buildMultiFailureProbeJson(10) });
  const srv1 = await startServer({
    configOptions: { homeDir: fakeOwnerHome, env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", HOME: fakeOwnerHome } },
    boardDistDir: distDir, herdrClient: firstHerdr.client, herdrDispatch: firstHerdr.dispatch,
    hostInspectorDeps: { publicTmpDirs: [fakeTmpDir] },
    runOwnerSideTcpProbe: () => Promise.resolve({ blocked: false, code: "connected" }),
  });
  expect(srv1.isolationService.getStatus().state).toBe("unisolated_check_failed");
  await srv1.stop();

  const secondHerdr = createFakeHerdr({ repoDir, machines: [], getProbeJson: () => buildMultiFailureProbeJson(0) });
  return startServer({
    configOptions: { homeDir: fakeOwnerHome, env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", HOME: fakeOwnerHome } },
    boardDistDir: distDir, herdrClient: secondHerdr.client, herdrDispatch: secondHerdr.dispatch,
    hostInspectorDeps: { publicTmpDirs: [fakeTmpDir] },
  });
}

it("persists multi-failure isolation banner across server restart, bounds mobile viewports (390x844 & 375x667) with internal scroll, and clears live via SSE", async () => {
  const srv2 = await startRestartedMultiFailureServer();
  let browser: Browser | null = null;
  try {
    const code = await mintOneTimeCode(srv2);
    const executablePath = resolveBoardBrowserExecutable({ bundledExecutablePath: chromium.executablePath() });
    browser = await chromium.launch({ executablePath, headless: true, args: [...CHROMIUM_LAUNCH_ARGS] });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
    const page = await context.newPage();
    await page.goto(`${srv2.baseUrl}/#code=${encodeURIComponent(code)}`);
    await page.getByTestId("project-list").waitFor({ state: "visible" });

    await verifyMobileViewport(page, { width: 390, height: 844 });
    await verifyMobileViewport(page, { width: 375, height: 667 });

    srv2.boardService.notifyIsolationChanged?.({
      serverTime: new Date().toISOString(),
      state: "isolated",
      aiAccountInstalled: true,
      selfCheckPassed: true,
      bannerRed: false,
      machineCode: "m2",
      machineLabel: "orca-ai",
      checkedAt: new Date().toISOString(),
      failedCheckName: null,
      checks: [{ name: "owner_loopback_port_blocked", status: "pass", code: "blocked" }],
    });
    await page.getByTestId("isolation-red-banner").waitFor({ state: "detached" });
    expect(await page.getByTestId("isolation-red-banner").count()).toBe(0);
  } finally {
    if (browser !== null) await browser.close();
    await srv2.stop();
  }
});
