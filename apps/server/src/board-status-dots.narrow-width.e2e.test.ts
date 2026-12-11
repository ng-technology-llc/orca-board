import { expect, it } from "vitest";
import { measureRow, setSidebarWidth, type RowMeasure } from "./board-status-dots-measure-test-fixture.ts";
import { terminalId, withDotBoard, type DotTerminal } from "./board-status-dots-test-fixture.ts";

// #386 验收标准 5（行高上限由 #472 调整为单行 <= 44px）：300px、360px 宽的左栏，中英文，长名和短名，第 3 层的行：单行高度不超过 44px，彩点完整显示
// （整个露在外面、不被字压住、不比宽左栏时缩小），名字至少露 48px（更短的完整显示）。
// 「#352 的预写测试 board-terminal-tree.e2e.test.ts 照样过」由那份测试自己判，这里不重写。
//
// 造的快照（本机 m1、一个项目 demo-repo）：t1 lead-claude（树根，打开左栏时点它）→ t2 mid-claude → 第 3 层：
//   t3 长名 等人  role/group 都有        t6 长名 空着
//   t4 长名 干完没看                     t7 长名 普通终端（默认收起，点开后量）
//   t5 短名 ai 干活                      t8 短名 ok 干完没看         t9 长名 干活
const LONG = "-leaf-claude-with-a-rather-long-name";
const THIRD_LEVEL: readonly DotTerminal[] = [
  { address: "t3", name: `worker${LONG}`, status: "blocked", parent: "t2", labels: { role: "debugger", group: "squad-alpha" } },
  { address: "t4", name: `reply${LONG}`, status: "done", parent: "t2", labels: { role: "tester", group: "squad-beta" } },
  { address: "t5", name: "ai", status: "working", parent: "t2", labels: { role: "coder", group: "squad-b" } },
  { address: "t6", name: `calm${LONG}`, status: "idle", parent: "t2", labels: { role: "planner", group: "squad-gamma" } },
  { address: "t7", name: "ops-shell-with-a-rather-long-name", status: "shell", parent: "t2", labels: { role: "runner", group: "ops-team" } },
  { address: "t8", name: "ok", status: "done", parent: "t2", labels: { role: "tester", group: "squad-c" } },
  { address: "t9", name: `build${LONG}`, status: "working", parent: "t2", labels: { role: "builder", group: "squad-delta" } },
];
const TERMINALS: readonly DotTerminal[] = [
  { address: "t1", name: "lead-claude", status: "idle" },
  { address: "t2", name: "mid-claude", status: "idle", parent: "t1" },
  ...THIRD_LEVEL,
];
const SHORT_NAMES: ReadonlySet<string> = new Set(["ai", "ok"]);
const NARROW_WIDTHS_PX = [300, 360] as const;
const WIDE_REFERENCE_PX = 640;
const MAX_ROW_HEIGHT_PX = 44;
const MIN_NAME_WIDTH_PX = 48;
const TOLERANCE_PX = 0.5;

function rowProblems(spec: DotTerminal, m: RowMeasure, wide: RowMeasure): string[] {
  const problems: string[] = [];
  if (m.level !== 3) problems.push(`不是第 3 层（aria-level=${String(m.level)}）`);
  if (m.rowHeight > MAX_ROW_HEIGHT_PX) problems.push(`行高 ${String(m.rowHeight)}px > ${String(MAX_ROW_HEIGHT_PX)}px`);
  if (m.dotCount !== 1) problems.push(`彩点 ${String(m.dotCount)} 个`);
  if (m.dotWidth <= 0 || m.dotHeight <= 0) problems.push("彩点没有大小");
  if (m.dotShownWidth < m.dotWidth - TOLERANCE_PX || m.dotShownHeight < m.dotHeight - TOLERANCE_PX) {
    problems.push(`彩点被切：${String(m.dotWidth)}x${String(m.dotHeight)} 只露 ${String(m.dotShownWidth)}x${String(m.dotShownHeight)}`);
  }
  if (m.textOverDotPx > 1) problems.push(`彩点上压着字（${String(m.textOverDotPx)}px²）`);
  if (Math.abs(m.dotWidth - wide.dotWidth) > TOLERANCE_PX || Math.abs(m.dotHeight - wide.dotHeight) > TOLERANCE_PX) {
    problems.push(`彩点缩了：宽左栏时 ${String(wide.dotWidth)}x${String(wide.dotHeight)}，这里 ${String(m.dotWidth)}x${String(m.dotHeight)}`);
  }
  if (SHORT_NAMES.has(spec.name)) {
    if (m.nameFullWidth <= 0 || m.nameShownWidth < m.nameFullWidth - TOLERANCE_PX) {
      problems.push(`短名没完整显示：全长 ${String(m.nameFullWidth)}px 只露 ${String(m.nameShownWidth)}px`);
    }
  } else if (m.nameShownWidth < MIN_NAME_WIDTH_PX) {
    problems.push(`长名只露 ${String(m.nameShownWidth)}px < 48px`);
  }
  return problems;
}

it("#386 标准 5 宽度和行高：300px、360px 宽的左栏，中英文，长名和短名，第 3 层的行：单行高度不超过 44px，彩点完整显示、不缩，名字至少露 48px（更短的完整显示）", async () => {
  const verified: string[] = [];
  await withDotBoard(TERMINALS, { locales: ["zh-CN", "en"], openByName: "lead-claude" }, async ({ page }, locale) => {
    await expect.poll(async () => (await page.locator('aside.board-sidebar [role="treeitem"][data-terminal-id]').count()), {
      message: `${locale}：左栏 9 行都在（收起的已点开）`,
      timeout: 5_000,
    }).toBe(TERMINALS.length);
    await setSidebarWidth(page, WIDE_REFERENCE_PX);
    const wide = new Map<string, RowMeasure>();
    for (const spec of THIRD_LEVEL) wide.set(spec.address, await measureRow(page, terminalId(spec.address), spec.name));

    const problems: Record<string, string[]> = {};
    for (const widthPx of NARROW_WIDTHS_PX) {
      await setSidebarWidth(page, widthPx);
      for (const spec of THIRD_LEVEL) {
        const m = await measureRow(page, terminalId(spec.address), spec.name);
        const found = rowProblems(spec, m, wide.get(spec.address) ?? m);
        if (found.length > 0) problems[`${locale} ${String(widthPx)}px ${spec.name}`] = found;
      }
    }
    expect(problems, `${locale}：第 3 层每一行在 300px、360px 下都合要求`).toEqual({});
    verified.push(locale);
  });
  expect(verified, "中英文都量过").toEqual(["zh-CN", "en"]);
});
