/**
 * 中文错误与 AI 提示文案（按功能模块拆分的 errors 词典）。
 * 约定：错误代码对应文字用 `errors.message.<error_code>`，
 * 给 AI 的提示代码用 `errors.hint.<hint_code>`（机器名统一 `lower_snake_case`）。
 */
export const zhCnErrors = {
  "errors.message.unauthorized": "身份凭证缺失、无效或已过期。",
  "errors.message.forbidden": "当前身份无权执行该操作。",
  "errors.message.contract_version_mismatch": "命令工具与后台的接口清单版本不一致。",
  "errors.message.invalid_input": "请求参数或配置无效。",
  "errors.message.agent_not_found": "未找到指定的 AI。",
  "errors.message.device_not_found": "未找到指定的设备，或该设备已被撤销。",
  "errors.message.rate_limited": "请求过于频繁，请稍后再试。",
  "errors.message.invalid_one_time_code": "一次性码无效或已过期。",
  "errors.message.backend_unavailable": "后台服务当前不可达。",
  "errors.message.internal_error": "内部发生未预期错误。",
  "errors.hint.check_credentials": "请检查凭证是否有效；在 herdr-core 终端内需使用明确分配的受限凭证。",
  "errors.hint.request_owner_action": "该操作仅限交办人执行，请转交交办人处理。",
  "errors.hint.restart_cli": "请停止重试，待命令工具与后台版本对齐后再重新执行。",
  "errors.hint.fix_input": "请先对照帮助或报错提示修正参数与配置后再重试。",
  "errors.hint.verify_agent_id": "请先查询当前 AI 列表确认编号是否仍有效。",
  "errors.hint.verify_device_id": "请先运行 orca device ls 确认设备编号是否仍有效。",
  "errors.hint.refresh_one_time_code": "请由交办人重新运行 orca open 生成新的一次性码。",
  "errors.hint.retry_with_backoff": "请稍后退避重试，或确认后台已通过 orca serve 启动。",
  "errors.hint.report_internal_error": "不要盲目重试，请记录报错上下文并向交办人反馈。",
} as const;
