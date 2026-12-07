import { defineTranslation } from "../src/types.ts";
import type { zhCnErrors } from "../zh-CN/errors.ts";

export const enErrors = defineTranslation<typeof zhCnErrors>()({
  "errors.message.unauthorized": "Credential is missing, invalid, or expired.",
  "errors.message.forbidden": "Current identity is not permitted to perform this action.",
  "errors.message.contract_version_mismatch": "CLI and backend contract versions do not match.",
  "errors.message.invalid_input": "Request input or configuration is invalid.",
  "errors.message.agent_not_found": "The specified agent was not found.",
  "errors.message.device_not_found": "The specified device was not found or has already been revoked.",
  "errors.message.rate_limited": "Too many requests; please wait before retrying.",
  "errors.message.invalid_one_time_code": "One-time code is invalid or expired.",
  "errors.message.backend_unavailable": "Backend service is currently unavailable.",
  "errors.message.internal_error": "An unexpected internal error occurred.",
  "errors.hint.check_credentials": "Verify your credential; inside a herdr-core terminal, use an explicitly assigned restricted credential.",
  "errors.hint.request_owner_action": "This action is restricted to the owner; ask the owner to perform it.",
  "errors.hint.restart_cli": "Stop retrying and restart once the CLI and backend versions match.",
  "errors.hint.fix_input": "Fix the arguments or configuration according to the help or error details before retrying.",
  "errors.hint.verify_agent_id": "List current agents first to verify that the agent identifier is still active.",
  "errors.hint.verify_device_id": "Run orca device ls first to verify that the device identifier is still active.",
  "errors.hint.refresh_one_time_code": "Have the owner run orca open again to issue a fresh one-time code.",
  "errors.hint.retry_with_backoff": "Retry with backoff or confirm the backend is running via orca serve.",
  "errors.hint.report_internal_error": "Do not retry blindly; record the error details and report to the owner.",
});
