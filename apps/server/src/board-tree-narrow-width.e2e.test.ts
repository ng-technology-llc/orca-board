import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, parseJson } from "@orca-board/contract";
import react from "@vitejs/plugin-react";
import { chromium, type Browser, type Page } from "playwright-core";
import { build as viteBuild } from "vite";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { SessionLocatorPort } from "./adapters/conversation-types.ts";
import { CHROMIUM_LAUNCH_ARGS, resolveBoardBrowserExecutable } from "./board-browser-test-fixture.ts";
import { startServer, type RunningServer } from "./index.ts";

// #352 review round 2: in both zh-CN and en, at 300px sidebar width, a depth-3
// (aria-level="3") row with role + group tags and a mark-read button keeps at
// least 48px visible width for long terminal names, shows short names without
// truncation, keeps row height <= 24px, and preserves full accessible labels.
const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const BOARD_DIR = resolve(REPO_ROOT, "apps/board");
const SIDEBAR_WIDTH_PX = 300;
const MIN_LONG_NAME_WIDTH_PX = 48;
const MAX_ROW_HEIGHT_PX = 24;
const tempDirs: string[] = [];

const EMPTY_SESSION_LOCATOR: SessionLocatorPort = {
  locate: () => Promise.resolve({ kind: "empty" }),
};

const RowMeasureSchema = z.object({
  rowHeight: z.number(),
  nameWidth: z.number(),
  nameScrollWidth: z.number(),
  nameClientWidth: z.number(),
  roleWidth: z.number(),
  groupWidth: z.number(),
  readHintAria: z.string().nullable(),
});
type RowMeasure = z.infer<typeof RowMeasureSchema>;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildNarrowTreeTerminals(workDir: string): readonly Record<string, unknown>[] {
  const createdMs = Date.parse("2026-12-09T09:00:00.000Z");
  const ai = (
    address: string,
    name: string,
    parent: string | null,
    offset: number,
    labels: Readonly<Record<string, string>>,
    state: "idle" | "done",
  ): Record<string, unknown> => ({
    address, name, parent, labels, cwd: workDir, state: "live",
    created_ms: createdMs + offset * 1_000, status_ms: createdMs + offset * 1_000 + 60_000,
    turn: 1, reported: true, title: "", pid: 3_000 + offset, argv: ["claude"],
    status: { state, app: "claude-code", msg: state === "done" ? "Ready for review" : undefined },
    foreground: { pid: 4_000 + offset, name: "claude", argv: ["claude"], cwd: workDir },
  });
  return [
    ai("t1", "lead-claude", null, 1, {}, "idle"),
    ai("t2", "mid-claude", "t1", 2, { role: "coder" }, "idle"),
    ai("t3", "worker-leaf-claude", "t2", 3, { role: "reviewer", group: "squad-alpha" }, "done"),
    ai("t4", "ai", "t2", 4, { role: "coder", group: "squad-b" }, "done"),
  ];
}

function writeFakeHc(rootDir: string, workDir: string): string {
  const binPath = join(rootDir, "fake-hc-narrow-tree");
  const script = [
    "#!/usr/bin/env node",
    'import { createInterface } from "node:readline";',
    `const terminals = ${JSON.stringify(buildNarrowTreeTerminals(workDir))};`,
    "const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const { id, method } = JSON.parse(line);",
    "  if (method === 'events.subscribe') return send({ jsonrpc: '2.0', id, result: { seq: 1, terminals } });",
    "  if (method === 'terminal.list') return send({ jsonrpc: '2.0', id, result: { terminals, hidden_finished: 0, machines: [] } });",
    "  if (method === 'machine.list') return send({ jsonrpc: '2.0', id, result: { machines: [] } });",
    "  if (method === 'terminal.read') return send({ jsonrpc: '2.0', id, result: { text: 'NARROW_TREE', complete: true, how: 'screen', why: null } });",
    "});",
  ].join("\n");
  writeFileSync(binPath, `${script}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(binPath, 0o755);
  return binPath;
}

async function startNarrowBoard(): Promise<RunningServer> {
  const rootDir = makeTempDir("orca-board-narrow-tree-");
  const workDir = join(rootDir, "demo-repo");
  mkdirSync(workDir, { recursive: true });
  const fakeHcBin = writeFakeHc(rootDir, workDir);
  const distDir = join(rootDir, "board-dist");
  await viteBuild({ root: BOARD_DIR, plugins: [react()], logLevel: "silent", build: { outDir: distDir, emptyOutDir: true } });
  return startServer({
    boardDistDir: distDir,
    configOptions: {
      env: {
        ORCA_HOME: join(rootDir, "orca-home"),
        ORCA_PORT: "0",
        ORCA_HC_BIN: fakeHcBin,
        HC_SESSION: "isolated-board-narrow-tree-e2e",
        XDG_RUNTIME_DIR: join(rootDir, "xdg-rt"),
        XDG_DATA_HOME: join(rootDir, "xdg-data"),
      },
    },
    sessionLocator: EMPTY_SESSION_LOCATOR,
  });
}

async function mintOneTimeCode(server: RunningServer): Promise<string> {
  const res = await fetch(`${server.baseUrl}/api/auth/one-time-code`, {
    method: "POST",
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, authorization: `Bearer ${server.ownerToken}` },
  });
  if (res.status !== 200) throw new Error(`one-time code failed: ${String(res.status)}`);
  return parseJson(await res.text(), z.object({ code: z.string() })).code;
}

async function measureRowAtWidth(page: Page, terminalId: string): Promise<RowMeasure> {
  const script = `(() => {
    const workspace = document.querySelector(".board-workspace");
    if (workspace !== null) workspace.style.gridTemplateColumns = "${String(SIDEBAR_WIDTH_PX)}px minmax(0, 1fr)";
    const row = document.querySelector(${JSON.stringify(`aside.board-sidebar [data-terminal-id="${terminalId}"]`)});
    if (row === null) throw new Error("Row not found: " + ${JSON.stringify(terminalId)});
    const name = row.querySelector(".agent-name-main");
    const role = row.querySelector('[data-label-key="role"]');
    const group = row.querySelector('[data-label-key="group"]');
    const readHint = row.querySelector(".agent-read-hint");
    if (name === null || role === null || group === null) throw new Error("Missing parts");
    return {
      rowHeight: row.getBoundingClientRect().height,
      nameWidth: name.getBoundingClientRect().width,
      nameScrollWidth: name.scrollWidth,
      nameClientWidth: name.clientWidth,
      roleWidth: role.getBoundingClientRect().width,
      groupWidth: group.getBoundingClientRect().width,
      readHintAria: readHint === null ? null : readHint.getAttribute("aria-label"),
    };
  })()`;
  return RowMeasureSchema.parse(await page.evaluate(script));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("#352 300px 宽左栏在中英文下，第 3 层带双标签与标为已读的行终端名至少露出 48px，短名完整显示且行高不超 24px", async () => {
  const server = await startNarrowBoard();
  let browser: Browser | null = null;
  try {
    const executablePath = resolveBoardBrowserExecutable({ bundledExecutablePath: chromium.executablePath() });
    browser = await chromium.launch({ executablePath, headless: true, args: [...CHROMIUM_LAUNCH_ARGS] });

    for (const locale of ["zh-CN", "en"] as const) {
      const code = await mintOneTimeCode(server);
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale });
      const page = await context.newPage();
      await page.goto(`${server.baseUrl}/#code=${encodeURIComponent(code)}`);
      await page.getByTestId("project-list").waitFor({ state: "visible" });
      await page.getByText("lead-claude", { exact: true }).first().click();
      await page.locator("aside.board-sidebar").waitFor({ state: "visible" });

      const longRow = await measureRowAtWidth(page, "m1:t3");
      const shortRow = await measureRowAtWidth(page, "m1:t4");

      expect(longRow.nameWidth, `${locale} 第 3 层长名应至少露出 ${String(MIN_LONG_NAME_WIDTH_PX)}px`).toBeGreaterThanOrEqual(MIN_LONG_NAME_WIDTH_PX);
      expect(longRow.roleWidth, `${locale} role 标签可见`).toBeGreaterThan(0);
      expect(longRow.groupWidth, `${locale} group 标签可见`).toBeGreaterThan(0);
      expect(longRow.rowHeight, `${locale} 长名行高 <= 24px`).toBeLessThanOrEqual(MAX_ROW_HEIGHT_PX);
      expect(longRow.readHintAria).toBe(
        locale === "zh-CN" ? "将 worker-leaf-claude 标为看过" : "Mark worker-leaf-claude as read",
      );

      expect(shortRow.nameScrollWidth, `${locale} 短名应完整显示`).toBeLessThanOrEqual(shortRow.nameClientWidth + 1);
      expect(shortRow.rowHeight, `${locale} 短名行高 <= 24px`).toBeLessThanOrEqual(MAX_ROW_HEIGHT_PX);
      await context.close();
    }
  } finally {
    if (browser !== null) await browser.close();
    await server.stop();
  }
});
