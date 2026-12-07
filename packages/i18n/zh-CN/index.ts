import { zhCnCommon } from "./common.ts";
import { zhCnErrors } from "./errors.ts";

export const zhCnMessages = {
  ...zhCnCommon,
  ...zhCnErrors,
} as const;
