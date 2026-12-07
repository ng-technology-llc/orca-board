import { defineTranslation } from "../src/types.ts";
import type { zhCnMessages } from "../zh-CN/index.ts";
import { enCommon } from "./common.ts";
import { enErrors } from "./errors.ts";

export const enMessages = defineTranslation<typeof zhCnMessages>()({
  ...enCommon,
  ...enErrors,
});
