import { createOrcaRule } from "../core/rule-creator.ts";

type MessageId = "noTodoComment";

const FORBIDDEN_MARKER_WORDS = [
  ["TO", "DO"].join(""),
  ["FIX", "ME"].join(""),
  ["HA", "CK"].join(""),
  ["XX", "X"].join(""),
];

const FORBIDDEN_COMMENT_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_])(${FORBIDDEN_MARKER_WORDS.join("|")})(?![A-Za-z0-9_])`,
  "iu",
);

export const noTodoCommentRule = createOrcaRule<[], MessageId>({
  name: "no-todo-comment",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description:
        "禁止在注释里留下未登记的待办或临时修补记号，过渡做法须按 ADR 0004 使用绑定未关闭工单的过渡记号",
    },
    schema: [],
    messages: {
      noTodoComment:
        "禁止留下 {{keyword}} 注释（ADR 0004）。能现在修的请立刻按长期做法修完；眼下做不了且出错可收回的，请直接开 GitHub 工单记着并删掉注释；确属收不回来的事必须先搭过渡做法时，请改写为 `STOPGAP(#工单号)` 指向未关闭的工单（由 pnpm run check:stopgap 核对）。",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const match = FORBIDDEN_COMMENT_PATTERN.exec(comment.value);
          const matchedWord = match?.[1];
          if (matchedWord !== undefined) {
            context.report({
              loc: comment.loc,
              messageId: "noTodoComment",
              data: { keyword: matchedWord.toUpperCase() },
            });
          }
        }
      },
    };
  },
});
