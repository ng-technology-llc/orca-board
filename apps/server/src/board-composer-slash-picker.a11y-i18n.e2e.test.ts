import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import {
  clearComposer,
  commandList,
  gate,
  readComposer,
  readOptions,
  typeInComposer,
  unavailableMessagePrefix,
  visibleStrings,
} from "./board-composer-slash-picker-page-test-fixture.ts";
import {
  PICKER_COMMANDS,
  withPickerBoard,
  type PickerLocale,
  type SlashAnswer,
} from "./board-composer-slash-picker-test-fixture.ts";

// #450 验收标准第 9、10 条：读屏属性；中英文两种界面下列表里的固定文字（读取中、没有匹配、重试、刷新、内置）。
// 第 10 条比的是「列表出现后页面上新多出来的文字」（文字节点和看得见元素的 aria-label / title），去掉命令本身的名字、参数提示和描述。
const NAMES = PICKER_COMMANDS.map((c) => c.name);
const CJK_RE = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/u;
const LATIN_RE = /[A-Za-z]/u;
const COMMAND_TEXTS = PICKER_COMMANDS.map((c) => `/${c.name} ${c.argumentHint ?? ""} ${c.description}`);

const isCommandData = (s: string): boolean => COMMAND_TEXTS.some((text) => text.includes(s));
const minus = (after: readonly string[], before: readonly string[]): readonly string[] => after.filter((s) => !before.includes(s));
const shown = (strings: readonly string[]): string => JSON.stringify(strings);

it("验收 9 读屏：列表打开时发话框 role=combobox、aria-expanded=true，列表 role=listbox、每条是 option，aria-activedescendant 指向高亮的那条", async () => {
  await withPickerBoard({}, async ({ page }) => {
    await typeInComposer(page, "/");
    await commandList(page).waitFor({ state: "visible" });
    await commandList(page).getByRole("option").first().waitFor({ state: "visible" });

    const open = await readComposer(page);
    expect.soft(open.role, "发话框的 role 是 combobox").toBe("combobox");
    expect.soft(open.expanded, "发话框的 aria-expanded 是 true").toBe("true");
    expect.soft(await commandList(page).count(), "有一个看得见的 role=listbox").toBe(1);
    expect.soft(await commandList(page).getByRole("option").count(), "列表里每条命令都是 role=option").toBe(PICKER_COMMANDS.length);

    const start = await readOptions(page, NAMES);
    const ids = start.options.map((o) => o.id);
    const startIndex = open.activeDescendant === null ? -1 : ids.indexOf(open.activeDescendant);
    const noneOrOption = open.activeDescendant === null || open.activeDescendant === "" || startIndex >= 0;
    expect.soft(noneOrOption, `打开时 aria-activedescendant 要么没有、要么指着列表里的一条（实际：${String(open.activeDescendant)}）`).toBe(true);
    expect(ids.every((id) => id !== ""), "每条 option 都有 id（aria-activedescendant 要靠它指）").toBe(true);

    await page.keyboard.press("ArrowDown");
    const expectedIndex = startIndex < 0 ? 0 : startIndex + 1;
    expect((await readComposer(page)).activeDescendant, "按↓后 aria-activedescendant 指向下一条").toBe(ids[expectedIndex]);

    const highlightedName = start.options[expectedIndex]?.name ?? "";
    await page.keyboard.press("Enter");
    expect((await readComposer(page)).value, "回车选中的正是 aria-activedescendant 指着的那条").toBe(`/${highlightedName} `);
  });
});

/** 内置那条去掉 /名字、参数提示、描述后剩下的文字，就是它的标记。 */
function builtinBadge(optionText: string): string {
  const cmd = PICKER_COMMANDS.find((c) => c.builtin);
  if (cmd === undefined) return optionText;
  return [`/${cmd.name}`, cmd.argumentHint ?? "", cmd.description].reduce((rest, part) => rest.replace(part, ""), optionText).trim();
}

interface TextChecks {
  readonly error: (shownNow: readonly string[], message: string) => void;
  readonly loading: (shownNow: readonly string[]) => void;
  readonly list: (fixed: readonly string[], all: readonly string[], badge: string) => void;
  readonly noMatch: (shownNow: readonly string[]) => void;
}

function expectHas(strings: readonly string[], word: string, state: string): void {
  expect.soft(strings.some((s) => s.includes(word)), `中文界面${state}时列表里有「${word}」（实际新出现：${shown(strings)}）`).toBe(true);
}

function expectEnglishOnly(strings: readonly string[], state: string): void {
  expect.soft(strings.filter((s) => CJK_RE.test(s)), `英文界面${state}时列表里没有中文`).toEqual([]);
  expect.soft(strings.some((s) => LATIN_RE.test(s)), `英文界面${state}时列表里有英文固定文字（实际新出现：${shown(strings)}）`).toBe(true);
}

const ZH_CHECKS: TextChecks = {
  error: (s, message) => { expectHas(s, message, "出错"); expectHas(s, "重试", "出错"); },
  loading: (s) => { expectHas(s, "读取中", "读取中"); },
  list: (fixed, all, badge) => {
    expectHas(fixed, "内置", "显示清单");
    expectHas(fixed, "刷新", "显示清单");
    expect.soft(all.length, "中文界面显示清单时列表里有文字").toBeGreaterThan(0);
    expect.soft(badge, "中文界面内置那条的标记是「内置」").toContain("内置");
  },
  noMatch: (s) => { expectHas(s, "没有匹配的命令", "没有匹配"); },
};

const EN_CHECKS: TextChecks = {
  error: (s, message) => {
    expectEnglishOnly(s, "出错");
    expect.soft(s.some((x) => x.includes(message)), `英文界面出错时显示英文词典里的报错（实际：${shown(s)}）`).toBe(true);
    expect.soft(s.some((x) => !x.includes(message) && LATIN_RE.test(x)), `英文界面出错时除了报错还有英文的重试（实际：${shown(s)}）`).toBe(true);
  },
  loading: (s) => { expectEnglishOnly(s, "读取中"); },
  list: (fixed, all, badge) => {
    expectEnglishOnly(all, "显示清单");
    expect.soft(badge, "英文界面内置那条有英文标记").toMatch(LATIN_RE);
    expect.soft(badge, "英文界面内置标记里没有中文").not.toMatch(CJK_RE);
    expect.soft(new Set(fixed).size, `英文界面显示清单时除命令本身外至少有内置标记和刷新两样固定文字（实际：${shown(fixed)}）`).toBeGreaterThanOrEqual(2);
  },
  noMatch: (s) => { expectEnglishOnly(s, "没有匹配"); },
};

/** 等 ready 把页面带到某个状态，返回跟 before 相比新多出来的看得见的文字。 */
async function newStringsWhen(page: Page, before: readonly string[], ready: () => Promise<void>): Promise<readonly string[]> {
  await ready();
  return minus(await visibleStrings(page), before);
}

async function untilSomethingNew(page: Page, before: readonly string[], what: string): Promise<void> {
  await expect.poll(async () => minus(await visibleStrings(page), before).length, { message: what, timeout: 3_000 }).toBeGreaterThan(0);
}

it("验收 10 中英文：两种语言下读取中、没有匹配、重试、刷新、内置都从词典来，英文界面没有中文", async () => {
  let phase: "error" | "normal" = "error";
  let held = gate<SlashAnswer>();
  const answer = ({ index }: { readonly index: number }): SlashAnswer | Promise<SlashAnswer> => {
    if (phase === "error") return "unavailable";
    return index === 0 ? held.promise : { commands: PICKER_COMMANDS };
  };
  await withPickerBoard({ locales: ["zh-CN", "en"], answer }, async (board, locale: PickerLocale) => {
    const checks = locale === "zh-CN" ? ZH_CHECKS : EN_CHECKS;

    // 出错：词典里的报错和「重试」（打开对话时的那次请求就回错）。
    const message = await unavailableMessagePrefix(locale);
    const beforeError = await visibleStrings(board.page);
    checks.error(await newStringsWhen(board.page, beforeError, async () => {
      await typeInComposer(board.page, "/");
      await board.page.getByText(message).first().waitFor({ state: "visible" });
    }), message);

    // 读取中：新开一个窗口，打开对话时的那次清单请求压着不回。
    phase = "normal";
    held = gate<SlashAnswer>();
    await board.reopen();
    const { page } = board;
    const baseline = await visibleStrings(page);
    checks.loading(await newStringsWhen(page, baseline, async () => {
      await typeInComposer(page, "/");
      await untilSomethingNew(page, baseline, "列表出现");
    }));

    // 清单：内置标记和「刷新」。
    held.open({ commands: PICKER_COMMANDS });
    const listShown = await newStringsWhen(page, baseline, async () => {
      await commandList(page).getByRole("option").filter({ hasText: "/grilling" }).first().waitFor({ state: "visible" });
    });
    const badge = builtinBadge((await readOptions(page, NAMES)).options.find((o) => o.name === "compact")?.text ?? "");
    checks.list(listShown.filter((s) => !isCommandData(s)), listShown, badge);

    // 没有匹配。
    const beforeNoMatch = listShown.concat(baseline);
    await clearComposer(page);
    checks.noMatch(await newStringsWhen(page, beforeNoMatch, async () => {
      await typeInComposer(page, "/zzzq");
      await expect.poll(async () => (await readOptions(page, NAMES)).options.length, { message: "没有匹配时一条命令都不列", timeout: 3_000 }).toBe(0);
      await untilSomethingNew(page, beforeNoMatch, "没有匹配的提示出现");
    }));

    phase = "error";
  });
});
