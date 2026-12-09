import {
  AI_FIREWALL_BASELINE_UNIT,
  AI_FIREWALL_CONF_PATH,
  AI_FIREWALL_FULL_UNIT,
  AI_FIREWALL_HELPER_PATH,
  AI_FIREWALL_TABLE_NAME,
  renderLinuxFirewallBundle,
  type LinuxFirewallConfig,
} from "./nftables-rules.ts";
import {
  isValidBackendPort,
  isValidLinuxUsername,
  shellQuote,
  type HostFrontGateEndpoint,
} from "./shell-validation.ts";

export interface LinuxAdminScriptOptions {
  readonly aiUser: string;
  readonly ownerUser: string;
  readonly backendPort: number;
  readonly remoteHostFrontGateEndpoints?: readonly HostFrontGateEndpoint[];
  readonly allowTailscaleDns?: boolean;
}

const SUDOERS_DROPIN_PATH = "/etc/sudoers.d/90-orca-ai";
const SSHD_DENY_DROPIN_PATH = "/etc/ssh/sshd_config.d/90-orca-ai-deny.conf";
const OWNER_HOME_MODE_RECORD_PATH = "/etc/orca-board/owner-home-mode.orig";

function assertAdminScriptOptions(opts: LinuxAdminScriptOptions): void {
  if (!isValidLinuxUsername(opts.aiUser)) {
    throw new Error(`Invalid AI account username: ${opts.aiUser}`);
  }
  if (!isValidLinuxUsername(opts.ownerUser)) {
    throw new Error(`Invalid owner username: ${opts.ownerUser}`);
  }
  if (opts.aiUser === opts.ownerUser) {
    throw new Error("AI account username must differ from owner username");
  }
  if (!isValidBackendPort(opts.backendPort)) {
    throw new Error(`Invalid backend port: ${String(opts.backendPort)}`);
  }
}

function renderSetupHeaderAndAccountLines(opts: LinuxAdminScriptOptions): readonly string[] {
  return [
    "#!/usr/bin/env bash",
    "# orca-board Linux AI account admin setup script (ADR 0018).",
    "# Review every step below before running with: sudo bash <this-file>",
    "# Every step can be reversed with the companion undo script.",
    "set -euo pipefail",
    "",
    'if [ "$(id -u)" -ne 0 ]; then',
    '  echo "Run this script as root (e.g. sudo bash <script>)." >&2',
    "  exit 1",
    "fi",
    "",
    `AI_USER=${shellQuote(opts.aiUser)}`,
    `OWNER_USER=${shellQuote(opts.ownerUser)}`,
    'if [ "$AI_USER" = "$OWNER_USER" ]; then',
    '  echo "AI_USER and OWNER_USER must be different accounts." >&2',
    "  exit 1",
    "fi",
    'OWNER_HOME="$(getent passwd "$OWNER_USER" | cut -d: -f6)"',
    'if [ -z "$OWNER_HOME" ] || [ ! -d "$OWNER_HOME" ]; then',
    '  echo "Owner account $OWNER_USER not found." >&2',
    "  exit 1",
    "fi",
    "",
    "echo '[1/7] Tightening owner home directory permissions (0700)'",
    "mkdir -p -m 0755 /etc/orca-board",
    `if [ ! -f ${shellQuote(OWNER_HOME_MODE_RECORD_PATH)} ]; then`,
    `  stat -c '%a' "$OWNER_HOME" > ${shellQuote(OWNER_HOME_MODE_RECORD_PATH)}`,
    `  chmod 0600 ${shellQuote(OWNER_HOME_MODE_RECORD_PATH)}`,
    "fi",
    'chmod 0700 "$OWNER_HOME"',
    "",
    "echo '[2/7] Creating dedicated AI account with locked password'",
    'if ! id -u "$AI_USER" >/dev/null 2>&1; then',
    '  useradd -m -s /bin/bash "$AI_USER"',
    "fi",
    'passwd -l "$AI_USER" >/dev/null 2>&1 || true',
    'AI_UID="$(id -u "$AI_USER")"',
    'AI_HOME="$(getent passwd "$AI_USER" | cut -d: -f6)"',
    'chmod 0700 "$AI_HOME"',
  ];
}

function renderSetupAccessAndFirewallLines(
  fw: ReturnType<typeof renderLinuxFirewallBundle>,
): readonly string[] {
  return [
    "",
    "echo '[3/7] Denying SSH login for AI account'",
    "if [ -d /etc/ssh/sshd_config.d ]; then",
    `  printf 'DenyUsers %s\\n' "$AI_USER" > ${shellQuote(SSHD_DENY_DROPIN_PATH)}`,
    `  chmod 0644 ${shellQuote(SSHD_DENY_DROPIN_PATH)}`,
    "  if command -v sshd >/dev/null 2>&1 && sshd -t 2>/dev/null; then",
    "    systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true",
    "  fi",
    "fi",
    "",
    "echo '[4/7] Installing one-way sudoers rule (owner -> AI account only)'",
    `SUDOERS_TMP="$(mktemp /etc/sudoers.d/.orca-ai-tmp.XXXXXX)"`,
    'printf "%s ALL=(%s) NOPASSWD: ALL\\n" "$OWNER_USER" "$AI_USER" > "$SUDOERS_TMP"',
    'chmod 0440 "$SUDOERS_TMP"',
    'visudo -cf "$SUDOERS_TMP"',
    `mv "$SUDOERS_TMP" ${shellQuote(SUDOERS_DROPIN_PATH)}`,
    "",
    "echo '[5/7] Installing two-stage Linux nftables egress firewall'",
    `cat <<'ORCA_FW_CONF_EOF' > ${shellQuote(AI_FIREWALL_CONF_PATH)}`,
    fw.configFileContent.trimEnd(),
    "ORCA_FW_CONF_EOF",
    `chmod 0644 ${shellQuote(AI_FIREWALL_CONF_PATH)}`,
    `cat <<'ORCA_FW_BIN_EOF' > ${shellQuote(AI_FIREWALL_HELPER_PATH)}`,
    fw.helperScriptContent.trimEnd(),
    "ORCA_FW_BIN_EOF",
    `chmod 0755 ${shellQuote(AI_FIREWALL_HELPER_PATH)}`,
    `cat <<'ORCA_FW_BASE_UNIT_EOF' > /etc/systemd/system/${AI_FIREWALL_BASELINE_UNIT}`,
    fw.baselineUnitContent.trimEnd(),
    "ORCA_FW_BASE_UNIT_EOF",
    `chmod 0644 /etc/systemd/system/${AI_FIREWALL_BASELINE_UNIT}`,
    `cat <<'ORCA_FW_FULL_UNIT_EOF' | sed "s/__AI_UID__/\${AI_UID}/g" > /etc/systemd/system/${AI_FIREWALL_FULL_UNIT}`,
    fw.fullUnitTemplateContent.trimEnd(),
    "ORCA_FW_FULL_UNIT_EOF",
    `chmod 0644 /etc/systemd/system/${AI_FIREWALL_FULL_UNIT}`,
    "",
    "echo '[6/7] Enabling firewall units and applying baseline rules before linger'",
    "systemctl daemon-reload",
    `systemctl enable ${AI_FIREWALL_BASELINE_UNIT} ${AI_FIREWALL_FULL_UNIT}`,
    `${AI_FIREWALL_HELPER_PATH} baseline`,
    "",
    "echo '[7/7] Enabling systemd linger and upgrading firewall to full mode'",
    "if command -v loginctl >/dev/null 2>&1; then",
    '  loginctl enable-linger "$AI_USER"',
    '  systemctl start "user@${AI_UID}.service" 2>/dev/null || true',
    "fi",
    `${AI_FIREWALL_HELPER_PATH} full`,
    'echo "Done. AI account $AI_USER (uid=$AI_UID) and nftables firewall are active."',
    "",
  ];
}

/**
 * Generates an auditable, self-contained plaintext Linux setup script that the
 * owner reviews and runs once with sudo (ADR 0018). Never embeds host-specific
 * paths or machine names; every action has a matching reversal in the undo script.
 */
export function renderLinuxAdminSetupScript(
  opts: LinuxAdminScriptOptions,
): string {
  assertAdminScriptOptions(opts);
  const fwCfg: LinuxFirewallConfig = {
    aiUser: opts.aiUser,
    backendPort: opts.backendPort,
    ...(opts.remoteHostFrontGateEndpoints !== undefined
      ? { remoteHostFrontGateEndpoints: opts.remoteHostFrontGateEndpoints }
      : {}),
    ...(opts.allowTailscaleDns !== undefined
      ? { allowTailscaleDns: opts.allowTailscaleDns }
      : {}),
  };
  const fw = renderLinuxFirewallBundle(fwCfg);
  return [
    ...renderSetupHeaderAndAccountLines(opts),
    ...renderSetupAccessAndFirewallLines(fw),
  ].join("\n");
}

function renderUndoLockAndStopLines(
  opts: Pick<LinuxAdminScriptOptions, "aiUser" | "ownerUser">,
): readonly string[] {
  return [
    "#!/usr/bin/env bash",
    "# orca-board Linux AI account undo script (ADR 0018).",
    "# Reverses all changes made by the setup script. Pass --remove-home to delete the AI home dir.",
    "set -euo pipefail",
    "",
    'if [ "$(id -u)" -ne 0 ]; then',
    '  echo "Run this script as root (e.g. sudo bash <script> [--remove-home])." >&2',
    "  exit 1",
    "fi",
    "",
    'REMOVE_HOME="0"',
    'if [ "${1:-}" = "--remove-home" ]; then REMOVE_HOME="1"; fi',
    `AI_USER=${shellQuote(opts.aiUser)}`,
    `OWNER_USER=${shellQuote(opts.ownerUser)}`,
    'AI_UID="$(id -u "$AI_USER" 2>/dev/null || true)"',
    'AI_HOME="$(getent passwd "$AI_USER" 2>/dev/null | cut -d: -f6 || true)"',
    'if [ -z "$AI_HOME" ]; then AI_HOME="/home/${AI_USER}"; fi',
    "",
    "echo '[1/7] Locking AI account and removing sudoers/sshd drop-ins'",
    'if [ -n "$AI_UID" ]; then',
    '  passwd -l "$AI_USER" >/dev/null 2>&1 || true',
    '  usermod -L "$AI_USER" >/dev/null 2>&1 || true',
    "fi",
    `rm -f ${shellQuote(SUDOERS_DROPIN_PATH)}`,
    `if [ -f ${shellQuote(SSHD_DENY_DROPIN_PATH)} ]; then`,
    `  rm -f ${shellQuote(SSHD_DENY_DROPIN_PATH)}`,
    "  if command -v sshd >/dev/null 2>&1 && sshd -t 2>/dev/null; then",
    "    systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true",
    "  fi",
    "fi",
    "",
    "echo '[2/7] Disabling linger and stopping all AI user processes'",
    'if [ -n "$AI_UID" ]; then',
    '  loginctl disable-linger "$AI_USER" 2>/dev/null || true',
    '  systemctl stop "user@${AI_UID}.service" 2>/dev/null || true',
    '  pkill -TERM -u "$AI_USER" 2>/dev/null || true',
    "  for _ in 1 2 3 4 5 6 7 8 9 10; do",
    '    if ! pgrep -u "$AI_USER" >/dev/null 2>&1; then break; fi',
    "    sleep 0.5",
    "  done",
    '  if pgrep -u "$AI_USER" >/dev/null 2>&1; then',
    '    pkill -KILL -u "$AI_USER" 2>/dev/null || true',
    "    for _ in 1 2 3 4; do",
    '      if ! pgrep -u "$AI_USER" >/dev/null 2>&1; then break; fi',
    "      sleep 0.5",
    "    done",
    "  fi",
    "fi",
  ];
}

function renderUndoFirewallRemovalLines(): readonly string[] {
  return [
    "",
    "echo '[7/7] Removing nftables rules and systemd firewall units'",
    `systemctl disable --now ${AI_FIREWALL_FULL_UNIT} ${AI_FIREWALL_BASELINE_UNIT} 2>/dev/null || true`,
    `rm -f /etc/systemd/system/${AI_FIREWALL_FULL_UNIT} /etc/systemd/system/${AI_FIREWALL_BASELINE_UNIT}`,
    "systemctl daemon-reload 2>/dev/null || true",
    `nft delete table inet ${AI_FIREWALL_TABLE_NAME} 2>/dev/null || true`,
    `rm -f ${shellQuote(AI_FIREWALL_HELPER_PATH)} ${shellQuote(AI_FIREWALL_CONF_PATH)}`,
    "rmdir /etc/orca-board 2>/dev/null || true",
    'echo "Undo complete."',
    "",
  ];
}

function renderUndoCleanupAndHomeLines(): readonly string[] {
  return [
    "",
    "echo '[3/7] Removing AI crontab and at jobs'",
    "if command -v crontab >/dev/null 2>&1; then",
    '  crontab -r -u "$AI_USER" 2>/dev/null || true',
    "fi",
    "if command -v atq >/dev/null 2>&1 && command -v atrm >/dev/null 2>&1; then",
    "  while read -r job_id; do",
    '    [ -n "$job_id" ] && atrm "$job_id" 2>/dev/null || true',
    '  done < <(atq 2>/dev/null | awk -v u="$AI_USER" \'$NF == u { print $1 }\' || true)',
    "fi",
    "",
    "echo '[4/7] Cleaning AI-owned files in /tmp, /var/tmp, and /dev/shm'",
    'if [ -n "$AI_UID" ]; then',
    "  for tmp_dir in /tmp /var/tmp /dev/shm; do",
    '    if [ -d "$tmp_dir" ]; then',
    '      find "$tmp_dir" -xdev -mindepth 1 -uid "$AI_UID" -delete 2>/dev/null || true',
    "    fi",
    "  done",
    "fi",
    "",
    "echo '[5/7] Removing AI account'",
    "USERDEL_RC=0",
    'if id -u "$AI_USER" >/dev/null 2>&1; then',
    '  if [ "$REMOVE_HOME" = "1" ]; then',
    '    userdel -r "$AI_USER" || USERDEL_RC=$?',
    "  else",
    '    if userdel "$AI_USER"; then',
    '      echo "AI account removed; home directory preserved at $AI_HOME (re-run with --remove-home to remove)."',
    "    else",
    "      USERDEL_RC=$?",
    "    fi",
    "  fi",
    '  if [ "$USERDEL_RC" -ne 0 ]; then',
    '    echo "Error: userdel failed (rc=$USERDEL_RC). Keeping firewall active and owner home at 0700; stop remaining $AI_USER processes and re-run this undo script." >&2',
    '    exit "$USERDEL_RC"',
    "  fi",
    'elif [ "$REMOVE_HOME" = "1" ] && [ "$AI_HOME" = "/home/${AI_USER}" ] && [ -d "$AI_HOME" ]; then',
    '  rm -rf -- "$AI_HOME"',
    '  echo "Removed preserved AI home directory $AI_HOME."',
    "fi",
    "",
    "echo '[6/7] Restoring owner home permissions from backup'",
    `if [ -f ${shellQuote(OWNER_HOME_MODE_RECORD_PATH)} ]; then`,
    `  ORIG_MODE="$(tr -d '[:space:]' < ${shellQuote(OWNER_HOME_MODE_RECORD_PATH)})"`,
    '  OWNER_HOME="$(getent passwd "$OWNER_USER" | cut -d: -f6 || true)"',
    '  if [ -n "$OWNER_HOME" ] && [ -d "$OWNER_HOME" ] && [[ "$ORIG_MODE" =~ ^[0-7]{3,4}$ ]]; then',
    '    chmod "$ORIG_MODE" "$OWNER_HOME"',
    '    echo "Restored $OWNER_HOME permissions to $ORIG_MODE."',
    `    rm -f ${shellQuote(OWNER_HOME_MODE_RECORD_PATH)}`,
    "  else",
    `    echo "Could not validate saved owner home mode; backup preserved at ${OWNER_HOME_MODE_RECORD_PATH}." >&2`,
    "  fi",
    "fi",
  ];
}

/**
 * Generates the companion plaintext Linux undo script reversing every change
 * made by `renderLinuxAdminSetupScript`. Pass `--remove-home` to also remove
 * the AI account's home directory.
 */
export function renderLinuxAdminUndoScript(
  opts: Pick<LinuxAdminScriptOptions, "aiUser" | "ownerUser">,
): string {
  if (!isValidLinuxUsername(opts.aiUser) || !isValidLinuxUsername(opts.ownerUser)) {
    throw new Error("Invalid username for Linux admin undo script");
  }
  return [
    ...renderUndoLockAndStopLines(opts),
    ...renderUndoCleanupAndHomeLines(),
    ...renderUndoFirewallRemovalLines(),
  ].join("\n");
}
