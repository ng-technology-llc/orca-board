/**
 * 中文看板界面文案（按功能模块拆分的 board 词典）。
 * 键名统一以 `board.` 开头，使用 `lower_snake_case`。
 */
export const zhCnBoard = {
  "board.app_title": "orca-board 看板",
  "board.page_title": "orca-board 看板",
  "board.locale_switch_to_en": "English",
  "board.locale_switch_to_zh": "中文",
  "board.locale_toggle_aria": "切换界面语言",
  "board.connection_connecting": "正在连接",
  "board.connection_connected": "已实时连接",
  "board.connection_reconnecting": "正在重连",
  "board.connection_offline": "连接已断开",
  "board.summary_waiting": { other: "{count} 个等你" },
  "board.summary_total": { other: "共 {count} 个 AI" },
  "board.auth_exchanging_title": "正在验证一次性码",
  "board.auth_exchanging_body": "正在向后台换取看板凭证，请稍候。",
  "board.auth_required_title": "请从命令行打开看板",
  "board.auth_required_body":
    "在装有 orca-board 的电脑上运行下面这条命令，会自动带一次性码打开这里。",
  "board.auth_command_hint": "orca open",
  "board.version_mismatch_banner": "后台已更新，正在刷新看板以同步版本。",
  "board.loading_agents": "正在获取 AI 列表...",
  "board.empty_title": "现在没有在跑的 AI",
  "board.empty_body":
    "在 herdr-core 里启动 Claude Code 或 agy 后，会自动按项目出现在这里。",
  "board.project_title": "{name}",
  "board.project_agent_count": { other: "{count} 个 AI" },
  "board.project_terminal_count": { other: "{count} 个普通终端" },
  "board.project_waiting_badge": { other: "{count} 个等你" },
  "board.open_conversation_aria": "打开 {name} 的对话",
  "board.plain_terminals_toggle": { other: "普通终端（{count}）" },
  "board.plain_terminal_name": "{name}",
  "board.plain_terminal_command": "{command}",
  "board.plain_terminal_title": "{title}",
  "board.plain_terminal_readonly": "只读",
  "board.open_terminal_aria": "查看终端 {name} 的画面",
  "board.back_to_list": "返回列表",
  "board.col_name": "AI",
  "board.col_provider": "哪家",
  "board.col_status": "状态",
  "board.col_duration": "多久",
  "board.col_activity": "在干什么",
  "board.agent_name": "{name}",
  "board.agent_activity": "{activity}",
  "board.machine_label": "{label}",
  "board.machine_unreachable": "那台电脑连不上",
  "board.role_unisolated": "未隔离",
  "board.agent_unisolated_manual_hint":
    "未隔离：你在终端里手动启动的 AI，运行在你的系统账号下",
  "board.agent_unisolated_degraded_hint":
    "未隔离：经你确认在你的系统账号下运行的角色",
  "board.isolation_no_account_title": "AI 够得着你的钥匙 — 未启用 AI 账号隔离",
  "board.isolation_no_account_body":
    "当前未建好 AI 账号，角色在你的账号里跑，前台照查但只防手滑。",
  "board.isolation_self_check_failed_title":
    "隔离自检未通过 — 已停止往 AI 账号派活",
  "board.isolation_self_check_failed_body":
    "检测到 AI 账号隔离边界失效，AI 可能够得着你的钥匙或本机隐私，请先修复以下未通过项。",
  "board.isolation_unverifiable_title": "隔离状态无法确认 — 请按未隔离对待",
  "board.isolation_unverifiable_body":
    "无法从后台确认 AI 账号隔离状态，正在自动重拉；核验通过前不会隐藏告警。",
  "board.isolation_refresh_failed_note": "刷新隔离详情失败，正在自动重拉。",
  "board.isolation_retry_button": "重新检查",
  "board.isolation_retrying_button": "检查中...",
  "board.isolation_machine_label": "电脑 {machine}",
  "board.isolation_check_with_detail": "{label}（{detail}）",
  "board.isolation_check_owner_home_access": "AI 账号可访问你的家目录",
  "board.isolation_check_owner_credentials_access":
    "AI 账号可读取你的登录凭证或私人词表",
  "board.isolation_check_owner_herdr_access":
    "AI 账号可连接你的 herdr-core 服务",
  "board.isolation_check_owner_ssh_agent_access":
    "AI 账号可连接你的 ssh-agent",
  "board.isolation_check_owner_process_env_access":
    "AI 账号可读取后台进程的环境变量",
  "board.isolation_check_sudo_escalation_possible":
    "AI 账号可执行免密 sudo 提权",
  "board.isolation_check_loopback_firewall_bypass":
    "AI 账号可连本机非放行回环端口",
  "board.isolation_check_lan_firewall_bypass":
    "AI 账号可连局域网或内网地址",
  "board.isolation_check_abstract_unix_socket_exposed":
    "检测到交办人或 X11 抽象 Unix socket 暴露给 AI 账号",
  "board.isolation_check_ai_account_write_credentials":
    "AI 账号内存在可往外写的 GitHub 凭证或 SSH 钥匙",
  "board.isolation_check_linger_disabled":
    "宿主机未开启 linger，AI 账号防火墙处于受限基线模式",
  "board.isolation_check_self_check_probe_failed":
    "隔离自检探针未能完成核验",
  "board.isolation_param_port": "端口 {port}",
  "board.isolation_param_socket_count": { other: "{count} 个抽象 socket" },
  "board.isolation_param_cred_gh_auth": "gh 登录凭证",
  "board.isolation_param_cred_git_credentials": "git 凭证文件",
  "board.isolation_param_cred_ssh_key_file": "SSH 钥匙文件",
  "board.isolation_param_cred_ssh_agent_key": "ssh-agent 内存钥匙",
  "board.isolation_param_net_ipv4": "IPv4",
  "board.isolation_param_net_ipv6": "IPv6",
  "board.isolation_param_net_both": "IPv4/IPv6",
  "board.provider_claude_code": "Claude Code",
  "board.provider_agy": "agy",
  "board.provider_codex": "Codex",
  "board.provider_other": "其他",
  "board.status_waiting_approval": "等你 · 要批准",
  "board.status_waiting_answer": "等你 · 要回答",
  "board.status_waiting_login": "等你 · 要登录",
  "board.status_working": "在干活",
  "board.status_new_reply": "有新回复",
  "board.status_error": "出错",
  "board.status_idle": "空着",
  "board.status_unreported": "不报状态",
  "board.mark_read_hint": "点一下标为看过",
  "board.mark_read_aria": "将 {name} 标为看过",
  "board.marking_read": "标记中...",
  "board.unreported_hint": "启动时错过上报，重开这个 AI 即可恢复报状态",
  "board.error_banner_dismiss": "知道了",
  "board.duration_under_minute": "不到 1 分钟",
  "board.duration_minutes": { other: "{count} 分钟" },
  "board.duration_hours": { other: "{count} 小时" },
  "board.duration_hours_minutes": "{hours} 小时 {minutes} 分钟",
  "board.duration_days": { other: "{count} 天" },
  "board.duration_days_hours": "{days} 天 {hours} 小时",
} as const;
