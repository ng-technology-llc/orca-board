// #243 验收预写：4b⑧ 取证全程 0 次在交办人侧工作目录执行 git/测试子进程。
// 做法：把 node:child_process（连同不带前缀的 child_process）整个换成「记一笔就抛错」的替身，再跑合入门的放行和各类拒绝、
// 以及封存预检；断言替身一次都没被调到。另查本模块目录下的非测试源文件都不引 child_process。
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GithubRepoSlugSchema } from "@orca-board/contract";
import { expect, it, vi } from "vitest";
import { createGithubCliAdapter } from "../../../adapters/front-gate/github-cli-adapter.ts";
import { fakeSha } from "./merge-gate-fake-shapes-test-fixture.ts";
import {
  SEALED_TEST_PATH,
  SUITE,
  addMatrixChecks,
  baselineScenario,
  removeChecks,
  runGate,
  useCommitChain,
  useManyFiles,
  type GateScenario,
} from "./merge-gate-scenario-test-fixture.ts";
import { preflightSealedTests } from "./seal-preflight.ts";

const spawnGuard = vi.hoisted(() => {
  const calls: string[] = [];
  const wrap = (actual: Record<string, unknown>): Record<string, unknown> => {
    const wrapped: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(actual)) {
      wrapped[key] =
        typeof value === "function"
          ? (...args: unknown[]): never => {
              calls.push(`${key}(${args.map((arg) => String(arg)).join(" ")})`);
              throw new Error(`child_process.${key} must not be called during merge gate evidence collection`);
            }
          : value;
    }
    return { ...wrapped, default: wrapped };
  };
  return { calls, wrap };
});

vi.mock("node:child_process", async (importOriginal) => spawnGuard.wrap(await importOriginal<Record<string, unknown>>()));
vi.mock("child_process", async (importOriginal) => spawnGuard.wrap(await importOriginal<Record<string, unknown>>()));

const SCENARIOS: readonly { readonly label: string; readonly build: () => GateScenario }[] = [
  { label: "放行", build: baselineScenario },
  {
    label: "封存测试被改",
    build: () => {
      const s = baselineScenario();
      s.state.treeFiles = s.state.treeFiles.map((f) => (f.path === SEALED_TEST_PATH ? { ...f, mode: "100755" } : f));
      return s;
    },
  },
  { label: "PR 头漂移", build: () => withDrift() },
  { label: "guard 缺失", build: () => withRemovedSuite(SUITE.guardTarget) },
  { label: "未完成检查", build: () => withQueuedLint() },
  { label: "105 条检查", build: () => withMatrix() },
  { label: "105 个文件", build: () => withManyFiles() },
  { label: "105 个提交、首个没登记", build: () => withUnregisteredFirstCommit() },
];

function withDrift(): GateScenario {
  const s = baselineScenario();
  s.state.headAfterEvidence = fakeSha("drifted");
  return s;
}

function withRemovedSuite(suiteId: number): GateScenario {
  const s = baselineScenario();
  removeChecks(s, (run) => run.suiteId === suiteId);
  return s;
}

function withQueuedLint(): GateScenario {
  const s = baselineScenario();
  s.state.checkRuns.push({ name: "lint", status: "queued", conclusion: null, suiteId: SUITE.ciPullRequest });
  return s;
}

function withMatrix(): GateScenario {
  const s = baselineScenario();
  addMatrixChecks(s, 100);
  return s;
}

function withManyFiles(): GateScenario {
  const s = baselineScenario();
  useManyFiles(s, 105, null);
  return s;
}

function withUnregisteredFirstCommit(): GateScenario {
  const s = baselineScenario();
  const commits = useCommitChain(s, 105);
  s.registered = s.registered.filter((row) => row.sha !== commits[0]?.sha);
  return s;
}

it("#243 4b⑧ 自检：替身确实接管了 child_process（项目里真会起 gh 的适配器一调就被记下）", async () => {
  const before = spawnGuard.calls.length;
  const adapter = createGithubCliAdapter({ ghBin: "/nonexistent/orca-merge-gate-test-gh", env: {} });
  await expect(
    adapter.execute({ repo: GithubRepoSlugSchema.parse("test-owner/test-repo"), operation: { action: "repo_view" } }),
  ).rejects.toThrow(/must not be called/u);
  expect(spawnGuard.calls.length).toBeGreaterThan(before);
  spawnGuard.calls.length = before;
});

it.each(SCENARIOS)("#243 4b⑧ 合入门取证（$label）全程 0 次起子进程", async ({ build }) => {
  spawnGuard.calls.length = 0;
  await runGate(build());
  expect(spawnGuard.calls).toEqual([]);
});

it("#243 4b⑧ 封存预检（放行与拒绝）全程 0 次起子进程", async () => {
  spawnGuard.calls.length = 0;
  await Promise.resolve(preflightSealedTests({ testPaths: [SEALED_TEST_PATH], allowedPaths: ["apps/server/src/demo/widget.ts"], maxFiles: 3 }));
  await Promise.resolve(preflightSealedTests({ testPaths: ["tools/demo/widget.test.ts"], allowedPaths: [], maxFiles: 3 }));
  expect(spawnGuard.calls).toEqual([]);
});

it("#243 4b⑧ 本模块目录下的非测试源文件都不引 child_process", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const sources = readdirSync(dir).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith("-test-fixture.ts"),
  );
  expect(sources).toEqual(expect.arrayContaining(["merge-gate-evidence.ts", "seal-preflight.ts"]));
  const offenders = sources.filter((name) => /\bchild_process\b/u.test(readFileSync(join(dir, name), "utf8")));
  expect(offenders).toEqual([]);
});
