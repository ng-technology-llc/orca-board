import { expect, it } from "vitest";
import {
  commandList,
  gate,
  readComposer,
  readOptions,
  typeInComposer,
} from "./board-composer-slash-picker-page-test-fixture.ts";
import {
  AGY_AGENT_ID,
  CLAUDE_AGENT_ID,
  PICKER_COMMANDS,
  withPickerBoard,
  type SlashAnswer,
} from "./board-composer-slash-picker-test-fixture.ts";

// #450 验收标准第 1、6、7 条：打「/」弹出全部命令；打开对话时先取一次清单；agy 的 AI 不弹、不取。
// 清单接口在浏览器里截住按夹具回；只看页面上的文字、role、读屏属性和接口收到的请求。
const NAMES = PICKER_COMMANDS.map((c) => c.name);

it("验收 1 打「/」弹出：空发话框里打 /，列表列出接口返回的全部命令，每条有 /名字、参数提示、描述，内置的那条有「内置」标记", async () => {
  await withPickerBoard({}, async ({ page }) => {
    expect((await readComposer(page)).value, "发话框一开始是空的").toBe("");
    await typeInComposer(page, "/");
    await commandList(page).waitFor({ state: "visible" });
    await page.getByRole("option").filter({ hasText: "/grilling" }).first().waitFor({ state: "visible" });

    const { options } = await readOptions(page, NAMES);
    expect([...options.map((o) => o.name)].sort(), "列表里正好是接口返回的全部命令，各一条").toEqual([...NAMES].sort());
    for (const cmd of PICKER_COMMANDS) {
      const text = options.find((o) => o.name === cmd.name)?.text ?? "";
      expect.soft(text, `${cmd.name} 这条显示 /名字`).toContain(`/${cmd.name}`);
      expect.soft(text, `${cmd.name} 这条显示参数提示（有的话）`).toContain(cmd.argumentHint ?? "");
      expect.soft(text, `${cmd.name} 这条显示描述`).toContain(cmd.description);
      expect.soft(text.includes("内置"), cmd.builtin ? `内置命令 ${cmd.name} 带「内置」标记` : `非内置命令 ${cmd.name} 不带「内置」标记`).toBe(cmd.builtin);
    }
  });
});

it("验收 6 先取一次：打开 Claude AI 的对话、不打字，清单接口已经被调用过一次；接着打 / 不再等新的请求就显示清单", async () => {
  const first = gate<SlashAnswer>();
  const never = new Promise<SlashAnswer>(() => undefined);
  await withPickerBoard({ answer: ({ index }) => (index === 0 ? first.promise : never) }, async (board) => {
    const { page } = board;
    await expect.poll(() => board.listCalls().length, { message: "打开对话、还没打字，清单接口已被调用", timeout: 3_000 }).toBeGreaterThanOrEqual(1);
    expect(board.listCalls(), "打开对话时只取了一次，取的是这个 AI 的").toEqual([expect.objectContaining({ agentId: CLAUDE_AGENT_ID })]);
    expect((await readComposer(page)).value, "这时还没打字").toBe("");

    const delivered = page.waitForEvent("requestfinished", (req) => req.url().includes("/slash-commands"));
    first.open({ commands: PICKER_COMMANDS });
    await delivered;

    // 之后的任何清单请求都一直压着不回：列表要靠打开对话时取到的那份显示出来。
    await typeInComposer(page, "/");
    await page.getByRole("option").filter({ hasText: "/grilling" }).first().waitFor({ state: "visible" });
    const { options } = await readOptions(page, NAMES);
    expect([...options.map((o) => o.name)].sort(), "不等新请求就列出全部命令").toEqual([...NAMES].sort());
  });
});

it("验收 7 agy 的 AI：对话页里打 / 不弹列表，清单接口一次都没被调用", async () => {
  await withPickerBoard({ startAgent: "agy" }, async (board) => {
    const { page } = board;
    await typeInComposer(page, "/");
    const composer = await readComposer(page);
    expect.soft(composer.value, "/ 打进去了").toBe("/");
    expect.soft(await commandList(page).count(), "agy 的对话里打 / 不弹列表").toBe(0);
    expect.soft(composer.expanded, "发话框没有标成展开").not.toBe("true");

    // 对照：换到 Claude 的对话打 /，等它的清单请求出现，再确认 agy 的一次都没有。
    await board.openAgent("claude");
    await typeInComposer(page, "/");
    await expect.poll(() => board.listCalls().filter((c) => c.agentId === CLAUDE_AGENT_ID).length, {
      message: "Claude 的对话里清单接口被调用（对照）", timeout: 3_000,
    }).toBeGreaterThanOrEqual(1);
    expect(board.listCalls().filter((c) => c.agentId === AGY_AGENT_ID), "agy 的 AI 清单接口一次都没被调用").toEqual([]);
  });
});
