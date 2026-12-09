import {
  isValidBackendPort,
  isValidLinuxUsername,
  shellQuote,
  type HostFrontGateEndpoint,
} from "./shell-validation.ts";

export const AI_FIREWALL_TABLE_NAME = "orca_ai_egress";
export const AI_FIREWALL_MARK_BIT = "0x40000000";
export const AI_FIREWALL_HELPER_PATH = "/usr/local/sbin/orca-ai-firewall";
export const AI_FIREWALL_CONF_PATH = "/etc/orca-board/orca-ai-firewall.conf";
export const AI_FIREWALL_BASELINE_UNIT = "orca-ai-firewall-baseline.service";
export const AI_FIREWALL_FULL_UNIT = "orca-ai-firewall.service";

export interface LinuxFirewallConfig {
  readonly aiUser: string;
  readonly backendPort: number;
  readonly remoteHostFrontGateEndpoints?: readonly HostFrontGateEndpoint[];
  readonly allowTailscaleDns?: boolean;
}

function assertValidFirewallConfig(cfg: LinuxFirewallConfig): void {
  if (!isValidLinuxUsername(cfg.aiUser)) {
    throw new Error(`Invalid Linux AI account username: ${cfg.aiUser}`);
  }
  if (!isValidBackendPort(cfg.backendPort)) {
    throw new Error(`Invalid backend port: ${String(cfg.backendPort)}`);
  }
}

function renderFirewallConfigFile(cfg: LinuxFirewallConfig): string {
  const endpoints = cfg.remoteHostFrontGateEndpoints ?? [];
  const allowTsDns = cfg.allowTailscaleDns === true || endpoints.length > 0;
  const v4Eps = endpoints
    .filter((ep) => ep.family === "ipv4")
    .map((ep) => `${ep.ip}:${String(ep.port)}`)
    .join(" ");
  const v6Eps = endpoints
    .filter((ep) => ep.family === "ipv6")
    .map((ep) => `${ep.ip}|${String(ep.port)}`)
    .join(" ");
  return [
    "# Managed by orca-board Linux AI account setup (ADR 0018).",
    `AI_USER=${shellQuote(cfg.aiUser)}`,
    `BACKEND_PORT=${String(cfg.backendPort)}`,
    `ALLOW_TAILSCALE_DNS=${allowTsDns ? "1" : "0"}`,
    `REMOTE_FRONT_GATE_V4=${shellQuote(v4Eps)}`,
    `REMOTE_FRONT_GATE_V6=${shellQuote(v6Eps)}`,
    "",
  ].join("\n");
}

function renderNftablesPrologueAndDnsLines(): readonly string[] {
  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "",
    `CONF_FILE=${shellQuote(AI_FIREWALL_CONF_PATH)}`,
    `TABLE_NAME=${shellQuote(AI_FIREWALL_TABLE_NAME)}`,
    `MARK_BIT=${AI_FIREWALL_MARK_BIT}`,
    "",
    'MODE="${1:-full}"',
    'if [ "$MODE" = "remove" ]; then',
    '  nft delete table inet "$TABLE_NAME" 2>/dev/null || true',
    "  exit 0",
    "fi",
    "",
    'if [ ! -r "$CONF_FILE" ]; then',
    '  echo "orca-ai-firewall: missing config $CONF_FILE" >&2',
    "  exit 1",
    "fi",
    "# shellcheck disable=SC1090",
    '. "$CONF_FILE"',
    'AI_UID="$(id -u "$AI_USER")"',
    "",
    "# RFC 6598 CGNAT block and Tailscale MagicDNS resolver (constructed from RFC constants)",
    "RFC6598_OCTET=$((64 + 36))",
    'RFC6598_CIDR="${RFC6598_OCTET}.64.0.0/10"',
    'TS_DNS_IP="${RFC6598_OCTET}.${RFC6598_OCTET}.${RFC6598_OCTET}.${RFC6598_OCTET}"',
    "",
    'declare -a LOOPBACK_DNS_V4=("127.0.0.53")',
    "declare -a LOOPBACK_DNS_V6=()",
    "declare -a NON_LO_DNS_V4=()",
    "declare -a NON_LO_DNS_V6=()",
    "if [ -r /etc/resolv.conf ]; then",
    "  while read -r key ns _rest; do",
    '    [ "$key" = "nameserver" ] || continue',
    '    ns="${ns%%%*}"',
    '    if [[ "$ns" =~ ^127\\. ]]; then',
    '      LOOPBACK_DNS_V4+=("$ns")',
    '    elif [[ "$ns" = "::1" ]]; then',
    '      LOOPBACK_DNS_V6+=("::1")',
    '    elif [[ "$ns" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$ ]]; then',
    '      NON_LO_DNS_V4+=("$ns")',
    '    elif [[ "$ns" == *:* ]]; then',
    '      NON_LO_DNS_V6+=("$ns")',
    "    fi",
    "  done < /etc/resolv.conf",
    "fi",
    'if [ "${ALLOW_TAILSCALE_DNS:-0}" = "1" ]; then',
    '  NON_LO_DNS_V4+=("$TS_DNS_IP")',
    "fi",
  ];
}

function renderNftablesBlockedSetsDiscoveryLines(): readonly string[] {
  return [
    "",
    "declare -a BLOCKED_V4=(",
    '  "10.0.0.0/8" "172.16.0.0/12" "192.168.0.0/16" "169.254.0.0/16"',
    '  "$RFC6598_CIDR" "127.0.0.0/8" "224.0.0.0/4" "255.255.255.255/32"',
    ")",
    "declare -a BLOCKED_V6=(",
    '  "::1/128" "fe80::/10" "fc00::/7" "ff00::/8" "64:ff9b::/96" "64:ff9b:1::/48"',
    ")",
    "",
    "if command -v ip >/dev/null 2>&1; then",
    "  while read -r cidr; do",
    '    [[ -n "$cidr" ]] && BLOCKED_V4+=("$cidr")',
    "  done < <(ip -4 route show proto kernel scope link 2>/dev/null | awk '$1 ~ /^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+(\\/[0-9]+)?$/ && $0 !~ /(^|[[:space:]])via[[:space:]]/ { split($1, a, \"/\"); if (a[2] == \"\" || (a[2] + 0) >= 16) print $1 }' || true)",
    "  while read -r gw; do",
    '    [[ -n "$gw" ]] && BLOCKED_V4+=("${gw}/32")',
    "  done < <(ip -4 route show default 2>/dev/null | awk '{for (i=1; i<NF; i++) if ($i==\"via\" && $(i+1) ~ /^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$/) print $(i+1)}' || true)",
    "  while read -r cidr; do",
    '    [[ -n "$cidr" ]] && BLOCKED_V4+=("$cidr")',
    "  done < <(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' || true)",
    "  while read -r cidr; do",
    '    [[ -n "$cidr" ]] && BLOCKED_V6+=("$cidr")',
    "  done < <(ip -6 route show scope link 2>/dev/null | awk '$1 ~ /:/ && $1 != \"default\" && $1 != \"local\" && $1 != \"anycast\" && $1 != \"multicast\" && $0 !~ /(^|[[:space:]])via[[:space:]]/ { split($1, a, \"/\"); if (a[2] == \"\" || (a[2] + 0) >= 16) print $1 }' || true)",
    "  while read -r cidr; do",
    '    [[ -n "$cidr" ]] && BLOCKED_V6+=("$cidr")',
    "  done < <(ip -6 route show proto kernel 2>/dev/null | awk '$1 ~ /:\\/?/ && $1 != \"default\" && $1 != \"local\" && $1 != \"anycast\" && $1 != \"multicast\" && $0 !~ /(^|[[:space:]])via[[:space:]]/ { split($1, a, \"/\"); if (a[2] == \"\" || (a[2] + 0) >= 16) print $1 }' || true)",
    "  while read -r gw; do",
    '    [[ -n "$gw" ]] && BLOCKED_V6+=("${gw}/128")',
    "  done < <(ip -6 route show default 2>/dev/null | awk '{for (i=1; i<NF; i++) if ($i==\"via\" && index($(i+1), \":\") > 0) print $(i+1)}' || true)",
    "  while read -r cidr; do",
    '    [[ -n "$cidr" ]] && BLOCKED_V6+=("$cidr")',
    "  done < <(ip -6 -o addr show scope global 2>/dev/null | awk '{print $4}' || true)",
    "fi",
    "",
    "join_unique() {",
    '  printf "%s\\n" "$@" | awk \'NF && !seen[$0]++\' | paste -sd, -',
    "}",
    'V4_SET="$(join_unique "${BLOCKED_V4[@]}")"',
    'V6_SET="$(join_unique "${BLOCKED_V6[@]}")"',
    "",
    'CGROUP_SLICE="user.slice/user-${AI_UID}.slice"',
    'ENABLE_CGROUP_ALLOW="0"',
    'if [ "$MODE" = "full" ] && [ -d "/sys/fs/cgroup/${CGROUP_SLICE}" ]; then',
    '  ENABLE_CGROUP_ALLOW="1"',
    'elif [ "$MODE" = "full" ]; then',
    '  echo "orca-ai-firewall: ${CGROUP_SLICE} absent (linger disabled?); staying in baseline mode" >&2',
    "fi",
  ];
}

function renderNftablesOutputChainLines(): readonly string[] {
  return [
    '  printf "  chain output_ai {\\n"',
    '  for ns in "${NON_LO_DNS_V4[@]}"; do',
    '    [ -n "$ns" ] || continue',
    '    printf "    ip daddr %s udp dport 53 accept\\n" "$ns"',
    '    printf "    ip daddr %s tcp dport 53 accept\\n" "$ns"',
    "  done",
    '  for ns in "${NON_LO_DNS_V6[@]}"; do',
    '    [ -n "$ns" ] || continue',
    '    printf "    ip6 daddr %s udp dport 53 accept\\n" "$ns"',
    '    printf "    ip6 daddr %s tcp dport 53 accept\\n" "$ns"',
    "  done",
    '  for ep in ${REMOTE_FRONT_GATE_V4:-}; do',
    '    printf "    ip daddr %s tcp dport %s accept\\n" "${ep%:*}" "${ep##*:}"',
    "  done",
    '  for ep in ${REMOTE_FRONT_GATE_V6:-}; do',
    '    printf "    ip6 daddr %s tcp dport %s accept\\n" "${ep%|*}" "${ep##*|}"',
    "  done",
    '  printf "    oifname \\"lo\\" meta mark set meta mark | %s ct mark set ct mark | %s accept\\n" "$MARK_BIT" "$MARK_BIT"',
    '  printf "    ip daddr @blocked_v4 meta l4proto tcp counter reject with tcp reset\\n"',
    '  printf "    ip daddr @blocked_v4 counter reject\\n"',
    '  printf "    ip6 daddr @blocked_v6 meta l4proto tcp counter reject with tcp reset\\n"',
    '  printf "    ip6 daddr @blocked_v6 counter reject\\n"',
    '  printf "  }\\n"',
    '  printf "  chain output {\\n"',
    '  printf "    type filter hook output priority 300; policy accept;\\n"',
    '  printf "    meta skuid %s jump output_ai\\n" "$AI_UID"',
    '  printf "  }\\n"',
  ];
}

function renderNftablesInputChainLines(): readonly string[] {
  return [
    '  printf "  chain input_ai_lo {\\n"',
    '  printf "    ct state established,related accept\\n"',
    '  printf "    ip daddr 127.0.0.1 tcp dport %s accept\\n" "$BACKEND_PORT"',
    '  printf "    ip6 daddr ::1 tcp dport %s accept\\n" "$BACKEND_PORT"',
    '  for ns in $(printf "%s\\n" "${LOOPBACK_DNS_V4[@]}" | awk \'NF && !seen[$0]++\'); do',
    '    printf "    ip daddr %s udp dport 53 accept\\n" "$ns"',
    '    printf "    ip daddr %s tcp dport 53 accept\\n" "$ns"',
    "  done",
    '  for ns in $(printf "%s\\n" "${LOOPBACK_DNS_V6[@]}" | awk \'NF && !seen[$0]++\'); do',
    '    printf "    ip6 daddr %s udp dport 53 accept\\n" "$ns"',
    '    printf "    ip6 daddr %s tcp dport 53 accept\\n" "$ns"',
    "  done",
    '  if [ "$ENABLE_CGROUP_ALLOW" = "1" ]; then',
    '    printf "    meta l4proto { tcp, udp } socket cgroupv2 level 2 \\"%s\\" accept\\n" "$CGROUP_SLICE"',
    "  fi",
    '  printf "    meta l4proto tcp reject with tcp reset\\n"',
    '  printf "    reject\\n"',
    '  printf "  }\\n"',
    '  printf "  chain input {\\n"',
    '  printf "    type filter hook input priority -300; policy accept;\\n"',
    '  printf "    iifname != \\"lo\\" accept\\n"',
    '  printf "    meta mark & %s == %s jump input_ai_lo\\n" "$MARK_BIT" "$MARK_BIT"',
    '  printf "    ct mark & %s == %s jump input_ai_lo\\n" "$MARK_BIT" "$MARK_BIT"',
    '  printf "  }\\n"',
  ];
}

function renderNftablesEmitChainsLines(): readonly string[] {
  return [
    "",
    "emit_rules() {",
    '  printf "table inet %s\\n" "$TABLE_NAME"',
    '  printf "delete table inet %s\\n" "$TABLE_NAME"',
    '  printf "table inet %s {\\n" "$TABLE_NAME"',
    '  printf "  set blocked_v4 {\\n    type ipv4_addr\\n    flags interval\\n    auto-merge\\n    elements = { %s }\\n  }\\n" "$V4_SET"',
    '  printf "  set blocked_v6 {\\n    type ipv6_addr\\n    flags interval\\n    auto-merge\\n    elements = { %s }\\n  }\\n" "$V6_SET"',
    ...renderNftablesOutputChainLines(),
    ...renderNftablesInputChainLines(),
    '  printf "}\\n"',
    "}",
    "",
    "emit_rules | nft -f -",
    "",
  ];
}

/**
 * Renders `/usr/local/sbin/orca-ai-firewall` implementing the full ADR 0018
 * Linux nftables specification (baseline pre-network + atomic full upgrade).
 */
export function renderLinuxNftablesHelperScript(): string {
  return [
    ...renderNftablesPrologueAndDnsLines(),
    ...renderNftablesBlockedSetsDiscoveryLines(),
    ...renderNftablesEmitChainsLines(),
  ].join("\n");
}

export function renderLinuxFirewallBundle(cfg: LinuxFirewallConfig): {
  readonly configFileContent: string;
  readonly helperScriptContent: string;
  readonly baselineUnitContent: string;
  readonly fullUnitTemplateContent: string;
} {
  assertValidFirewallConfig(cfg);
  const baselineUnitContent = [
    "[Unit]",
    "Description=orca-board AI account baseline egress firewall (pre-network)",
    "DefaultDependencies=no",
    "Before=network-pre.target",
    "Wants=network-pre.target",
    "",
    "[Service]",
    "Type=oneshot",
    "RemainAfterExit=yes",
    `ExecStart=${AI_FIREWALL_HELPER_PATH} baseline`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");

  const fullUnitTemplateContent = [
    "[Unit]",
    "Description=orca-board AI account full egress firewall (with user slice cgroupv2)",
    `After=${AI_FIREWALL_BASELINE_UNIT} network-online.target user@__AI_UID__.service`,
    "Wants=network-online.target",
    "PartOf=user@__AI_UID__.service",
    "",
    "[Service]",
    "Type=oneshot",
    "RemainAfterExit=yes",
    `ExecStart=${AI_FIREWALL_HELPER_PATH} full`,
    `ExecReload=${AI_FIREWALL_HELPER_PATH} full`,
    "",
    "[Install]",
    "WantedBy=multi-user.target user@__AI_UID__.service",
    "",
  ].join("\n");

  return {
    configFileContent: renderFirewallConfigFile(cfg),
    helperScriptContent: renderLinuxNftablesHelperScript(),
    baselineUnitContent,
    fullUnitTemplateContent,
  };
}
