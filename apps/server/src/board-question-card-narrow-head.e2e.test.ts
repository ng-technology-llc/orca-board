import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, parseJson } from "@orca-board/contract";
import react from "@vitejs/plugin-react";
import { chromium, type Browser, type Page } from "playwright-core";
import { build as viteBuild } from "vite";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { CHROMIUM_LAUNCH_ARGS, resolveBoardBrowserExecutable } from "./board-browser-test-fixture.ts";
import { startServer, type RunningServer } from "./index.ts";

const BOARD_DIR = resolve(import.meta.dirname, "../../board");
const LONG_AGENT_NAME = "claude-alpha-worker"; // 19 chars
const LONG_MACHINE_NAME = "remote-build-cluster-".padEnd(120, "x");
const NARROW_VIEWPORT = { width: 360, height: 800 } as const;
const MIN_AGENT_VISIBLE_WIDTH_PX = 48;
const TOLERANCE_PX = 1;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildFakeHcResults(projectDir: string): Record<string, unknown> {
  const askedMs = Date.parse("2026-12-07T10:00:00.000Z");
  const machines = [{
    id: "remote-long-1",
    name: LONG_MACHINE_NAME,
    host: "remote.example.invalid",
    target: "x86_64-unknown-linux-gnu",
    state: "connected",
    session: "remote-sess-1",
    version: "1.0.0",
  }];
  const terminals = [{
    address: `${LONG_MACHINE_NAME}/t1`,
    name: LONG_AGENT_NAME,
    cwd: projectDir,
    labels: {},
    parent: null,
    argv: ["claude"],
    state: "live",
    title: "",
    turn: 1,
    reported: true,
    created_ms: askedMs - 600_000,
    status_ms: askedMs,
    status: { state: "blocked", kind: "permission", app: "claude-code", msg: "Waiting approval" },
    pid: 310,
    foreground: { pid: 310, name: "claude", argv: ["claude"], cwd: projectDir },
  }];
  return {
    hello: { core: { id: "local-core", name: "local-host" } },
    "events.subscribe": { seq: 1, terminals },
    "terminal.list": { terminals, hidden_finished: 0, machines },
    "machine.list": { machines },
    "terminal.read": { text: "LONG_NAME_PROMPT\nAllow?", complete: true, how: "screen", why: null },
  };
}

function writeFakeHcWithLongNames(rootDir: string): string {
  const projectDir = join(rootDir, "proj-narrow");
  mkdirSync(projectDir, { recursive: true });
  const results = buildFakeHcResults(projectDir);
  const bin = join(rootDir, "fake-hc-narrow-head");
  writeFileSync(
    bin,
    [
      "#!/usr/bin/env node",
      'import { createInterface } from "node:readline";',
      `const results = ${JSON.stringify(results)};`,
      "if (process.argv[2] !== 'connect') process.exit(2);",
      "createInterface({ input: process.stdin }).on('line', (line) => {",
      "  const call = line.trim() === '' ? null : JSON.parse(line);",
      "  if (call === null) return;",
      "  if (Object.hasOwn(results, call.method)) {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: call.id, result: results[call.method] }) + '\\n');",
      "  } else if (call.id !== undefined) {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: call.id, error: { code: -32601, message: 'method not found' } }) + '\\n');",
      "  }",
      "});",
      "",
    ].join("\n"),
    { encoding: "utf8", mode: 0o755 },
  );
  return bin;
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

const NarrowHeadMeasureSchema = z.object({
  htmlOverflowPx: z.number(),
  cardWidth: z.number(),
  headScrollWidth: z.number(),
  headClientWidth: z.number(),
  headRight: z.number(),
  cardInnerRight: z.number(),
  agentWidth: z.number(),
  machineWidth: z.number(),
  machineOverflowing: z.boolean(),
  machineTextOverflow: z.string(),
  machineTitle: z.string().nullable(),
  machineText: z.string(),
  lowestTop: z.number(),
  highestBottom: z.number(),
});

const MEASURE_NARROW_CARD_HEAD_SCRIPT = `(() => {
  const card = document.querySelector('[data-testid^="question-card-"]');
  const head = card?.querySelector(".question-card-header");
  const agent = head?.querySelector(".question-agent-label");
  const machine = head?.querySelector(".machine-tag");
  if (!(card instanceof HTMLElement) || !(head instanceof HTMLElement) || !(agent instanceof HTMLElement) || !(machine instanceof HTMLElement)) {
    throw new Error("missing card head elements");
  }
  const cardStyle = getComputedStyle(card);
  const cardRect = card.getBoundingClientRect();
  const headRect = head.getBoundingClientRect();
  const agentRect = agent.getBoundingClientRect();
  const machineRect = machine.getBoundingClientRect();
  const childRects = Array.from(head.children).map((el) => el.getBoundingClientRect());
  return {
    htmlOverflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    cardWidth: cardRect.width,
    headScrollWidth: head.scrollWidth,
    headClientWidth: head.clientWidth,
    headRight: headRect.right,
    cardInnerRight: cardRect.right - (Number.parseFloat(cardStyle.borderRightWidth) || 0) - (Number.parseFloat(cardStyle.paddingRight) || 0),
    agentWidth: agentRect.width,
    machineWidth: machineRect.width,
    machineOverflowing: machine.scrollWidth > machine.clientWidth,
    machineTextOverflow: getComputedStyle(machine).textOverflow,
    machineTitle: machine.getAttribute("title"),
    machineText: machine.textContent ?? "",
    lowestTop: Math.max(...childRects.map((r) => r.top)),
    highestBottom: Math.min(...childRects.map((r) => r.bottom)),
  };
})()`;

async function measureNarrowCardHead(page: Page): Promise<z.infer<typeof NarrowHeadMeasureSchema>> {
  const raw: unknown = await page.evaluate(MEASURE_NARROW_CARD_HEAD_SCRIPT);
  return NarrowHeadMeasureSchema.parse(raw);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("360px 窄屏下长 AI 名与 120 字机器名：卡头不横向溢出、AI 名始终保留可读宽度、长机器名截断成省略号", async () => {
  const rootDir = makeTempDir("orca-board-narrow-head-");
  const distDir = join(rootDir, "board-dist");
  const fakeHcBin = writeFakeHcWithLongNames(rootDir);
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
        ORCA_HOME: join(rootDir, "orca-home"),
        ORCA_PORT: "0",
        ORCA_HC_BIN: fakeHcBin,
        HC_SESSION: "isolated-board-narrow-head-402",
        XDG_RUNTIME_DIR: join(rootDir, "xdg-rt"),
        XDG_DATA_HOME: join(rootDir, "xdg-data"),
      },
    },
  });

  let browser: Browser | null = null;
  try {
    const executablePath = resolveBoardBrowserExecutable({ bundledExecutablePath: chromium.executablePath() });
    browser = await chromium.launch({ executablePath, headless: true, args: [...CHROMIUM_LAUNCH_ARGS] });
    for (const locale of ["zh-CN", "en"] as const) {
      const code = await mintOneTimeCode(server);
      const context = await browser.newContext({ viewport: NARROW_VIEWPORT, locale });
      const page = await context.newPage();
      await page.goto(`${server.baseUrl}/#code=${encodeURIComponent(code)}`);
      await page.getByTestId("project-list").waitFor({ state: "visible", timeout: 8_000 });
      await page.getByTestId("nav-questions-button").click();
      await page.getByTestId("question-inbox-view").waitFor({ state: "visible" });
      await page.locator('[data-testid^="question-card-"]').first().waitFor({ state: "visible" });

      const m = await measureNarrowCardHead(page);
      expect(m.htmlOverflowPx, `${locale} 页面不横向溢出`).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(m.headScrollWidth, `${locale} 卡头内容不超出自身宽度`).toBeLessThanOrEqual(m.headClientWidth + TOLERANCE_PX);
      expect(m.headRight, `${locale} 卡头不超出卡片内容右沿`).toBeLessThanOrEqual(m.cardInnerRight + TOLERANCE_PX);
      expect(m.lowestTop, `${locale} 卡头元素同一行对齐`).toBeLessThan(m.highestBottom);
      expect(m.agentWidth, `${locale} AI 名保留可见宽度 >= ${String(MIN_AGENT_VISIBLE_WIDTH_PX)}px`).toBeGreaterThanOrEqual(MIN_AGENT_VISIBLE_WIDTH_PX);
      expect(m.machineOverflowing, `${locale} 长机器名发生省略截断`).toBe(true);
      expect(m.machineTextOverflow, `${locale} 长机器名启用省略号`).toBe("ellipsis");
      expect(m.machineTitle, `${locale} 截断机器名提供完整 title`).toBe(LONG_MACHINE_NAME);
      expect(m.machineText, `${locale} 截断机器名保留完整读屏文字`).toBe(LONG_MACHINE_NAME);
      await context.close();
    }
  } finally {
    if (browser !== null) await browser.close();
    await server.stop();
  }
});
