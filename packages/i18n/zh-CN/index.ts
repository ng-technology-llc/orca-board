import { zhCnBoard } from "./board.ts";
import { zhCnCli } from "./cli.ts";
import { zhCnCommon } from "./common.ts";
import { zhCnConversation } from "./conversation.ts";
import { zhCnErrors } from "./errors.ts";

export const zhCnMessages = {
  ...zhCnBoard,
  ...zhCnCli,
  ...zhCnCommon,
  ...zhCnConversation,
  ...zhCnErrors,
} as const;
