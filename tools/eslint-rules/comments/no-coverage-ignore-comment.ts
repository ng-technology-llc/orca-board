import { createOrcaRule } from "../core/rule-creator.ts";

type MessageId = "noCoverageIgnore";

const COVERAGE_IGNORE_PATTERN =
  /\b(?:(?:v8|c8|istanbul)\s+ignore|node:coverage\s+(?:disable|ignore))\b/iu;

export const noCoverageIgnoreCommentRule = createOrcaRule<[], MessageId>({
  name: "no-coverage-ignore-comment",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description:
        "禁止使用 v8 ignore / c8 ignore / istanbul ignore / node:coverage 豁免注释绕过覆盖率门槛",
    },
    schema: [],
    messages: {
      noCoverageIgnore:
        "禁止使用覆盖率豁免注释（{{matched}}），该注释会绕过覆盖率门槛。请为对应分支补写测试，或删除确实不可达的死代码（见 docs/adr/0012-code-standards-layout-docs.md）。",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const match = COVERAGE_IGNORE_PATTERN.exec(comment.value);
          if (match !== null) {
            context.report({
              loc: comment.loc,
              messageId: "noCoverageIgnore",
              data: { matched: match[0] },
            });
          }
        }
      },
    };
  },
});
