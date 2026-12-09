// #299 验收测试：第 3 条（看板里隔离相关的代码删干净）、第 5 条里「删掉的测试只限测被删代码的」（守护用，现在就该过）。
// 只看文件在不在、文件里有什么字，不管怎么删的。
// 放在后台这边：要读文件，看板目录不许引 Node 内置模块；tools/ 是受保护路径，普通单的 PR 碰不得。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const BOARD_SRC = "apps/board/src";
const FORBIDDEN_TOKENS = ["isolationMode", "ai-account", "unisolated", "Unisolated"] as const;

function listFilesRecursively(relDir: string): string[] {
  return readdirSync(join(REPO_ROOT, relDir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) return listFilesRecursively(rel);
    return entry.isFile() ? [rel] : [];
  });
}

// 测试代码：测试文件本身、testing/ 目录（本仓库约定的只放测试辅助的目录）、*-test-fixture 夹具。
function isTestCode(rel: string): boolean {
  return /\.test\.tsx?$/u.test(rel) || /(?:^|\/)testing\//u.test(rel) || /-test-fixture\.tsx?$/u.test(rel);
}

it("第 3 条：apps/board/src/ai-account/ 不存在", () => {
  expect(existsSync(join(REPO_ROOT, BOARD_SRC, "ai-account"))).toBe(false);
});

it("第 3 条：apps/board/src 下非测试代码搜不到 isolationMode、ai-account、unisolated、Unisolated", () => {
  const sourceFiles = listFilesRecursively(BOARD_SRC).filter((rel) => !isTestCode(rel));
  expect(sourceFiles.length, "没找到看板源码，测试没测到东西").toBeGreaterThan(10);
  const hits = sourceFiles.flatMap((rel) =>
    readFileSync(join(REPO_ROOT, rel), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        FORBIDDEN_TOKENS.filter((token) => line.includes(token)).map(
          (token) => `${rel}:${String(index + 1)} 含 ${token}`,
        ),
      ),
  );
  expect(hits).toEqual([]);
});

// 主干 5953e1c 上测被删代码的测试文件：只有这几份可以删。
const DELETABLE_TEST_FILES = [
  "apps/board/src/ai-account/IsolationBanner.test.tsx",
  "apps/board/src/ai-account/isolation-state.test.ts",
  "apps/board/src/ai-account/use-isolation-status.test.tsx",
  "apps/board/src/agents/AgentRow.unisolated.test.tsx",
  "apps/server/src/board-isolation.e2e.test.ts",
] as const;

// 主干 5953e1c 上必须还在的测试文件：看板全部其余测试、i18n 测试、后台测看板的测试，
// 以及后台、命令行、接口包里提到隔离的测试（单子写明不动后台、命令行和接口包）。
const KEPT_TEST_FILES = [
  "apps/board/src/agents/board-store.test.ts",
  "apps/board/src/agents/event-stream.test.ts",
  "apps/board/src/conversation/messages/line-diff.test.ts",
  "apps/board/src/conversation/session/conversation-store.test.ts",
  "apps/board/src/conversation/session/conversation-stream.test.ts",
  "apps/board/src/front-gate/front-gate-store.test.ts",
  "apps/board/src/pairing/auth.test.ts",
  "apps/board/src/questions/question-store.test.ts",
  "apps/board/src/shared/api-client.test.ts",
  "apps/board/src/terminals/terminal-sanitizer.test.ts",
  "apps/board/src/testing/BoardApp.auth-and-status.test.tsx",
  "apps/board/src/testing/BoardApp.composer-and-sanitizer.test.tsx",
  "apps/board/src/testing/BoardApp.conversation-and-terminals.test.tsx",
  "apps/board/src/testing/BoardApp.errors.test.tsx",
  "apps/board/src/testing/BoardApp.questions-inbox.test.tsx",
  "apps/board/src/testing/BoardApp.test.tsx",
  "apps/board/src/testing/ConversationScrollAndAuth.test.tsx",
  "apps/board/src/testing/FrontGateBoard.test.tsx",
  "packages/i18n/src/i18n.test.ts",
  "apps/server/src/board-browser-test-fixture.test.ts",
  "apps/server/src/board.e2e.test.ts",
  "apps/server/src/board-front-gate.e2e.test.ts",
  "apps/server/src/board-isolation-restart.integration.test.ts",
  "apps/server/src/board-seg3.e2e.test.ts",
  "apps/server/src/board-seg5.e2e.test.ts",
  "apps/cli/src/agents/run-command.test.ts",
  "apps/cli/src/testing/data-location.acceptance.test.ts",
  "apps/server/src/adapters/data-location.acceptance.test.ts",
  "apps/server/src/adapters/data-location-source.acceptance.test.ts",
  "apps/server/src/adapters/sqlite-isolation.test.ts",
  "apps/server/src/adapters/sqlite-role-runtime.test.ts",
  "apps/server/src/adapters/sqlite/sqlite-role-slot-migration.acceptance.test.ts",
  "apps/server/src/isolation.forged-probe.integration.test.ts",
  "apps/server/src/isolation.integration.test.ts",
  "apps/server/src/role-spawn.integration.test.ts",
  "apps/server/src/role-spawn-review-regressions.integration.test.ts",
  "apps/server/src/segment5.e2e.test.ts",
  "apps/server/src/segment5.integration.test.ts",
  "apps/server/src/service/agent-launch-isolation.test.ts",
  "apps/server/src/service/board-isolation.test.ts",
  "apps/server/src/service/hub/runtime/role-runtime-review-regressions.test.ts",
  "apps/server/src/service/hub/runtime/role-runtime.test.ts",
  "apps/server/src/service/hub/runtime/role-runtime-verify-failover.test.ts",
  "apps/server/src/service/hub/runtime/role-slots/role-slot-classification.acceptance.test.ts",
  "apps/server/src/service/hub/runtime/role-slots/role-slot-reconcile.acceptance.test.ts",
  "apps/server/src/service/hub/runtime/role-slots/role-slot-wait.acceptance.test.ts",
  "apps/server/src/service/hub/runtime/role-slots/slot-world.test.ts",
  "apps/server/src/service/isolation/isolation-service.test.ts",
  "apps/server/src/service/isolation/probe-fail-closed.test.ts",
  "apps/server/src/service/isolation/probe-script.integration.test.ts",
  "packages/contract/src/agents/schemas.test.ts",
  "packages/contract/src/front-gate/isolation.test.ts",
  "packages/contract/src/hub/hub-contract.test.ts",
  "packages/contract/src/roles/roles.quota.test.ts",
  "packages/contract/src/testing/hub-access-and-privacy-invariants.test.ts",
] as const;

it("第 5 条（守护）：删掉的测试文件只限测被删代码的那几份，看板其余测试和后台、命令行、接口包里涉及隔离的测试文件都还在", () => {
  const missing = KEPT_TEST_FILES.filter((rel) => !existsSync(join(REPO_ROOT, rel)));
  expect(missing).toEqual([]);
  const boardTestsOnMain = [...KEPT_TEST_FILES, ...DELETABLE_TEST_FILES].filter((rel) => rel.startsWith(`${BOARD_SRC}/`));
  expect(boardTestsOnMain.length, "名单要覆盖主干上看板的全部 22 份测试").toBe(22);
});
