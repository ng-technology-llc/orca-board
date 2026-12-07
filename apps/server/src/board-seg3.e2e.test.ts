import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, parseJson } from "@orca-board/contract";
import react from "@vitejs/plugin-react";
import { chromium, type Browser, type Page } from "playwright-core";
import { build as viteBuild } from "vite";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { CHROMIUM_LAUNCH_ARGS, resolveBoardBrowserExecutable } from "./board-browser-test-fixture.ts";
import { createSeg3E2eFixture } from "./board-seg3-test-fixture.ts";
import { startServer, type RunningServer } from "./index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const BOARD_DIR = resolve(REPO_ROOT, "apps/board");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

async function verifyPlainTerminalFlow(page: Page): Promise<void> {
  const toggle = page.locator('[data-testid^="plain-terminals-toggle-"]').first();
  await toggle.waitFor({ state: "visible" });
  expect(await toggle.getAttribute("aria-expanded")).toBe("false");
  await toggle.click();
  await page.getByRole("button", { name: "查看终端 dev-shell 的画面" }).click();
  await page.getByTestId("terminal-screen-content").waitFor({ state: "visible" });
  expect(await page.getByTestId("terminal-screen-content").textContent()).toContain("PLAIN_TERMINAL_SCREEN_OK");
  await page.getByTestId("detail-back-button").click();
}

const ScrollMetricsSchema = z.object({
  scrollHeight: z.number(),
  scrollTop: z.number(),
});

async function verifyChatBlocksAndScrollPreservation(page: Page): Promise<void> {
  await page.getByTestId("agent-open-m1:t1").click();
  await page.getByText("Ready for review").waitFor({ state: "visible" });
  expect(await page.getByText("Internal reasoning hidden by default").count()).toBe(0);

  await page.locator('[data-testid^="thinking-toggle-"]').first().click();
  await page.getByText("Internal reasoning hidden by default").waitFor({ state: "visible" });

  await page.locator('[data-testid^="tool-toggle-"]').first().click();
  await page.getByTestId("file-diff-view").waitFor({ state: "visible" });
  expect(await page.getByTestId("file-diff-view").textContent()).toContain("-const oldVal = 1;");
  expect(await page.getByTestId("file-diff-view").textContent()).toContain("+const newVal = 2;");
  await page.getByTestId("load-full-output-button").click();
  await page.getByTestId("loaded-full-output").waitFor({ state: "visible" });
  expect(await page.getByTestId("loaded-full-output").textContent()).toContain("LONG_TOOL_TAIL_MARKER");

  // Scroll near top and load earlier page; verify scrollTop shifts by added height without jumping to 0
  const scrollMetricsBefore = ScrollMetricsSchema.parse(
    await page.getByTestId("conversation-scroll").evaluate((rawEl: unknown) => {
      const el = rawEl;
      if (typeof el === "object" && el !== null && "scrollTop" in el && "scrollHeight" in el) {
        Object.assign(el, { scrollTop: 120 });
        return { scrollHeight: Number(el.scrollHeight), scrollTop: Number(el.scrollTop) };
      }
      return { scrollHeight: 0, scrollTop: 0 };
    }),
  );
  await page.getByTestId("load-older-button").click();
  await page.getByText("History message #1", { exact: true }).waitFor({ state: "visible" });
  const scrollMetricsAfter = ScrollMetricsSchema.parse(
    await page.getByTestId("conversation-scroll").evaluate((rawEl: unknown) => {
      if (typeof rawEl === "object" && rawEl !== null && "scrollTop" in rawEl && "scrollHeight" in rawEl) {
        return { scrollHeight: Number(rawEl.scrollHeight), scrollTop: Number(rawEl.scrollTop) };
      }
      return { scrollHeight: 0, scrollTop: 0 };
    }),
  );
  expect(scrollMetricsAfter.scrollHeight).toBeGreaterThan(scrollMetricsBefore.scrollHeight);
  expect(scrollMetricsAfter.scrollTop).toBeGreaterThan(scrollMetricsBefore.scrollTop);
}

async function verifySendImageDeliveryAndInterrupt(page: Page): Promise<void> {
  await page.getByTestId("composer-image-input").setInputFiles({
    name: "preview.png",
    mimeType: "image/png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  });
  await page.getByTestId("composer-image-strip").waitFor({ state: "visible" });
  await page.getByTestId("composer-textarea").fill("Hello live agent");
  await page.getByTestId("composer-send-button").click();
  await page.getByText("它读到了").waitFor({ state: "visible" });

  await page.getByTestId("composer-textarea").fill("Queued follow-up");
  await page.getByTestId("composer-send-button").click();
  await page.getByText("排队中").waitFor({ state: "visible" });

  await page.getByTestId("stop-agent-button").click();
  await page.getByTestId("stop-confirm-dialog").waitFor({ state: "visible" });
  await page.getByTestId("stop-confirm-button").click();
  await page.getByTestId("stop-outcome").waitFor({ state: "visible" });
}

async function readHtmlOverflow(page: Page): Promise<number> {
  return z.number().parse(
    await page.locator("html").evaluate((rawEl: unknown) => {
      if (typeof rawEl === "object" && rawEl !== null && "scrollWidth" in rawEl && "clientWidth" in rawEl) {
        return Number(rawEl.scrollWidth) - Number(rawEl.clientWidth);
      }
      return 9999;
    }),
  );
}

async function verifyLocksAndMobileResponsive(page: Page): Promise<void> {
  await page.getByTestId("agent-open-m1:t2").click();
  await page.getByTestId("composer-lock-banner").waitFor({ state: "visible" });
  expect(await page.getByTestId("composer-lock-banner").textContent()).toContain("等你批准");

  await page.getByTestId("agent-open-m1:t3").click();
  await page.getByTestId("composer-lock-banner").waitFor({ state: "visible" });
  expect(await page.getByTestId("composer-lock-banner").textContent()).toContain("不报状态");

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await readHtmlOverflow(page)).toBeLessThanOrEqual(1);

  await page.getByTestId("detail-back-button").click();
  await page.getByTestId("project-list").waitFor({ state: "visible" });
  expect(await readHtmlOverflow(page)).toBeLessThanOrEqual(1);

  await page.getByTestId("locale-toggle").click();
  await page.getByText("Waiting · Approval").waitFor({ state: "visible" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("verifies Segment 3 chat, diff, scroll anchoring, image send, delivery states, stop confirm, plain terminals, and mobile viewport", async () => {
  const rootDir = makeTempDir("orca-board-seg3-e2e-");
  const distDir = join(rootDir, "board-dist");
  const fixture = createSeg3E2eFixture(rootDir);
  await viteBuild({
    root: BOARD_DIR,
    plugins: [react()],
    logLevel: "silent",
    build: { outDir: distDir, emptyOutDir: true },
  });

  const server = await startServer({
    boardDistDir: distDir,
    configOptions: {
      env: {
        ORCA_HOME: fixture.orcaHome,
        ORCA_PORT: "0",
        ORCA_HC_BIN: fixture.fakeHcBin,
        HC_SESSION: "isolated-board-seg3-e2e-82",
        XDG_RUNTIME_DIR: join(rootDir, "xdg-rt"),
        XDG_DATA_HOME: join(rootDir, "xdg-data"),
      },
    },
    sessionLocator: fixture.sessionLocator,
  });

  let browser: Browser | null = null;
  try {
    const code = await mintOneTimeCode(server);
    const executablePath = resolveBoardBrowserExecutable({
      bundledExecutablePath: chromium.executablePath(),
    });
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: [...CHROMIUM_LAUNCH_ARGS],
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: "zh-CN",
    });
    const page = await context.newPage();
    await page.goto(`${server.baseUrl}/#code=${encodeURIComponent(code)}`);
    await page.getByTestId("project-list").waitFor({ state: "visible" });
    expect(page.url()).toBe(`${server.baseUrl}/`);

    await verifyPlainTerminalFlow(page);
    await verifyChatBlocksAndScrollPreservation(page);
    await verifySendImageDeliveryAndInterrupt(page);
    await verifyLocksAndMobileResponsive(page);
  } finally {
    if (browser !== null) await browser.close();
    await server.stop();
  }
});
