// #221 验收预写：第 6 条。五条目录检查（check:layout、check:deps 里的目录与命名规则）对 tools/ 打开、零报错；
// 在一个主题文件夹里放 x-helpers.ts、在 tools 根上放一个没登记的文件，各变红。
// 全仓零报错在当前工作区进程内真扫全仓；反例探针在带仓库真实规则配置的小样本工作区里进程内执行。
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  OPENED_BLOCKS_FILE,
  REPO_ROOT,
  cleanupWorkDirs,
  createSmallLayoutRepo,
  findListAnchor,
  isListed,
  runRepoFullChecksInProcess,
  runSmallChecksInProcess,
  writeFiles,
} from "../../layout/layout-acceptance.e2e-helper.ts";
import { OPENED_LAYOUT_BLOCKS } from "../../layout/opened-blocks.ts";

const WORK_PREFIX = join(tmpdir(), "orca-acceptance-221-");
const MOD = "export const VALUE = 1;\n";
// 单子列的 11 个主题文件夹之一（主干上已有）。i18n 文件少、预计不拆子文件夹，x-helpers.ts 撞「说不清职责的词」；拆了也会被当成没登记的散文件报出。
const THEME_VIOLATION_FILE = "tools/i18n/x-helpers.ts";
const ROOT_VIOLATION_FILE = "tools/unregistered-entry.ts";
const workDirs: string[] = [];

afterEach(async () => {
  await cleanupWorkDirs(workDirs, WORK_PREFIX);
});

function linesMentioning(output: string, needle: string): string[] {
  return output.split("\n").filter((line) => line.includes(needle));
}

async function checkWithExtraFile(rel: string): Promise<{ failed: boolean; output: string; reported: readonly string[] }> {
  const small = await createSmallLayoutRepo({ prefix: WORK_PREFIX, includeHostRuntime: false });
  workDirs.push(small.work);
  await writeFiles(small.repo, { [rel]: MOD });
  const { failed, output } = await runSmallChecksInProcess(small);
  return { failed, output, reported: linesMentioning(output, rel) };
}

it("第 6 条：tools 登记在 tools/layout/opened-blocks.ts 的已打开块清单里", async () => {
  const anchor = await findListAnchor(REPO_ROOT);
  expect(isListed(anchor, "tools"), `${OPENED_BLOCKS_FILE} 里还没有 "tools" 这一行`).toBe(true);
});

it("第 6 条：tools 打开时，在真仓库上整仓 check:layout 和 check:deps 零报错", async () => {
  const openedBlocks = [...new Set([...OPENED_LAYOUT_BLOCKS, "tools"])];
  const result = await runRepoFullChecksInProcess(openedBlocks);
  expect(result.failed, result.output).toBe(false);
});

it("第 6 条：故意违反——主题文件夹里放 tools/i18n/x-helpers.ts，检查变红并点名这个文件", async () => {
  const result = await checkWithExtraFile(THEME_VIOLATION_FILE);
  expect(result.failed, result.output).toBe(true);
  expect(result.reported, result.output).not.toEqual([]);
});

it("第 6 条：故意违反——tools 根上放一个没登记的 tools/unregistered-entry.ts，检查变红并点名这个文件", async () => {
  const result = await checkWithExtraFile(ROOT_VIOLATION_FILE);
  expect(result.failed, result.output).toBe(true);
  expect(result.reported, result.output).not.toEqual([]);
});
