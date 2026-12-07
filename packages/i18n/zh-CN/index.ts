import { zhCnBlocked } from "./blocked.ts";
import { zhCnBoard } from "./board.ts";
import { zhCnCli } from "./cli.ts";
import { zhCnCommon } from "./common.ts";
import { zhCnConversation } from "./conversation.ts";
import { zhCnErrors } from "./errors.ts";
import { zhCnQuestions } from "./questions.ts";

export const zhCnMessages = {
  ...zhCnBlocked,
  ...zhCnBoard,
  ...zhCnCli,
  ...zhCnCommon,
  ...zhCnConversation,
  ...zhCnErrors,
  ...zhCnQuestions,
} as const;
