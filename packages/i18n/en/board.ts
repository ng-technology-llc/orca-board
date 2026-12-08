import { defineTranslation } from "../src/types.ts";
import type { zhCnBoard } from "../zh-CN/board.ts";

export const enBoard = defineTranslation<typeof zhCnBoard>()({
  "board.app_title": "orca-board",
  "board.page_title": "orca-board",
  "board.locale_switch_to_en": "English",
  "board.locale_switch_to_zh": "Chinese",
  "board.locale_toggle_aria": "Switch display language",
  "board.connection_connecting": "Connecting",
  "board.connection_connected": "Live",
  "board.connection_reconnecting": "Reconnecting",
  "board.connection_offline": "Disconnected",
  "board.summary_waiting": { one: "{count} waiting", other: "{count} waiting" },
  "board.summary_total": { one: "{count} AI", other: "{count} AIs" },
  "board.auth_exchanging_title": "Verifying one-time code",
  "board.auth_exchanging_body":
    "Exchanging the one-time code for a board credential.",
  "board.auth_required_title": "Open the board from the CLI",
  "board.auth_required_body":
    "Run the command below on your machine to open this board with a one-time code.",
  "board.auth_command_hint": "orca open",
  "board.version_mismatch_banner":
    "The server was updated. Reloading the board to match versions.",
  "board.loading_agents": "Loading AIs...",
  "board.empty_title": "No running AIs right now",
  "board.empty_body":
    "Start Claude Code or agy inside herdr-core and they will appear here grouped by project.",
  "board.project_title": "{name}",
  "board.project_agent_count": { one: "{count} AI", other: "{count} AIs" },
  "board.project_terminal_count": {
    one: "{count} plain terminal",
    other: "{count} plain terminals",
  },
  "board.project_waiting_badge": {
    one: "{count} waiting",
    other: "{count} waiting",
  },
  "board.open_conversation_aria": "Open conversation with {name}",
  "board.plain_terminals_toggle": {
    one: "Plain terminals ({count})",
    other: "Plain terminals ({count})",
  },
  "board.plain_terminal_name": "{name}",
  "board.plain_terminal_command": "{command}",
  "board.plain_terminal_title": "{title}",
  "board.plain_terminal_readonly": "Read-only",
  "board.open_terminal_aria": "View screen of terminal {name}",
  "board.back_to_list": "Back to list",
  "board.col_name": "AI",
  "board.col_provider": "Provider",
  "board.col_status": "Status",
  "board.col_duration": "Duration",
  "board.col_activity": "Activity",
  "board.agent_name": "{name}",
  "board.agent_activity": "{activity}",
  "board.machine_label": "{label}",
  "board.machine_unreachable": "Machine unreachable",
  "board.role_unisolated": "Unisolated",
  "board.agent_unisolated_manual_hint":
    "Unisolated: manually started AI running in your own system account",
  "board.agent_unisolated_degraded_hint":
    "Unisolated: role confirmed to run in your own system account",
  "board.isolation_no_account_title":
    "AI can reach your keys — AI account isolation is off",
  "board.isolation_no_account_body":
    "No AI account is configured yet. Roles run under your own account; the front gate still scans outbound traffic, but only prevents accidents.",
  "board.isolation_self_check_failed_title":
    "Isolation self-check failed — dispatch to AI account halted",
  "board.isolation_self_check_failed_body":
    "AI account isolation checks failed and AI may reach your keys or local data. Fix the failed checks below.",
  "board.isolation_unverifiable_title":
    "Isolation status unverifiable — treat as unisolated",
  "board.isolation_unverifiable_body":
    "Unable to verify AI account isolation status from the backend. Retrying automatically; this warning stays visible until verified.",
  "board.isolation_refresh_failed_note":
    "Failed to refresh isolation details; retrying automatically.",
  "board.isolation_retry_button": "Retry check",
  "board.isolation_retrying_button": "Checking...",
  "board.isolation_machine_label": "Machine {machine}",
  "board.isolation_check_with_detail": "{label} ({detail})",
  "board.isolation_check_owner_home_access":
    "AI account can access your home directory",
  "board.isolation_check_owner_credentials_access":
    "AI account can read your credentials or private word rules",
  "board.isolation_check_owner_herdr_access":
    "AI account can reach your herdr-core service",
  "board.isolation_check_owner_ssh_agent_access":
    "AI account can reach your ssh-agent",
  "board.isolation_check_owner_process_env_access":
    "AI account can read backend process environment variables",
  "board.isolation_check_sudo_escalation_possible":
    "AI account can run passwordless sudo",
  "board.isolation_check_loopback_firewall_bypass":
    "AI account can reach blocked local loopback ports",
  "board.isolation_check_lan_firewall_bypass":
    "AI account can reach LAN or private network hosts",
  "board.isolation_check_abstract_unix_socket_exposed":
    "Owner or X11 abstract Unix socket is exposed to the AI account",
  "board.isolation_check_ai_account_write_credentials":
    "AI account holds GitHub write credentials or SSH keys",
  "board.isolation_check_linger_disabled":
    "Host linger is disabled; AI account firewall is in baseline mode",
  "board.isolation_check_self_check_probe_failed":
    "Isolation self-check probe could not complete verification",
  "board.isolation_param_port": "port {port}",
  "board.isolation_param_socket_count": {
    one: "{count} abstract socket",
    other: "{count} abstract sockets",
  },
  "board.isolation_param_cred_gh_auth": "gh auth",
  "board.isolation_param_cred_git_credentials": "git credentials",
  "board.isolation_param_cred_ssh_key_file": "SSH key file",
  "board.isolation_param_cred_ssh_agent_key": "ssh-agent key",
  "board.isolation_param_net_ipv4": "IPv4",
  "board.isolation_param_net_ipv6": "IPv6",
  "board.isolation_param_net_both": "IPv4/IPv6",
  "board.provider_claude_code": "Claude Code",
  "board.provider_agy": "agy",
  "board.provider_codex": "Codex",
  "board.provider_other": "Other",
  "board.status_waiting_approval": "Waiting · Approval",
  "board.status_waiting_answer": "Waiting · Answer",
  "board.status_waiting_login": "Waiting · Login",
  "board.status_working": "Working",
  "board.status_new_reply": "New reply",
  "board.status_error": "Error",
  "board.status_idle": "Idle",
  "board.status_unreported": "Unreported",
  "board.mark_read_hint": "Click to mark as read",
  "board.mark_read_aria": "Mark {name} as read",
  "board.marking_read": "Marking...",
  "board.unreported_hint":
    "Missed startup status handshake; restart this AI to report status",
  "board.error_banner_dismiss": "Dismiss",
  "board.duration_under_minute": "< 1m",
  "board.duration_minutes": { other: "{count}m" },
  "board.duration_hours": { other: "{count}h" },
  "board.duration_hours_minutes": "{hours}h {minutes}m",
  "board.duration_days": { other: "{count}d" },
  "board.duration_days_hours": "{days}d {hours}h",
});
