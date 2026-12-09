// #195 验收预写：第 1、5 条（按块打开）。第 1 条的「主干零报错」在当前真实仓库上进程内跑全仓 checkLayout 和 dependency-cruiser；
// 其余在小的临时工作区里用仓库真实规则跑进程内检查（不再反复拷贝 tools/ 和起子进程）。
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  cleanupWorkDirs,
  createSmallLayoutRepo,
  findListAnchor,
  isListed,
  openBlocksInTempRepo,
  runRepoFullChecksInProcess,
  runSmallChecksInProcess,
  writeFiles,
} from "../testing/fixtures/layout-acceptance.e2e-helper.ts";

const WORK_PREFIX = join(tmpdir(), "orca-acceptance-195-");
const workDirs: string[] = [];

afterEach(async () => {
  await cleanupWorkDirs(workDirs, WORK_PREFIX);
});

function linesMentioning(output: string, needle: string): string[] {
  return output.split("\n").filter((line) => line.includes(needle));
}

async function pickUnopenedBlock(repo: string, candidates: readonly string[]): Promise<string> {
  const anchor = await findListAnchor(repo);
  const block = candidates.find((candidate) => !isListed(anchor, candidate));
  if (block === undefined) throw new Error(`候选块都已打开，本条该随 #160 最后一步一起改：${candidates.join("、")}`);
  return block;
}

const MOD = "export const VALUE = 1;\n";
const UNOPENED_CANDIDATES = ["packages/outbound-args", "packages/leak-scan", "packages/contract", "apps/cli", "apps/board", "apps/server"];

it("第 1 条：主干（本仓库现状）上 check:layout 和 check:deps 零报错", async () => {
  const result = await runRepoFullChecksInProcess();
  expect(result.failed, result.output).toBe(false);
});

it("第 1 条：host-runtime 已打开——components/ 放进 host-runtime 变红；同样放进没打开的 apps/server 不查、照样绿", async () => {
  const small = await createSmallLayoutRepo({ prefix: WORK_PREFIX, includeHostRuntime: true });
  workDirs.push(small.work);
  await writeFiles(small.repo, { "apps/server/src/components/port-view.ts": MOD });
  const unopened = await runSmallChecksInProcess(small);
  expect(unopened.failed, unopened.output).toBe(false);
  await writeFiles(small.repo, { "packages/host-runtime/src/components/port-view.ts": MOD });
  const opened = await runSmallChecksInProcess(small);
  expect(opened.failed, opened.output).toBe(true);
  expect(opened.output).toContain("host-runtime/src/components");
  expect(linesMentioning(opened.output, "apps/server/src/components")).toEqual([]);
});

it("第 5 条：照 host-runtime 那行在已打开块清单里加一行，新块立刻开始查（同一个 -utils 文件从不报变成报）", async () => {
  const small = await createSmallLayoutRepo({ prefix: WORK_PREFIX, includeHostRuntime: true });
  workDirs.push(small.work);
  const block = await pickUnopenedBlock(small.repo, UNOPENED_CANDIDATES);
  await writeFiles(small.repo, { [`${block}/src/sample-utils.ts`]: MOD });
  const before = await runSmallChecksInProcess(small);
  expect(before.failed, before.output).toBe(false);
  expect(linesMentioning(before.output, "sample-utils")).toEqual([]);
  await openBlocksInTempRepo(small, [block]);
  const after = await runSmallChecksInProcess(small);
  expect(after.failed, after.output).toBe(true);
  expect(after.output).toContain(`${block}/src/sample-utils`);
});
