import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, parseJson } from "@orca-board/contract";
import react from "@vitejs/plugin-react";
import { chromium, type Browser, type Page } from "playwright-core";
import { build as viteBuild } from "vite";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { CHROMIUM_LAUNCH_ARGS, resolveBoardBrowserExecutable } from "./board-browser-test-fixture.ts";
import {
  collectStopSweepFailures,
  createSweepSessionLocator,
  mintBoardLoginCode,
  writeReviewSweepFakeHc,
  type SweepFailure,
} from "./board-composer-review-test-fixture.ts";
import { settleFrames } from "./board-composer-test-fixture.ts";
import { createSeg3E2eFixture } from "./board-seg3-test-fixture.ts";
import { startServer, type RunningServer } from "./index.ts";

const BOARD_DIR = resolve(import.meta.dirname, "../../board");
const tempDirs: string[] = [];
const SWEEP_WIDTHS = [...Array(129).keys()].map((i) => 320 + i * 10);
const SHORT_NAME_WIDTHS = [320, 480, 680, 1024, 1440] as const;

let sharedDistDir = "";
let sharedBrowser: Browser | null = null;

const ScrollBoxSchema = z.object({ scrollHeight: z.number(), scrollTop: z.number(), clientHeight: z.number() });
const SendVisualSchema = z.object({ backgroundColor: z.string(), color: z.string(), cursor: z.string(), svgHtml: z.string() });

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function loginCode(server: RunningServer): Promise<string> {
  const res = await fetch(`${server.baseUrl}/api/auth/one-time-code`, {
    method: "POST",
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, authorization: `Bearer ${server.ownerToken}` },
  });
  expect(res.status).toBe(200);
  return parseJson(await res.text(), z.object({ code: z.string() })).code;
}

async function readScrollBox(page: Page): Promise<z.infer<typeof ScrollBoxSchema>> {
  await settleFrames(page);
  const raw: unknown = await page.evaluate(`(() => {
    const el = document.querySelector('[data-testid="conversation-scroll"]');
    if (!el) throw new Error("missing conversation-scroll");
    return { scrollHeight: el.scrollHeight, scrollTop: el.scrollTop, clientHeight: el.clientHeight };
  })()`);
  return ScrollBoxSchema.parse(raw);
}

async function readSendVisual(page: Page): Promise<z.infer<typeof SendVisualSchema>> {
  await settleFrames(page);
  const raw: unknown = await page.evaluate(`(() => {
    const btn = document.querySelector('[data-testid="composer-send-button"]');
    if (!btn) throw new Error("missing composer-send-button");
    const s = getComputedStyle(btn);
    return { backgroundColor: s.backgroundColor, color: s.color, cursor: s.cursor, svgHtml: btn.querySelector("svg")?.innerHTML ?? "" };
  })()`);
  return SendVisualSchema.parse(raw);
}

async function readDetailHeaderHeight(page: Page): Promise<number> {
  await settleFrames(page);
  return z.number().parse(await page.evaluate(`(() => {
    const header = document.querySelector(".conversation-header");
    if (!header) throw new Error("missing .conversation-header");
    return header.getBoundingClientRect().height;
  })()`));
}

async function verifyMultilineScrollAndResize(page: Page, convFile: string): Promise<void> {
  const initial = await readScrollBox(page);
  expect(initial.scrollHeight).toBeGreaterThan(initial.clientHeight + 200);
  expect(initial.scrollHeight - initial.scrollTop - initial.clientHeight).toBeLessThanOrEqual(2);

  const textarea = page.getByTestId("composer-textarea");
  await textarea.click();
  for (let i = 1; i <= 6; i += 1) {
    await textarea.pressSequentially(`第 ${String(i)} 行`);
    if (i < 6) await textarea.press("Shift+Enter");
  }

  const afterGrow = await readScrollBox(page);
  expect(afterGrow.clientHeight, "输入框长高后对话区可见高度变小").toBeLessThan(initial.clientHeight - 40);
  expect(afterGrow.scrollHeight - afterGrow.scrollTop - afterGrow.clientHeight, "输入多行撑高输入框后对话仍在底部").toBeLessThanOrEqual(2);

  appendFileSync(convFile, `${JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-07T10:02:00.000Z",
    message: { content: [{ type: "text", text: "AFTER_MULTILINE_LIVE_MSG" }] },
  })}\n`, "utf8");
  await page.getByText("AFTER_MULTILINE_LIVE_MSG").waitFor({ state: "visible" });
  const afterNewMsg = await readScrollBox(page);
  expect(afterNewMsg.scrollHeight - afterNewMsg.scrollTop - afterNewMsg.clientHeight).toBeLessThanOrEqual(2);

  const readTextareaHeight = async (): Promise<number> => z.number().parse(
    await page.evaluate("document.querySelector('[data-testid=\"composer-textarea\"]').getBoundingClientRect().height"),
  );
  await textarea.fill("这是一段会在窄屏折行的长草稿内容 ".repeat(10));
  await settleFrames(page);
  const wideWrappedHeight = await readTextareaHeight();
  let narrowWrappedHeight = wideWrappedHeight;
  for (const width of [900, 390, 640, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await settleFrames(page);
    if (width === 390) narrowWrappedHeight = await readTextareaHeight();
  }
  const restoredWideHeight = await readTextareaHeight();
  expect(narrowWrappedHeight, "窄屏折行后输入框高度比宽屏高").toBeGreaterThan(wideWrappedHeight + 10);
  expect(Math.abs(restoredWideHeight - wideWrappedHeight), "恢复宽屏后输入框高度回缩").toBeLessThanOrEqual(2);
  const windowErrors: unknown = await page.evaluate("window.__orcaWindowErrors ?? []");
  expect(z.array(z.string()).parse(windowErrors)).toEqual([]);
}

async function verifyStopConfirmEscAndHint(page: Page): Promise<void> {
  const beforeHeight = await readDetailHeaderHeight(page);
  await page.getByTestId("stop-agent-button").click();
  const dialog = page.getByTestId("stop-confirm-dialog");
  await dialog.waitFor({ state: "visible" });

  expect(
    await page.evaluate(`(() => {
      const dialogEl = document.querySelector('[data-testid="stop-confirm-dialog"]');
      return dialogEl !== null && dialogEl.contains(document.activeElement);
    })()`),
    "点叫停后焦点自动移进确认条内",
  ).toBe(true);
  expect(await page.evaluate("document.activeElement?.getAttribute('data-testid')")).toBe("stop-cancel-button");

  const afterHeight = await readDetailHeaderHeight(page);
  expect(Math.abs(afterHeight - beforeHeight)).toBeLessThanOrEqual(1);
  expect(await dialog.getAttribute("title")).toContain("这会向终端发送停止按键，不会杀掉进程。");
  expect(await dialog.textContent()).toContain("不杀进程");

  await page.keyboard.press("Escape");
  await expect.poll(() => dialog.isVisible(), { timeout: 2_000 }).toBe(false);
  expect(await page.evaluate("document.activeElement?.getAttribute('data-testid')")).toBe("stop-agent-button");

  await page.getByTestId("stop-agent-button").click();
  await dialog.waitFor({ state: "visible" });

  const textarea = page.getByTestId("composer-textarea");
  await textarea.click();
  await page.keyboard.press("Escape");
  await settleFrames(page);
  expect(await dialog.isVisible(), "焦点在发话框时按 Esc 不应关掉叫停确认条").toBe(true);
  expect(await page.evaluate("document.activeElement?.getAttribute('data-testid')")).toBe("composer-textarea");

  await page.getByTestId("stop-confirm-button").focus();
  await page.keyboard.press("Escape");
  await expect.poll(() => dialog.isVisible(), { timeout: 2_000 }).toBe(false);
  expect(await page.evaluate("document.activeElement?.getAttribute('data-testid')")).toBe("stop-agent-button");
}

async function verifySendingVisualState(page: Page): Promise<void> {
  const textarea = page.getByTestId("composer-textarea");
  await textarea.fill("");
  const idleVisual = await readSendVisual(page);

  let releaseSend = (): void => undefined;
  const gate = new Promise<void>((r) => { releaseSend = r; });
  let resolveContinued = (): void => undefined;
  const continued = new Promise<void>((r) => { resolveContinued = r; });
  await page.route("**/api/agents/*/messages", async (route) => {
    await gate;
    await route.continue();
    resolveContinued();
  });

  await textarea.fill("Sending visual check");
  await page.getByTestId("composer-send-button").click();
  await expect.poll(() => page.getByTestId("composer-send-button").getAttribute("aria-label"), { timeout: 2_000 }).toBe("发送中...");

  const sendingVisual = await readSendVisual(page);
  expect(sendingVisual.svgHtml).not.toBe(idleVisual.svgHtml);
  expect(sendingVisual.backgroundColor !== idleVisual.backgroundColor || sendingVisual.color !== idleVisual.color).toBe(true);

  releaseSend();
  await continued;
  await page.unroute("**/api/agents/*/messages");
  await page.getByText("Sending visual check").waitFor({ state: "visible" });
}

async function runLocaleSweep(locale: "zh-CN" | "en"): Promise<{
  readonly longFailures: readonly SweepFailure[];
  readonly shortFailures: readonly SweepFailure[];
}> {
  if (sharedBrowser === null) throw new Error("browser not initialized");
  const rootDir = makeTempDir(`orca-board-sweep-${locale}-`);
  const convFile = join(rootDir, "sess-sweep.jsonl");
  const server = await startServer({
    boardDistDir: sharedDistDir,
    configOptions: {
      env: {
        ORCA_HOME: join(rootDir, "orca-home"), ORCA_PORT: "0", ORCA_HC_BIN: writeReviewSweepFakeHc(rootDir, join(rootDir, "repo")),
        HC_SESSION: `isolated-sweep-${locale}`, XDG_RUNTIME_DIR: join(rootDir, "xdg-rt"), XDG_DATA_HOME: join(rootDir, "xdg-data"),
      },
    },
    sessionLocator: createSweepSessionLocator(convFile),
  });
  const context = await sharedBrowser.newContext({ viewport: { width: 1440, height: 900 }, locale });
  const page = await context.newPage();
  try {
    await page.goto(`${server.baseUrl}/#code=${encodeURIComponent(await mintBoardLoginCode(server))}`);
    await page.getByTestId("project-list").getByTestId("agent-open-m1:t_long").click();
    await page.getByText("SWEEP_READY_LINE").waitFor({ state: "visible" });
    const longFailures = await collectStopSweepFailures(page, SWEEP_WIDTHS);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId("detail-back-button").click();
    await page.getByTestId("project-list").getByTestId("agent-open-m1:t_short").click();
    await page.getByText("SWEEP_READY_LINE").waitFor({ state: "visible" });
    const shortFailures = await collectStopSweepFailures(page, SHORT_NAME_WIDTHS);
    return { longFailures, shortFailures };
  } finally {
    await context.close();
    await server.stop();
  }
}

beforeAll(async () => {
  const buildDir = mkdtempSync(join(tmpdir(), "orca-board-review-dist-"));
  sharedDistDir = buildDir;
  await viteBuild({ root: BOARD_DIR, plugins: [react()], logLevel: "silent", build: { outDir: buildDir, emptyOutDir: true } });
  sharedBrowser = await chromium.launch({
    executablePath: resolveBoardBrowserExecutable({ bundledExecutablePath: chromium.executablePath() }),
    headless: true,
    args: [...CHROMIUM_LAUNCH_ARGS],
  });
});

afterAll(async () => {
  if (sharedBrowser !== null) await sharedBrowser.close();
  if (sharedDistDir !== "") rmSync(sharedDistDir, { recursive: true, force: true });
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("审查复现：输入多行撑高输入框后对话仍在底部、ResizeObserver 不报错、叫停 Esc 限在确认条内且有可见提示、发送中有视觉反馈", async () => {
  if (sharedBrowser === null) throw new Error("browser not initialized");
  const rootDir = makeTempDir("orca-board-composer-review-");
  const fixture = createSeg3E2eFixture(rootDir);
  const server = await startServer({
    boardDistDir: sharedDistDir,
    configOptions: {
      env: {
        ORCA_HOME: fixture.orcaHome, ORCA_PORT: "0", ORCA_HC_BIN: fixture.fakeHcBin,
        HC_SESSION: "isolated-board-composer-review", XDG_RUNTIME_DIR: join(rootDir, "xdg-rt"), XDG_DATA_HOME: join(rootDir, "xdg-data"),
      },
    },
    sessionLocator: fixture.sessionLocator,
  });

  const context = await sharedBrowser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  try {
    await page.addInitScript(`(() => { window.__orcaWindowErrors = []; window.addEventListener("error", (e) => { window.__orcaWindowErrors.push(String(e.message || e.error || "unknown error")); }); })()`);
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => { pageErrors.push(err.message); });

    await page.goto(`${server.baseUrl}/#code=${encodeURIComponent(await loginCode(server))}`);
    await page.getByTestId("project-list").getByTestId("agent-open-m1:t1").click();
    await page.getByText("History message #55").waitFor({ state: "visible" });

    await verifyMultilineScrollAndResize(page, fixture.convFile);
    await verifyStopConfirmEscAndHint(page);
    await verifySendingVisualState(page);
    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
    await server.stop();
  }
});

it("审查复现：zh-CN 320–1600px 每 10px 扫宽（带标签长名与短名），点叫停前后页头高度不变、两键在视口内、AI 名至少露 48px", async () => {
  const { longFailures, shortFailures } = await runLocaleSweep("zh-CN");
  expect(longFailures, "zh-CN 带标签长名 320–1600px 每 10px 扫宽失败项").toEqual([]);
  expect(shortFailures, "zh-CN 短名字（ai）失败项").toEqual([]);
});

it("审查复现：en 320–1600px 每 10px 扫宽（带标签长名与短名），点叫停前后页头高度不变、两键在视口内、AI 名至少露 48px", async () => {
  const { longFailures, shortFailures } = await runLocaleSweep("en");
  expect(longFailures, "en 带标签长名 320–1600px 每 10px 扫宽失败项").toEqual([]);
  expect(shortFailures, "en 短名字（ai）失败项").toEqual([]);
});
