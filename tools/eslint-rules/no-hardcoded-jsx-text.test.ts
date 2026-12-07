import { createRuleTester } from "./rule-tester.ts";
import { noHardcodedJsxTextRule } from "./no-hardcoded-jsx-text.ts";

const ruleTester = createRuleTester();
const jsxOptions = { parserOptions: { ecmaFeatures: { jsx: true } } };

ruleTester.run("no-hardcoded-jsx-text", noHardcodedJsxTextRule, {
  valid: [
    {
      code: 'export function View() { return <div className="box" id="main" data-testid="panel">{/* comment */}</div>; }',
      languageOptions: jsxOptions,
    },
    {
      code: 'export function View() { return <input type="text" name="query" placeholder={t("common.search")} />; }',
      languageOptions: jsxOptions,
    },
    {
      code: 'export function View() { return <button title={t("a")} aria-label={t("b")}><img src="/logo.svg" alt={t("c")} /></button>; }',
      languageOptions: jsxOptions,
    },
    {
      code: "export function View() { return <div>\n  <span />\n</div>; }",
      languageOptions: jsxOptions,
    },
  ],
  invalid: [
    {
      code: "export function View() { return <button>Submit</button>; }",
      languageOptions: jsxOptions,
      errors: [{ messageId: "hardcodedJsxText" }],
    },
    {
      code: 'export function View() { return <button>{"Submit"}</button>; }',
      languageOptions: jsxOptions,
      errors: [{ messageId: "hardcodedJsxText" }],
    },
    {
      code: "export function View() { return <button>{`Submit ${n}`}</button>; }",
      languageOptions: jsxOptions,
      errors: [{ messageId: "hardcodedJsxText" }],
    },
    {
      code: 'export function View() { return <input placeholder="Search..." />; }',
      languageOptions: jsxOptions,
      errors: [{ messageId: "hardcodedJsxAttribute", data: { attr: "placeholder" } }],
    },
    {
      code: 'export function View() { return <button title="Close" aria-label={"Dismiss"} />; }',
      languageOptions: jsxOptions,
      errors: [
        { messageId: "hardcodedJsxAttribute", data: { attr: "title" } },
        { messageId: "hardcodedJsxAttribute", data: { attr: "aria-label" } },
      ],
    },
    {
      code: 'export function View() { return <img alt="Logo" />; }',
      languageOptions: jsxOptions,
      errors: [{ messageId: "hardcodedJsxAttribute", data: { attr: "alt" } }],
    },
    {
      code: 'export function View() { return <button children="Submit" />; }',
      languageOptions: jsxOptions,
      errors: [{ messageId: "hardcodedJsxAttribute", data: { attr: "children" } }],
    },
  ],
});
