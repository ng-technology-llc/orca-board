import { expect, it } from "vitest";
import { z } from "zod";
import { withDotBoard } from "./board-status-dots-test-fixture.ts";

// #397 验收 1：打开看板，页面根元素上这 6 个值读出来跟小单的表一样。
// 构建会改写写法（比如 rgba 改成十六进制），所以比的是浏览器算出来的结果：同一个探针元素上，
// 引用变量算出的值要等于直接写表里的值算出的值。
const EXPECTED = [
  { name: "--radius-xl", value: "12px", property: "width" },
  { name: "--radius-composer", value: "20px", property: "width" },
  { name: "--size-reading-col", value: "720px", property: "width" },
  { name: "--size-note-max-width", value: "480px", property: "width" },
  { name: "--size-composer-btn", value: "32px", property: "width" },
  { name: "--color-shadow-float", value: "rgba(0, 0, 0, 0.32)", property: "color" },
] as const;

const ReadingsSchema = z.array(
  z.object({ name: z.string(), defined: z.boolean(), actual: z.string(), expected: z.string() }),
);

const READ_ROOT_VALUES = `(() => {
  const root = document.documentElement;
  const computed = (property, value) => {
    const probe = document.createElement("div");
    probe.style.position = "absolute";
    probe.style.setProperty(property, value);
    root.appendChild(probe);
    const result = getComputedStyle(probe).getPropertyValue(property);
    probe.remove();
    return result;
  };
  return ${JSON.stringify(EXPECTED)}.map(({ name, value, property }) => ({
    name,
    defined: getComputedStyle(root).getPropertyValue(name).trim() !== "",
    actual: computed(property, "var(" + name + ")"),
    expected: computed(property, value),
  }));
})()`;

it("#397 验收 1：打开看板，根元素上新增的 6 个取值跟小单的表一样", async () => {
  await withDotBoard(
    [{ address: "t1", name: "claude-idle", status: "idle" }],
    { locales: ["zh-CN"], openByName: "claude-idle" },
    async ({ page }) => {
      const raw: unknown = await page.evaluate(READ_ROOT_VALUES);
      const readings = ReadingsSchema.parse(raw);
      expect(readings).toHaveLength(EXPECTED.length);
      for (const reading of readings) {
        expect.soft(reading.defined, `根元素上要有 ${reading.name}`).toBe(true);
        expect.soft(reading.actual, `${reading.name} 的值`).toBe(reading.expected);
      }
    },
  );
});
