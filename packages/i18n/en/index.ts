import { defineTranslation } from "../src/types.ts";
import type { zhCnMessages } from "../zh-CN/index.ts";
import { enBlocked } from "./blocked.ts";
import { enBoard } from "./board.ts";
import { enCli } from "./cli.ts";
import { enCommon } from "./common.ts";
import { enConversation } from "./conversation.ts";
import { enErrors } from "./errors.ts";
import { enQuestions } from "./questions.ts";

export const enMessages = defineTranslation<typeof zhCnMessages>()({
  ...enBlocked,
  ...enBoard,
  ...enCli,
  ...enCommon,
  ...enConversation,
  ...enErrors,
  ...enQuestions,
});
