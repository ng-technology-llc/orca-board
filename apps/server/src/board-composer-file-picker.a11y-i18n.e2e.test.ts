import type { Page, Response } from "playwright-core";
import { expect, it } from "vitest";
import {
  clearComposer,
  commandList,
  gate,
  readComposer,
  typeInComposer,
  visibleStrings,
} from "./board-composer-slash-picker-page-test-fixture.ts";
import { REPO_FILES, withFileBoard, type FilesAnswer, type PickerLocale } from "./board-composer-file-picker-test-fixture.ts";
import {
  filesUnavailablePrefix,
  insertedFor,
  readFileOptions,
  waitForFiles,
} from "./board-composer-file-picker-page-test-fixture.ts";

// #517 验收标准第 10、11 条：读屏属性跟「/」一样；中英文两种界面下列表里的固定文字（读取中、没有匹配、出错和重试、
// 不在仓库里）都从词典来，英文界面没有中文。第 11 条比的是「状态出现后页面上新多出来的文字」，去掉文件路径本身。
const CJK_RE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;
const LATIN_RE = /[A-Za-z]/u;

it("验收 10 读屏：列表打开时发话框 combobox、aria-expanded=true，列表 listbox、条目 option，aria-activedescendant 指向高亮的那条", async () => {
  await withFileBoard({}, async (board) => {
    const { page } = board;
    await typeInComposer(page, "@");
    await commandList(page).waitFor({ state: "visible" });
    await waitForFiles(page, (files) => files.includes("README.md"), "列表列出文件");

    const open = await readComposer(page);
    expect.soft(open.role, "发话框的 role 是 combobox").toBe("combobox");
    expect.soft(open.expanded, "发话框的 aria-expanded 是 true").toBe("true");
    expect.soft(await commandList(page).count(), "有一个看得见的 role=listbox").toBe(1);

    const start = await readFileOptions(page);
    expect.soft(start.options.every((o) => o.file !== null), "列表里每个 option 都是一个文件").toBe(true);
    const ids = start.options.map((o) => o.id);
    expect(ids.every((id) => id !== ""), "每条 option 都有 id（aria-activedescendant 要靠它指）").toBe(true);
    const startIndex = open.activeDescendant === null ? -1 : ids.indexOf(open.activeDescendant);
    const noneOrOption = open.activeDescendant === null || open.activeDescendant === "" || startIndex >= 0;
    expect.soft(noneOrOption, `打开时 aria-activedescendant 要么没有、要么指着列表里的一条（实际：${String(open.activeDescendant)}）`).toBe(true);

    await page.keyboard.press("ArrowDown");
    const expectedIndex = startIndex < 0 ? 0 : startIndex + 1;
    expect((await readComposer(page)).activeDescendant, "按↓后 aria-activedescendant 指向下一条").toBe(ids[expectedIndex]);

    const picked = start.options[expectedIndex]?.file ?? "";
    await page.keyboard.press("Enter");
    const after = await readComposer(page);
    expect(after.value, "回车选中的正是 aria-activedescendant 指着的那条").toBe(insertedFor(board.repoRoot, picked));
    expect.soft(after.expanded, "选中后 aria-expanded 不再是 true").not.toBe("true");
  });
});

const isFileData = (s: string, repoRoot: string): boolean =>
  s.includes(repoRoot) || REPO_FILES.some((path) => path.includes(s) || s.includes(path)) || s.startsWith("@");
const minus = (after: readonly string[], before: readonly string[]): readonly string[] => after.filter((s) => !before.includes(s));

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((s) => b.includes(s));

/** 等某个 AI 的文件清单请求回包（放行给真后台时也是等到真的回包，不是只等发出）；query 不给就不看 query。要在打字之前调用。 */
function filesResponse(page: Page, agentId: string, query?: string): Promise<Response> {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return decodeURIComponent(url.pathname) === `/api/agents/${agentId}/files` && (query === undefined || (url.searchParams.get("query") ?? "") === query);
  }, { timeout: 5_000 });
}

/**
 * 等 ready 把页面带到某个状态，返回跟 before 相比新多出来的看得见的文字（不含文件路径）。
 * 给了 loading（读取中那时新多出来的固定文字）时，还要等页面离开读取中（新文字跟 loading 不再是同一组）才采样。
 */
async function newFixedStrings(
  page: Page, repoRoot: string, before: readonly string[], ready: () => Promise<void>, loading?: readonly string[],
): Promise<readonly string[]> {
  await ready();
  await expect.poll(async () => minus(await visibleStrings(page), before).length, { message: "页面上出现了新文字", timeout: 3_000 }).toBeGreaterThan(0);
  const fixed = async (): Promise<readonly string[]> => minus(await visibleStrings(page), before).filter((s) => !isFileData(s, repoRoot));
  if (loading !== undefined) {
    let last: readonly string[] = [];
    await expect.poll(async () => {
      last = await fixed();
      return last.length > 0 && !sameSet(last, loading);
    }, { message: `回包后页面离开读取中 (last seen: ${JSON.stringify(last)})`, timeout: 3_000 }).toBe(true);
  }
  return fixed();
}

function expectLocale(locale: PickerLocale, strings: readonly string[], state: string, zhWord: string | null): void {
  if (locale === "zh-CN") {
    if (zhWord !== null) expect.soft(strings.some((s) => s.includes(zhWord)), `中文界面${state}时有「${zhWord}」（实际：${JSON.stringify(strings)}）`).toBe(true);
    return;
  }
  expect.soft(strings.filter((s) => CJK_RE.test(s)), `英文界面${state}时没有中文`).toEqual([]);
  expect.soft(strings.some((s) => LATIN_RE.test(s)), `英文界面${state}时有英文固定文字（实际：${JSON.stringify(strings)}）`).toBe(true);
}

it("验收 11 中英文：两种语言下读取中、没有匹配、出错和重试、不在仓库里的文字都从词典来，英文界面没有中文", async () => {
  let phase: "loading" | "error" = "loading";
  let held = gate<FilesAnswer>();
  const answer = ({ refresh }: { readonly refresh: boolean }): FilesAnswer | Promise<FilesAnswer> =>
    (phase === "loading" ? held.promise : refresh ? "pass" : { unavailable: "git_command_failed" });
  await withFileBoard({ locales: ["zh-CN", "en"], answer }, async (board, locale) => {
    const { page, repoRoot } = board;
    // 读取中：清单请求压着不回。
    const baseline = await visibleStrings(page);
    const loading = await newFixedStrings(page, repoRoot, baseline, () => typeInComposer(page, "@"));
    expectLocale(locale, loading, "读取中", "读取中");

    // 没有匹配：放行给真后台。
    held.open("pass");
    await clearComposer(page);
    const noMatch = await newFixedStrings(page, repoRoot, baseline, async () => {
      const answered = filesResponse(page, board.agentId("claude"), "zzqx");
      await typeInComposer(page, "@zzqx");
      await answered;
      await expect.poll(async () => (await readFileOptions(page)).options.length, { message: "没有匹配时一条都不列", timeout: 5_000 }).toBe(0);
    }, loading);
    expectLocale(locale, noMatch, "没有匹配", "没有匹配的文件");

    // 出错：词典里的报错和「重试」。
    phase = "error";
    await board.reopen();
    const message = await filesUnavailablePrefix(locale);
    const errorBase = await visibleStrings(board.page);
    const error = await newFixedStrings(board.page, repoRoot, errorBase, async () => {
      await typeInComposer(board.page, "@");
      await board.page.getByText(message).first().waitFor({ state: "visible" });
    });
    expectLocale(locale, error, "出错", "重试");
    expect.soft(error.some((s) => s.includes(message)), `${locale} 出错时显示词典里的报错（实际：${JSON.stringify(error)}）`).toBe(true);
    expect.soft(error.some((s) => !s.includes(message) && LATIN_RE.test(s) === (locale === "en")), `${locale} 出错时除了报错还有「重试」`).toBe(true);

    // 不在仓库里：file-plain 这个 AI（真后台）。
    phase = "loading";
    held = gate<FilesAnswer>();
    held.open("pass");
    await board.openAgent("plain");
    const plainBase = await visibleStrings(board.page);
    expectLocale(locale, await newFixedStrings(board.page, repoRoot, plainBase, async () => {
      const answered = filesResponse(board.page, board.agentId("plain"));
      await typeInComposer(board.page, "@");
      await expect.poll(() => board.filesCalls().some((c) => c.agentId === board.agentId("plain")), { message: "问了 file-plain 的文件", timeout: 3_000 }).toBe(true);
      await answered;
    }, loading), "不在仓库里", null);
    phase = "loading";
    held = gate<FilesAnswer>();
  });
});
