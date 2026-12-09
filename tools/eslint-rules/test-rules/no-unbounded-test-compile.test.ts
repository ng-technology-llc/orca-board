import { noUnboundedTestCompileRule } from "./no-unbounded-test-compile.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-unbounded-test-compile", noUnboundedTestCompileRule, {
  valid: [
    'const plain = new ESLint({ overrideConfigFile: true, overrideConfig: [{ rules: { "no-empty": "error" } }] });',
    "const syntax = new ESLint({ cwd: REPO_ROOT, overrideConfig: [tseslint.configs.disableTypeChecked] });",
    'const reactSyntax = new ESLint({ cwd: REPO_ROOT, overrideConfig: [eslintReact.configs["disable-type-checked"]] });',
    'const minimalTyped = new ESLint({ cwd: dir, overrideConfigFile: cfg, overrideConfig: [{ languageOptions: { parserOptions: { projectService: false, project: [tsconfigPath] } } }] });',
    "const program = ts.createProgram(probePaths, parsed.options, host);",
    "const program = ts.createProgram([badFile, goodFile], parsed.options, host);",
  ],
  invalid: [
    {
      code: "const eslint = new ESLint();",
      errors: [{ messageId: "noUnboundedEslint" }],
    },
    {
      code: "const eslint = new ESLint({ cwd: REPO_ROOT });",
      errors: [{ messageId: "noUnboundedEslint" }],
    },
    {
      code: 'const eslint = new ESLint({ cwd: REPO_ROOT, overrideConfig: [{ rules: { eqeqeq: "error" } }] });',
      errors: [{ messageId: "noUnboundedEslint" }],
    },
    {
      code: "const eslint = new eslintPkg.ESLint({ cwd: REPO_ROOT });",
      errors: [{ messageId: "noUnboundedEslint" }],
    },
    {
      code: "const program = ts.createProgram(parsed.fileNames, parsed.options, host);",
      errors: [{ messageId: "noFullProjectCreateProgram" }],
    },
    {
      code: "const program = ts.createProgram([...parsed.fileNames, probePath], parsed.options, host);",
      errors: [{ messageId: "noFullProjectCreateProgram" }],
    },
    {
      code: "const program = createProgram(parsed.fileNames.concat(probePath), parsed.options);",
      errors: [{ messageId: "noFullProjectCreateProgram" }],
    },
  ],
});
