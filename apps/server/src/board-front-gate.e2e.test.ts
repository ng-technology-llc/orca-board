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

async function verifyIsolationAndUnisolatedBadges(
  page: Page,
  server: RunningServer,
): Promise<void> {
  const banner = page.getByTestId("isolation-alert-banner");
  await banner.waitFor({ state: "visible" });
  expect(await banner.getAttribute("data-isolation-state")).toBe("no_ai_account");
  expect(await banner.textContent()).toContain("AI 够得着你的钥匙");
  expect(await banner.locator("button").count()).toBe(0);

  expect(await page.getByTestId("agent-row-m1:t1").getByTestId("agent-unisolated-badge").textContent()).toBe("未隔离");
  expect(await page.getByTestId("agent-row-m1:t2").getByTestId("agent-unisolated-badge").textContent()).toBe("未隔离");
  expect(await page.getByTestId("agent-row-m2:t3").getByTestId("agent-unisolated-badge").count()).toBe(0);

  server.frontGateService.setIsolationStatuses([
    {
      machineCode: "m2", machineLabel: "orca-ai", state: "self_check_failed",
      checkedAt: "2026-12-07T10:15:00.000Z",
      failedChecks: [{ checkName: "owner_home_access", summary: "home dir readable" }],
      dispatchHalted: true,
    },
  ]);
  await page.getByTestId("isolation-failed-checks-list").waitFor({ state: "visible" });
  expect(await banner.getAttribute("data-isolation-state")).toBe("self_check_failed");
  expect(await banner.locator("button").count()).toBe(0);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await readHtmlOverflow(page)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 800 });

  server.frontGateService.setIsolationStatuses([
    {
      machineCode: "m2", machineLabel: "orca-ai", state: "isolated",
      checkedAt: "2026-12-07T10:16:00.000Z", failedChecks: [], dispatchHalted: false,
    },
  ]);
  await banner.waitFor({ state: "detached" });
}

async function verifyBlockedListSecretAndOwnerApproval(
  page: Page,
  server: RunningServer,
  roleToken: string,
): Promise<void> {
  const secretRes = await triggerGithubComment(server.baseUrl, roleToken, `leak ${E2E_FAKE_SECRET}`);
  expect(secretRes.status).toBe(200);
  expect(secretRes.json["outcome"]).toBe("blocked");
  const secretBlockId = z.string().parse(secretRes.json["blockId"]);

  const privateRes = await triggerGithubComment(server.baseUrl, roleToken, `note ${E2E_FAKE_PRIVATE_WORD}`);
  expect(privateRes.status).toBe(200);
  expect(privateRes.json["outcome"]).toBe("blocked");
  const privateBlockId = z.string().parse(privateRes.json["blockId"]);
  const privateFp = z.string().parse(privateRes.json["contentFingerprint"]);

  // CLI disk credential must be rejected with 403 BOARD_DEVICE_CREDENTIAL_REQUIRED
  const cliAttempt = await fetch(`${server.baseUrl}/api/front-gate/blocked/${encodeURIComponent(privateBlockId)}/approve`, {
    method: "POST",
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${server.ownerToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ expectedFingerprint: privateFp }),
  });
  expect(cliAttempt.status).toBe(403);

  await page.getByTestId("nav-blocked-count").filter({ hasText: "2 条" }).waitFor({ state: "visible" });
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

  // Mobile 390px layout with expanded two-step confirmation panel has zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId(`blocked-approve-open-${privateBlockId}`).click();
  const confirmPanel = page.getByTestId(`blocked-approve-confirm-panel-${privateBlockId}`);
  await confirmPanel.waitFor({ state: "visible" });
  expect(await confirmPanel.textContent()).toContain("本机私人词");
  expect(await confirmPanel.textContent()).toContain(privateFp.slice(0, 12));
  expect(await readHtmlOverflow(page)).toBeLessThanOrEqual(1);

  await page.getByTestId(`blocked-approve-confirm-${privateBlockId}`).click();
  await page.getByTestId("blocked-feedback-banner").filter({ hasText: "已放行这一次" }).waitFor({ state: "visible" });
  await page.getByTestId(`blocked-card-${privateBlockId}`).waitFor({ state: "detached" });

  // Exact same retry succeeds and consumes the one-time approval
  const retryRes = await triggerGithubComment(server.baseUrl, roleToken, `note ${E2E_FAKE_PRIVATE_WORD}`);
  expect(retryRes.status).toBe(200);
  expect(retryRes.json["outcome"]).toBe("completed");

  await page.getByTestId("blocked-filter-all").click();
  await page.getByTestId(`blocked-status-note-${privateBlockId}`).filter({ hasText: "已使用" }).waitFor({ state: "visible" });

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

it("verifies front-gate blocked list, secret non-approvable guard, owner two-step approval, isolation red banner, unisolated badges, and mobile layout end to end", async () => {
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

    await verifyIsolationAndUnisolatedBadges(page, server);
    await verifyBlockedListSecretAndOwnerApproval(page, server, roleToken);
  } finally {
    if (browser !== null) await browser.close();
    await server.stop();
  }
});
