import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  parseJson,
} from "@orca-board/contract";
import react from "@vitejs/plugin-react";
import { chromium, type Browser, type Page } from "playwright-core";
import { build as viteBuild } from "vite";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import {
  CHROMIUM_LAUNCH_ARGS,
  resolveBoardBrowserExecutable,
} from "./board-browser-test-fixture.ts";
import {
  E2E_FAKE_PRIVATE_WORD,
  E2E_FAKE_SECRET,
  E2E_PROJECT_ID,
  createFrontGateBrowserFixture,
  registerE2eRepoAndIssueWorkerToken,
  triggerGithubComment,
} from "./board-front-gate-test-fixture.ts";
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
      [AUTHORIZATION_HEADER]: `Bearer ${server.ownerToken}`,
    },
  });
  expect(res.status).toBe(200);
  return parseJson(await res.text(), z.object({ code: z.string() })).code;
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

async function verifyFailClosedUnisolatedBadges(page: Page): Promise<void> {
  // Fail-closed badges: m1 manual (m1:t1), m1 degraded (m1:t2), m1 forged ai_account label (m1:t5),
  // m2 label-only without authoritative role (m2:t6), and remote unlabeled (m3:t4) ALL show 未隔离;
  // ONLY authoritative hub_role_instances ai_account on m2 (m2:t3) has no 未隔离 badge.
  expect(await page.getByTestId("agent-row-m1:t1").getByTestId("agent-unisolated-badge").textContent()).toBe("未隔离");
  expect(await page.getByTestId("agent-row-m1:t2").getByTestId("agent-unisolated-badge").textContent()).toBe("未隔离");
  expect(await page.getByTestId("agent-row-m1:t5").getByTestId("agent-unisolated-badge").textContent()).toBe("未隔离");
  expect(await page.getByTestId("agent-row-m2:t6").getByTestId("agent-unisolated-badge").textContent()).toBe("未隔离");
  expect(await page.getByTestId("agent-row-m3:t4").getByTestId("agent-unisolated-badge").textContent()).toBe("未隔离");
  expect(await page.getByTestId("agent-row-m2:t3").getByTestId("agent-unisolated-badge").count()).toBe(0);

  await page.getByTestId("agent-open-m1:t5").click();
  await page.getByTestId("conversation-unisolated-badge").waitFor({ state: "visible" });
  await page.getByTestId("detail-back-button").click();
}

async function approveBottomCardOnMobileViewport(params: {
  readonly page: Page;
  readonly width: number;
  readonly height: number;
  readonly blockId: string;
  readonly expectedFpPrefix: string;
}): Promise<void> {
  const { page, width, height, blockId, expectedFpPrefix } = params;
  await page.setViewportSize({ width, height });
  expect(await readHtmlOverflow(page)).toBeLessThanOrEqual(1);

  const openBtn = page.getByTestId(`blocked-approve-open-${blockId}`);
  await openBtn.scrollIntoViewIfNeeded();
  await openBtn.click();
  const confirmPanel = page.getByTestId(`blocked-approve-confirm-panel-${blockId}`);
  await confirmPanel.waitFor({ state: "visible" });
  expect(await confirmPanel.textContent()).toContain("本机私人词");
  expect(await confirmPanel.textContent()).toContain(expectedFpPrefix);
  expect(await readHtmlOverflow(page)).toBeLessThanOrEqual(1);

  const confirmBtn = page.getByTestId(`blocked-approve-confirm-${blockId}`);
  await confirmBtn.scrollIntoViewIfNeeded();
  await confirmBtn.click();
  await page.getByTestId("blocked-feedback-banner").filter({ hasText: "已放行这一次" }).waitFor({ state: "visible" });
  await page.getByTestId(`blocked-card-${blockId}`).waitFor({ state: "detached" });
}

async function verifyBlockedListAndMobileScrollApproval(
  page: Page,
  server: RunningServer,
  roleToken: string,
): Promise<void> {
  // Seed 4 pending items so cards overflow vertically and bottom cards require scrolling
  const privateBottom375 = await triggerGithubComment(server.baseUrl, roleToken, `note-375 ${E2E_FAKE_PRIVATE_WORD}`);
  const privateBottom390 = await triggerGithubComment(server.baseUrl, roleToken, `note-390 ${E2E_FAKE_PRIVATE_WORD}`);
  const secret1 = await triggerGithubComment(server.baseUrl, roleToken, `leak-1 ${E2E_FAKE_SECRET}`);
  const secret2 = await triggerGithubComment(server.baseUrl, roleToken, `leak-2 ${E2E_FAKE_SECRET}`);
  expect(secret1.json["outcome"]).toBe("blocked");
  expect(secret2.json["outcome"]).toBe("blocked");
  const secretBlockId = z.string().parse(secret1.json["blockId"]);
  const blockId390 = z.string().parse(privateBottom390.json["blockId"]);
  const fp390 = z.string().parse(privateBottom390.json["contentFingerprint"]);
  const blockId375 = z.string().parse(privateBottom375.json["blockId"]);
  const fp375 = z.string().parse(privateBottom375.json["contentFingerprint"]);

  // CLI disk credential must be rejected with 403 BOARD_DEVICE_CREDENTIAL_REQUIRED
  const cliAttempt = await fetch(`${server.baseUrl}/api/front-gate/blocked/${encodeURIComponent(blockId390)}/approve`, {
    method: "POST",
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${server.ownerToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ expectedFingerprint: fp390 }),
  });
  expect(cliAttempt.status).toBe(403);

  await page.getByTestId("nav-blocked-count").filter({ hasText: "4 条" }).waitFor({ state: "visible" });
  await page.getByTestId("nav-blocked-button").click();
  await page.getByTestId("blocked-list-view").waitFor({ state: "visible" });

  // Secret block has NO approve button; raw secret and private word never appear in DOM or storage
  const secretCard = page.getByTestId(`blocked-card-${secretBlockId}`);
  await secretCard.waitFor({ state: "visible" });
  expect(await secretCard.getByTestId(`blocked-approve-open-${secretBlockId}`).count()).toBe(0);
  expect(await secretCard.getByTestId(`blocked-non-approvable-notice-${secretBlockId}`).textContent()).toContain("密钥");

  const bodyText = await page.locator("body").innerText();
  expect(bodyText).not.toContain(E2E_FAKE_SECRET);
  expect(bodyText).not.toContain(E2E_FAKE_PRIVATE_WORD);

  // Mobile 390x844 and 375x667: scroll to bottom blocked card & complete two-step approval
  await approveBottomCardOnMobileViewport({
    page, width: 390, height: 844, blockId: blockId390, expectedFpPrefix: fp390.slice(0, 12),
  });
  await approveBottomCardOnMobileViewport({
    page, width: 375, height: 667, blockId: blockId375, expectedFpPrefix: fp375.slice(0, 12),
  });

  // Exact same retry succeeds and consumes the one-time approval
  const retryRes = await triggerGithubComment(server.baseUrl, roleToken, `note-375 ${E2E_FAKE_PRIVATE_WORD}`);
  expect(retryRes.status).toBe(200);
  expect(retryRes.json["outcome"]).toBe("completed");

  await page.getByTestId("blocked-filter-all").click();
  await page.getByTestId(`blocked-status-note-${blockId375}`).filter({ hasText: "已使用" }).waitFor({ state: "visible" });

  // Bilingual switch and storage privacy check
  await page.getByTestId("locale-toggle").click();
  await page.getByText("Front-Gate Blocked Items").waitFor({ state: "visible" });
  const storageDump = JSON.stringify((await page.context().storageState()).origins);
  expect(storageDump).not.toContain(E2E_FAKE_SECRET);
  expect(storageDump).not.toContain(E2E_FAKE_PRIVATE_WORD);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("verifies front-gate blocked list, secret non-approvable guard, fail-closed unisolated badges, and 390x844 & 375x667 mobile scroll end to end", async () => {
  const rootDir = makeTempDir("orca-board-fg-e2e-");
  const distDir = join(rootDir, "board-dist");
  const fixture = createFrontGateBrowserFixture(rootDir);
  await viteBuild({
    root: BOARD_DIR, plugins: [react()], logLevel: "silent",
    build: { outDir: distDir, emptyOutDir: true },
  });

  const server = await startServer({
    boardDistDir: distDir,
    configOptions: {
      env: {
        ORCA_HOME: fixture.orcaHome, ORCA_PORT: "0", ORCA_HC_BIN: fixture.fakeHcBin,
        ORCA_BOARD_PRIVATE_GITLEAKS: fixture.privateCfgPath,
        HC_SESSION: "isolated-board-fg-e2e-98",
        XDG_RUNTIME_DIR: join(rootDir, "xdg-rt"),
        XDG_DATA_HOME: join(rootDir, "xdg-data"),
      },
      homeDir: "/home/virtual-board-98-owner",
    },
    projectResolver: {
      resolveProject: () => Promise.resolve({ id: E2E_PROJECT_ID, kind: "remote_repo", machineCode: null, name: "alpha-repo" }),
      clearCache: () => undefined,
    },
    frontGatePorts: {
      githubCli: { execute: ({ repo, operation }) => Promise.resolve({ ok: true, data: { repo, action: operation.action } }) },
    },
  });

  let browser: Browser | null = null;
  try {
    const roleToken = registerE2eRepoAndIssueWorkerToken(server);
    const code = await mintOneTimeCode(server);
    const executablePath = resolveBoardBrowserExecutable({ bundledExecutablePath: chromium.executablePath() });
    browser = await chromium.launch({ executablePath, headless: true, args: [...CHROMIUM_LAUNCH_ARGS] });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
    const page = await context.newPage();

    await page.goto(`${server.baseUrl}/#code=${encodeURIComponent(code)}`);
    await page.getByTestId("project-list").waitFor({ state: "visible" });
    expect(page.url()).toBe(`${server.baseUrl}/`);

    await verifyFailClosedUnisolatedBadges(page);
    await verifyBlockedListAndMobileScrollApproval(page, server, roleToken);
  } finally {
    if (browser !== null) await browser.close();
    await server.stop();
  }
});
