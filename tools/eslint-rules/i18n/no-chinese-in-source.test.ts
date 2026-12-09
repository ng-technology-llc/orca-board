import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";
import { noChineseInSourceRule } from "./no-chinese-in-source.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-chinese-in-source", noChineseInSourceRule, {
  valid: [
    'export const method = "POST";',
    "export const template = `status: ${code}`;",
    "// 注释里的中文说明允许保留",
    "/* 块注释里的中文说明允许保留 */",
    {
      code: "export function View() { return <button>{label}</button>; }",
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    },
  ],
  invalid: [
    {
      code: 'export const tip = "连接已断开";',
      errors: [{ messageId: "noChineseInSource" }],
    },
    {
      code: "export const summary = `共 ${count} 个问题`;",
      errors: [{ messageId: "noChineseInSource" }],
    },
    {
      code: "export function View() { return <button>确定</button>; }",
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      errors: [{ messageId: "noChineseInSource" }],
    },
    {
      code: 'export function View() { return <input placeholder="搜索项目" />; }',
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      errors: [{ messageId: "noChineseInSource" }],
    },
  ],
});
