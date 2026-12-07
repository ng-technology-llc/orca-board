import { defineTranslation } from "../src/types.ts";
import type { zhCnBlocked } from "../zh-CN/blocked.ts";

export const enBlocked = defineTranslation<typeof zhCnBlocked>()({
  "blocked.nav_button": "Blocked",
  "blocked.nav_count": { one: "{count} blocked", other: "{count} blocked" },
  "blocked.nav_button_aria": "Open front-gate blocked list",
  "blocked.banner_pending_summary": {
    one: "Front gate blocked {count} outbound request pending action",
    other: "Front gate blocked {count} outbound requests pending action",
  },
  "blocked.go_view_button": "View blocked",
  "blocked.view_title": "Front-Gate Blocked Items",
  "blocked.pending_badge": { one: "{count} pending", other: "{count} pending" },
  "blocked.filter_pending": "Pending",
  "blocked.filter_all": "All records",
  "blocked.refresh_button": "Refresh",
  "blocked.refreshing_button": "Refreshing...",
  "blocked.loading": "Loading front-gate blocked items...",
  "blocked.empty_title": "No blocked outbound requests",
  "blocked.empty_body":
    "When an AI push, GitHub write, or research write hits a leak-prevention check, it appears here with category and location.",
  "blocked.privacy_notice":
    "Only matched categories and structured locations are shown; raw blocked content is never displayed.",
  "blocked.status_pending": "Pending",
  "blocked.status_approved": "Approved",
  "blocked.status_consumed": "Used",
  "blocked.channel_git_push": "Git push",
  "blocked.channel_github_write": "GitHub write",
  "blocked.channel_research_write": "Research write",
  "blocked.non_approvable_badge": "Not approvable",
  "blocked.actor_label": "AI: {actor}",
  "blocked.project_label": "Project: {project}",
  "blocked.project_unassigned": "Unassigned project",
  "blocked.target_label": "Target: {target}",
  "blocked.fingerprint_label": "Fingerprint: {fingerprint}",
  "blocked.findings_heading": "Matched categories and locations",
  "blocked.finding_location": "{location}",
  "blocked.finding_cannot_approve_tag": "Cannot approve",
  "blocked.category_secret": "Secret",
  "blocked.category_private_word": "Private word",
  "blocked.category_owner_quote": "Owner quote",
  "blocked.category_home_path_or_hostname": "Home path or hostname",
  "blocked.category_email": "Email",
  "blocked.category_protected_workflow_or_check_config":
    "Workflow or check config",
  "blocked.category_git_disallowed_ref": "Disallowed Git ref",
  "blocked.category_git_protected_branch": "Protected branch",
  "blocked.category_git_invalid_author": "Invalid commit author",
  "blocked.category_git_disallowed_submodule": "Disallowed submodule",
  "blocked.category_git_disallowed_lfs": "Disallowed Git LFS",
  "blocked.category_git_large_binary": "Oversized binary file",
  "blocked.category_git_invalid_bundle": "Invalid Git bundle",
  "blocked.secret_cannot_approve_notice":
    "Contains a secret finding and has no approve button. Ask the AI to remove the secret and retry.",
  "blocked.policy_cannot_approve_notice":
    "Contains non-approvable policy findings and has no approve button. Ask the AI to fix and retry.",
  "blocked.approve_button": "Allow once",
  "blocked.approve_confirm_title":
    "Confirm one-time approval for this exact item?",
  "blocked.approve_confirm_scope":
    "Only you can approve. This approval applies once to this exact content (fingerprint {fingerprint}); any edit will be blocked again.",
  "blocked.approve_confirm_findings_intro":
    "Categories and locations to allow once:",
  "blocked.approve_confirm_button": "Confirm allow once",
  "blocked.approve_cancel_button": "Cancel",
  "blocked.approving_button": "Approving...",
  "blocked.approved_waiting_retry_note":
    "Approved once by you; waiting for the AI to retry unchanged.",
  "blocked.consumed_note": "This one-time approval has been used.",
  "blocked.feedback_approved":
    "Approved once for this exact item; the AI can retry unchanged.",
  "blocked.feedback_already_approved":
    "This item was already approved; list refreshed.",
  "blocked.feedback_fingerprint_mismatch":
    "Content fingerprint changed; list refreshed for re-check.",
  "blocked.feedback_not_found":
    "Blocked record no longer exists; list refreshed.",
  "blocked.feedback_approval_forbidden":
    "This item contains non-approvable findings and was rejected.",
  "blocked.feedback_board_device_required":
    "Approval requires a paired board device credential; reopen the board via orca open.",
  "blocked.feedback_dismiss": "Dismiss",
});
