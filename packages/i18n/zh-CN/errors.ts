/**
 * 中文错误与 AI 提示文案（按功能模块拆分的 errors 词典）。
 * 约定：错误代码对应文字用 `errors.message.<error_code>`，
 * 给 AI 的提示代码用 `errors.hint.<hint_code>`（机器名统一 `lower_snake_case`）。
 */
export const zhCnErrors = {} as const;
