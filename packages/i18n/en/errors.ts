import { defineTranslation } from "../src/types.ts";
import type { zhCnErrors } from "../zh-CN/errors.ts";

export const enErrors = defineTranslation<typeof zhCnErrors>()({});
