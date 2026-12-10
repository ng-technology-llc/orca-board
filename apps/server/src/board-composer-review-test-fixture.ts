import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, ConversationSessionIdSchema, parseJson } from "@orca-board/contract";
import type { Page } from "playwright-core";
import { expect } from "vitest";
import { z } from "zod";
import type { SessionLocatorPort } from "./adapters/conversation-types.ts";
import type { RunningServer } from "./index.ts";

interface ReviewSweepTerminal {
  readonly address: string;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
}

const SWEEP_TERMINALS: readonly ReviewSweepTerminal[] = [
  {
    address: "t_long",
    name: "long-worker-agent-name-for-header-sweep",
    labels: { role: "worker.backend", group: "orca-board-394" },
  },
  {
    address: "t_short",
    name: "ai",
    labels: {},
  },
];

export function writeReviewSweepFakeHc(rootDir: string, workDir: string): string {
  mkdirSync(workDir, { recursive: true });
  const now = Date.parse("2026-12-10T09:00:00.000Z");
  const terminals = SWEEP_TERMINALS.map((spec, idx) => ({
    address: spec.address,
    name: spec.name,
    labels: spec.labels,
    parent: null,
    argv: ["claude"],
    cwd: workDir,
    state: "live",
    created_ms: now + idx * 1_000,
    status_ms: now + 30_000,
    title: "",
    turn: 1,
    reported: true,
    pid: process.pid + idx + 1,
    status: { state: "working", app: "claude-code" },
    foreground: { pid: process.pid + idx + 1, name: "claude", argv: ["claude"], cwd: workDir },
  }));

  const binPath = join(rootDir, "fake-hc-review-sweep");
  const source = `#!/usr/bin/env node
import { createInterface } from "node:readline";
if (process.argv[2] !== "connect") process.exit(2);
const terminals = ${JSON.stringify(terminals)};
const answers = {
  hello: () => ({ core: { id: "local-core", name: "local-host" } }),
  "events.subscribe": () => ({ seq: 1, terminals }),
  "terminal.list": () => ({ terminals, hidden_finished: 0, machines: [] }),
  "machine.list": () => ({ machines: [] }),
  "terminal.read": () => ({ text: "SWEEP_SCREEN", complete: true, how: "screen", why: null }),
  "terminal.interrupt": () => ({ outcome: "stopped", key: "ctrl-c" }),
};
createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  const req = JSON.parse(line);
  const ans = answers[req.method];
  if (ans !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: ans() }) + "\\n");
});
`;
  writeFileSync(binPath, source, { encoding: "utf8", mode: 0o755 });
  chmodSync(binPath, 0o755);
  return binPath;
}

export function createSweepSessionLocator(convFile: string): SessionLocatorPort {
  writeFileSync(
    convFile,
    `${JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-10T09:00:01.000Z",
      message: { content: [{ type: "text", text: "SWEEP_READY_LINE" }] },
    })}\n`,
    "utf8",
  );
  return {
    locate: () =>
      Promise.resolve({
        kind: "located",
        session: {
          provider: "claude_code",
          sessionId: ConversationSessionIdSchema.parse("sess-review-sweep"),
          filePath: convFile,
          fullFilePath: null,
          fileExists: true,
        },
      }),
  };
}

const BoxSchema = z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number(), width: z.number(), height: z.number() });
const SweepMetricsSchema = z.object({
  headerHeight: z.number(),
  titleVisibleWidth: z.number(),
  titleFullWidth: z.number(),
  cancelBox: BoxSchema,
  confirmBox: BoxSchema,
});

export interface SweepFailure {
  readonly width: number;
  readonly reason: string;
}

export async function mintBoardLoginCode(server: RunningServer): Promise<string> {
  const res = await fetch(`${server.baseUrl}/api/auth/one-time-code`, {
    method: "POST",
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, authorization: `Bearer ${server.ownerToken}` },
  });
  expect(res.status).toBe(200);
  return parseJson(await res.text(), z.object({ code: z.string() })).code;
}

async function readSweepHeaderHeight(page: Page): Promise<number> {
  return z.number().parse(await page.evaluate(`new Promise((resolve) => requestAnimationFrame(() => {
    const header = document.querySelector(".conversation-header");
    if (!header) throw new Error("missing .conversation-header");
    resolve(header.getBoundingClientRect().height);
  }))`));
}

async function readSweepStopMetrics(page: Page): Promise<z.infer<typeof SweepMetricsSchema>> {
  const raw: unknown = await page.evaluate(`new Promise((resolve) => requestAnimationFrame(() => {
    const header = document.querySelector(".conversation-header");
    const title = header?.querySelector("h2.detail-title") ?? null;
    const cancel = document.querySelector('[data-testid="stop-cancel-button"]');
    const confirm = document.querySelector('[data-testid="stop-confirm-button"]');
    if (!header || !title || !cancel || !confirm) throw new Error("missing stop header elements");
    const hr = header.getBoundingClientRect();
    const tr = title.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(title);
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    resolve({
      headerHeight: hr.height,
      titleVisibleWidth: Math.max(0, Math.min(tr.right, hr.right, window.innerWidth) - Math.max(tr.left, hr.left, 0)),
      titleFullWidth: range.getBoundingClientRect().width,
      cancelBox: box(cancel),
      confirmBox: box(confirm),
    });
  }))`);
  return SweepMetricsSchema.parse(raw);
}

export async function collectStopSweepFailures(
  page: Page,
  widths: readonly number[],
): Promise<readonly SweepFailure[]> {
  const failures: SweepFailure[] = [];
  const stopBtn = page.getByTestId("stop-agent-button");
  const dialog = page.getByTestId("stop-confirm-dialog");
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    const beforeHeight = await readSweepHeaderHeight(page);
    await stopBtn.click();
    await dialog.waitFor({ state: "visible" });
    const m = await readSweepStopMetrics(page);
    if (Math.abs(m.headerHeight - beforeHeight) > 1) {
      failures.push({ width, reason: `header height ${beforeHeight.toFixed(1)}->${m.headerHeight.toFixed(1)}` });
    }
    const minTitle = Math.min(48, m.titleFullWidth);
    if (m.titleVisibleWidth < minTitle - 0.5) {
      failures.push({ width, reason: `title visible ${m.titleVisibleWidth.toFixed(1)}<${minTitle.toFixed(1)}` });
    }
    for (const [name, b] of [["cancel", m.cancelBox], ["confirm", m.confirmBox]] as const) {
      if (b.width <= 0 || b.height <= 0 || b.left < -0.5 || b.right > width + 0.5 || b.bottom > 844 + 0.5) {
        failures.push({ width, reason: `${name} button out of viewport ${JSON.stringify(b)}` });
      }
    }
    await page.keyboard.press("Escape");
    await stopBtn.waitFor({ state: "visible" });
  }
  return failures;
}
