import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, parseJson } from "@orca-board/contract";
import react from "@vitejs/plugin-react";
import { chromium, type Browser, type Page } from "playwright-core";
import { build as viteBuild } from "vite";
import { z } from "zod";
import { CHROMIUM_LAUNCH_ARGS, resolveBoardBrowserExecutable } from "./board-browser-test-fixture.ts";
import { issueSeg5HookToken, registerSeg5Question } from "./board-seg5-test-fixture.ts";
import { startServer, type RunningServer } from "./index.ts";

// #402 browser fixture: the question page at 1440×900, holding every kind of question card the board draws —
// a hook approval and a hook AskUserQuestion from claude-alpha (t1), plus the observed (answer-in-terminal) card
// of agy-manual-beta (t2) and the login card of claude-login-beta (t3) that the fake herdr-core reports.
// Cards are found by `question-card-<id>`, options by `ask-option-<id>-<item>-<option>`; what a card says
// (AI name, machine) comes from the server's own `GET /api/questions`.
export type InboxLocale = "zh-CN" | "en";

const INBOX_VIEWPORT = { width: 1440, height: 900 } as const;
const OBSERVED_CARD_ID = "q:obs_m1_t2";
const LOGIN_CARD_ID = "q:login_m1_t3";
/** The AskUserQuestion's single item: option 0 is the recommended one, options 1 and 2 are ordinary. */
export const ASK_OPTIONS = [
  { label: "Ship behind a flag", recommended: true, description: "Turn it on for one project first" },
  { label: "Ship to everyone" },
  { label: "Wait a week" },
] as const;

const BOARD_DIR = resolve(import.meta.dirname, "../../board");

export interface SeededQuestions {
  readonly approvalId: string;
  readonly askId: string;
}

export interface InboxCard {
  readonly id: string;
  readonly agentName: string;
  readonly machine: string;
  /** data-testid of an element that is surely in the card's body (below its head). */
  readonly bodyTestId: string;
}

export interface QuestionInbox {
  readonly page: Page;
  readonly server: RunningServer;
  readonly hookToken: string;
  readonly seeded: SeededQuestions;
  readonly cards: readonly InboxCard[];
}

async function ownerCall(server: RunningServer, method: "GET" | "POST", path: string): Promise<string> {
  const response = await fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${server.ownerToken}`, [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION },
  });
  if (!response.ok) throw new Error(`owner ${method} ${path} answered ${String(response.status)}`);
  return response.text();
}

const ListedSchema = z.object({
  questions: z.array(z.object({
    id: z.string(),
    kind: z.string(),
    agentName: z.string().nullable(),
    machineCode: z.string(),
    machineLabel: z.string().nullable(),
  })),
});

function bodyTestIdFor(id: string, kind: string, seeded: SeededQuestions): string {
  if (id === seeded.askId) return `ask-option-${id}-0-0`;
  if (id === OBSERVED_CARD_ID) return "question-fallback-screen";
  if (kind === "login") return `question-login-notice-${id}`;
  return "question-command-text";
}

async function listInboxCards(server: RunningServer, seeded: SeededQuestions): Promise<readonly InboxCard[]> {
  const listed = parseJson(await ownerCall(server, "GET", "/api/questions"), ListedSchema);
  return listed.questions.map((q) => {
    if (q.agentName === null) throw new Error(`question ${q.id} carries no AI name`);
    return { id: q.id, agentName: q.agentName, machine: q.machineLabel ?? q.machineCode, bodyTestId: bodyTestIdFor(q.id, q.kind, seeded) };
  });
}

async function seedQuestions(server: RunningServer, hookToken: string): Promise<SeededQuestions> {
  const approvalId = await registerSeg5Question(server, hookToken, {
    source: "hook",
    kind: "approval",
    approval: { toolName: "Bash", summary: "Run the style probe", command: "echo INBOX_STYLE_402", inputPreview: null, suggestions: [] },
  });
  const askId = await registerSeg5Question(server, hookToken, {
    source: "hook",
    kind: "ask_user",
    askUser: { items: [{ question: "Which rollout plan should we take?", multiSelect: false, allowFreeText: false, options: ASK_OPTIONS }] },
  });
  return { approvalId, askId };
}

interface HcBlocked { readonly kind: "permission" | "auth"; readonly app: string; readonly msg: string }

function hcTerminal(address: string, name: string, cwd: string, program: string, pid: number, blocked: HcBlocked): Record<string, unknown> {
  const askedMs = Date.parse("2026-12-07T10:00:00.000Z") + pid;
  return {
    address, name, cwd, labels: {}, parent: null, argv: [program], state: "live", title: "", turn: 1, reported: true,
    created_ms: askedMs - 600_000, status_ms: askedMs, status: { state: "blocked", ...blocked },
    pid, foreground: { pid, name: program, argv: [program], cwd },
  };
}

// A fake `hc connect` that answers the handshake at once (an unanswered `hello` costs the server a 10 s timeout),
// lists the three terminals and shows the agy prompt as its screen; it leaves every other call unanswered.
function writeFakeHc(rootDir: string): string {
  const [alpha, beta] = [join(rootDir, "proj-alpha"), join(rootDir, "proj-beta")];
  for (const dir of [alpha, beta]) mkdirSync(dir, { recursive: true });
  const terminals = [
    hcTerminal("t1", "claude-alpha", alpha, "claude", process.pid, { kind: "permission", app: "claude-code", msg: "Waiting approval" }),
    hcTerminal("t2", "agy-manual-beta", beta, "agy", 310, { kind: "permission", app: "antigravity", msg: "Approve manual step" }),
    hcTerminal("t3", "claude-login-beta", beta, "claude", 320, { kind: "auth", app: "claude-code", msg: "Session expired" }),
  ];
  const results = {
    hello: { core: { id: "local-core", name: "local-host" } },
    "events.subscribe": { seq: 1, terminals },
    "terminal.list": { terminals, hidden_finished: 0, machines: [] },
    "machine.list": { machines: [] },
    "terminal.read": { text: "MANUAL_AGY_PROMPT\nAllow?", complete: true, how: "screen", why: null },
  };
  const bin = join(rootDir, "fake-hc-inbox-style");
  writeFileSync(bin, [
    "#!/usr/bin/env node",
    'import { createInterface } from "node:readline";',
    `const results = ${JSON.stringify(results)};`,
    "if (process.argv[2] !== 'connect') process.exit(2);",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    "  const call = line.trim() === '' ? null : JSON.parse(line);",
    "  if (call !== null && Object.hasOwn(results, call.method)) {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: call.id, result: results[call.method] }) + '\\n');",
    "  }",
    "});",
    "",
  ].join("\n"), { encoding: "utf8", mode: 0o755 });
  return bin;
}

async function startInboxServer(rootDir: string): Promise<RunningServer> {
  const fakeHcBin = writeFakeHc(rootDir);
  const outDir = join(rootDir, "board-dist");
  await viteBuild({ root: BOARD_DIR, plugins: [react()], logLevel: "silent", build: { outDir, emptyOutDir: true } });
  return startServer({
    boardDistDir: outDir,
    configOptions: {
      env: {
        ORCA_HOME: join(rootDir, "orca-home"), ORCA_PORT: "0", ORCA_HC_BIN: fakeHcBin, HC_SESSION: "isolated-board-inbox-style-402",
        XDG_RUNTIME_DIR: join(rootDir, "xdg-rt"), XDG_DATA_HOME: join(rootDir, "xdg-data"),
      },
    },
  });
}

async function openInbox(browser: Browser, server: RunningServer, locale: InboxLocale, cardIds: readonly string[]): Promise<Page> {
  const code = parseJson(await ownerCall(server, "POST", "/api/auth/one-time-code"), z.object({ code: z.string() })).code;
  const context = await browser.newContext({ viewport: INBOX_VIEWPORT, locale });
  const page = await context.newPage();
  await page.goto(`${server.baseUrl}/#code=${encodeURIComponent(code)}`);
  await page.getByTestId("project-list").waitFor({ state: "visible", timeout: 8_000 });
  await page.getByTestId("nav-questions-button").click();
  await page.getByTestId("question-inbox-view").waitFor({ state: "visible" });
  for (const id of cardIds) await page.getByTestId(`question-card-${id}`).waitFor({ state: "visible" });
  await page.mouse.move(INBOX_VIEWPORT.width - 1, INBOX_VIEWPORT.height - 1);
  return page;
}

/**
 * Starts the server (seeding the two hook questions) and a browser once, then for each locale opens the board
 * at 1440×900, goes to the question page, waits until all four cards are drawn, parks the mouse in the
 * bottom-right corner and hands the page over.
 */
export async function withQuestionInbox(
  locales: readonly InboxLocale[],
  run: (inbox: QuestionInbox, locale: InboxLocale) => Promise<void>,
): Promise<void> {
  const rootDir = mkdtempSync(join(tmpdir(), "orca-board-inbox-402-"));
  let server: RunningServer | null = null;
  let browser: Browser | null = null;
  try {
    server = await startInboxServer(rootDir);
    const hookToken = issueSeg5HookToken(server);
    const seeded = await seedQuestions(server, hookToken);
    const cardIds = [seeded.approvalId, seeded.askId, OBSERVED_CARD_ID, LOGIN_CARD_ID];
    const executablePath = resolveBoardBrowserExecutable({ bundledExecutablePath: chromium.executablePath() });
    browser = await chromium.launch({ executablePath, headless: true, args: [...CHROMIUM_LAUNCH_ARGS] });
    for (const locale of locales) {
      const page = await openInbox(browser, server, locale, cardIds);
      const cards = (await listInboxCards(server, seeded)).filter((card) => cardIds.includes(card.id));
      await run({ page, server, hookToken, seeded, cards }, locale);
      await page.context().close();
    }
  } finally {
    if (browser !== null) await browser.close();
    if (server !== null) await server.stop();
    rmSync(rootDir, { recursive: true, force: true });
  }
}

