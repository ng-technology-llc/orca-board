function shQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function unescapeXml(value: string): string {
  return value
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

/**
 * Parses the `<key>EnvironmentVariables</key><dict>...</dict>` section of a
 * macOS launchd XML plist into a plain key/value record.
 */
export function parseLaunchdPlistEnvironment(
  plistText: string,
): Readonly<Record<string, string>> {
  const sectionMatch = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/u.exec(
    plistText,
  );
  const body = sectionMatch?.[1];
  if (body === undefined) return {};
  const out: Record<string, string> = {};
  const pairRe = /<key>([\s\S]*?)<\/key>\s*<string>([\s\S]*?)<\/string>/gu;
  for (const match of body.matchAll(pairRe)) {
    const rawKey = match[1];
    const rawVal = match[2];
    if (rawKey !== undefined && rawVal !== undefined) {
      out[unescapeXml(rawKey)] = unescapeXml(rawVal);
    }
  }
  return out;
}

export interface FakeLaunchctlScriptOptions {
  readonly logFile: string;
  readonly stateDir: string;
  readonly rejectOwnerDefault?: boolean;
}

/**
 * Generates a stateful POSIX sh stand-in for macOS `launchctl` used in isolated
 * e2e sandboxes. Tracks loaded `<domain>/<label>` jobs in `stateDir` so
 * `print` distinguishes domains from unloaded/loaded services, `bootstrap`
 * marks the plist's label as loaded, and `bootout` clears it immediately.
 */
export function buildFakeLaunchctlScript(options: FakeLaunchctlScriptOptions): string {
  const rejectBlock =
    options.rejectOwnerDefault === true
      ? [
          'for arg in "$@"; do',
          '  case "$arg" in orca-board.service|*io.orca-board.server*) exit 1 ;; esac',
          "done",
        ]
      : [];
  return [
    "#!/bin/sh",
    `printf '%s %s\\n' "$(basename "$0")" "$*" >> ${shQuote(options.logFile)}`,
    ...rejectBlock,
    `state_dir=${shQuote(options.stateDir)}`,
    'sub="$1"',
    'target="$2"',
    'case "$sub" in',
    "  print)",
    '    case "$target" in',
    "      */*/*)",
    '        key=$(printf "%s" "$target" | tr "/" "_")',
    '        if [ -f "$state_dir/$key" ]; then',
    '          printf "\\tstate = running\\n"',
    "          exit 0",
    "        fi",
    "        exit 113",
    "        ;;",
    "      *)",
    '        printf "domain ok\\n"',
    "        exit 0",
    "        ;;",
    "    esac",
    "    ;;",
    "  bootstrap)",
    '    plist="$3"',
    '    label=$(basename "$plist" .plist)',
    '    key=$(printf "%s/%s" "$target" "$label" | tr "/" "_")',
    '    mkdir -p "$state_dir"',
    '    : > "$state_dir/$key"',
    "    exit 0",
    "    ;;",
    "  bootout)",
    '    key=$(printf "%s" "$target" | tr "/" "_")',
    '    rm -f "$state_dir/$key"',
    "    exit 0",
    "    ;;",
    "esac",
    "exit 0",
    "",
  ].join("\n");
}
