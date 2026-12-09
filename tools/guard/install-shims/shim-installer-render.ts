import { isAbsolute } from "node:path";
import {
  GIT_AI_ENV_WHITELIST,
  GIT_FAST_PATH_REV_PARSE_FLAGS,
  GIT_GLOBAL_BOOLEAN_FLAGS,
  GIT_GLOBAL_EQUALS_FLAGS,
  GIT_GLOBAL_EXIT_FLAGS,
  GIT_GLOBAL_VALUE_FLAGS,
  GIT_GUARD_DENIED_ENV_KEYS,
} from "@orca-board/outbound-args";

export interface InstallShimsCliOptions {
  readonly showHelp: boolean;
  readonly sourceRoot?: string;
  readonly binDir?: string;
  readonly installDir?: string;
  readonly realGit?: string;
  readonly realGh?: string;
  readonly nodeBin?: string;
  readonly gitleaksBin?: string;
  readonly privateConfig?: string;
  readonly bashBin?: string;
}

export interface LauncherRenderParams {
  readonly version: string;
  readonly digest: string;
  readonly bashBin: string;
  readonly nodeBin: string;
  readonly realGit: string;
  readonly realGh: string;
  readonly gitleaksBin: string;
  readonly privateConfig: string;
  readonly gitShimPath: string;
  readonly ghShimPath: string;
  readonly releaseDir: string;
}

const VALUE_FLAG_KEYS: Readonly<Record<string, keyof Omit<InstallShimsCliOptions, "showHelp">>> = {
  "--source-root": "sourceRoot",
  "--bin-dir": "binDir",
  "--install-dir": "installDir",
  "--real-git": "realGit",
  "--real-gh": "realGh",
  "--node-bin": "nodeBin",
  "--gitleaks-bin": "gitleaksBin",
  "--private-config": "privateConfig",
  "--bash-bin": "bashBin",
};

export const INSTALL_SHIMS_USAGE = [
  "用法：node tools/install-shims.ts [选项]",
  "",
  "把防泄露替身（git、gh）及其检查代码和依赖打包安装到带版本的只读独立快照目录，",
  "并生成路径与快照摘要全部写死、不依赖 HOME 或 PATH 的两个启动文件。",
  "",
  "选项：",
  "  --bin-dir <dir>         启动文件目录（默认 $HOME/.local/bin）",
  "  --install-dir <dir>     版本快照根目录（默认 ${XDG_DATA_HOME:-$HOME/.local/share}/orca-board-shims；不能装进 orca-board 默认配置/数据/状态目录）",
  "  --source-root <dir>     orca-board 仓库根目录（默认当前脚本所在仓库）",
  "  --real-git <path>       真 git 绝对路径（默认从系统可信路径跳过替身发现）",
  "  --real-gh <path>        真 gh 绝对路径（默认从系统可信路径跳过替身发现）",
  "  --node-bin <path>       node 绝对路径（默认当前运行的 node）",
  "  --gitleaks-bin <path>   gitleaks 绝对路径（默认从可信路径发现）",
  "  --private-config <path> 本机私人词配置绝对路径（默认 ORCA_BOARD_PRIVATE_GITLEAKS，否则账号配置目录下的 gitleaks-private.toml：绝对路径的 XDG_CONFIG_HOME 或 ~/.config 下的 orca-board/）",
  "  --bash-bin <path>       bash 绝对路径（默认从系统可信路径发现）",
  "  -h, --help              显示此帮助",
  "",
].join("\n");

export function assertSafePathValue(value: string, label: string): void {
  if (value.length === 0 || !isAbsolute(value)) {
    throw new Error(`${label} 必须是绝对路径：${value}`);
  }
  if (/[\0\r\n]/u.test(value)) {
    throw new Error(`${label} 不能包含空字节或换行符`);
  }
}

export function assertValidShebangBinary(bashBin: string): void {
  assertSafePathValue(bashBin, "bash 路径");
  if (/\s/u.test(bashBin)) {
    throw new Error(`bash 路径不能包含空白字符（shebang 不支持含空格的路径）：${bashBin}`);
  }
}

export function shellSingleQuote(value: string): string {
  if (/[\0\r\n]/u.test(value)) {
    throw new Error("启动脚本字段不能包含空字节或换行符");
  }
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function rewriteScriptShebang(scriptContent: string, bashBin: string): string {
  assertValidShebangBinary(bashBin);
  const normalized = scriptContent.replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("#!")) {
    return `#!${bashBin}\n${normalized}`;
  }
  const firstNewline = normalized.indexOf("\n");
  return firstNewline === -1
    ? `#!${bashBin}\n`
    : `#!${bashBin}${normalized.slice(firstNewline)}`;
}

function renderGitFastPathEnvLines(): readonly string[] {
  const deniedEnvCase = [
    ...[...GIT_GUARD_DENIED_ENV_KEYS].sort(),
    "GIT_CONFIG_KEY_*",
    "GIT_CONFIG_VALUE_*",
    "DYLD_*",
  ].join("|");
  const envWhitelistCase = [...GIT_AI_ENV_WHITELIST].sort().join("|");
  return [
    'if [ "$fast_passthrough" -eq 1 ]; then',
    "  for _orca_v in $(compgen -e); do",
    '    case "$_orca_v" in',
    `      ${deniedEnvCase}) fast_passthrough=0; break ;;`,
    "    esac",
    "  done",
    "fi",
    'if [ "$fast_passthrough" -eq 1 ]; then',
    "  for _orca_ed in EDITOR VISUAL GIT_EDITOR GIT_SEQUENCE_EDITOR; do",
    '    _orca_ed_val="${!_orca_ed:-}"',
    '    case "$_orca_ed_val" in',
    '      ""|:|true|vi|vim|nvim|nano|emacs|emacsclient|code|subl|micro) ;;',
    "      *) fast_passthrough=0; break ;;",
    "    esac",
    "  done",
    "fi",
    'if [ "$fast_passthrough" -eq 1 ]; then',
    "  for _orca_v in $(compgen -e); do",
    '    case "$_orca_v" in',
    `      ${envWhitelistCase}) ;;`,
    '      *) unset -v "$_orca_v" 2>/dev/null || true ;;',
    "    esac",
    "  done",
    '  ORCA_BOARD_GIT_DEPTH="$((depth + 1))" exec "$real_git" "$@"',
    "fi",
  ];
}

function renderGitFastPathLines(): readonly string[] {
  const valueFlagsCase = [...GIT_GLOBAL_VALUE_FLAGS].join("|");
  const exitFlagsCase = [...GIT_GLOBAL_EXIT_FLAGS].join("|");
  const singleGlobalCase = [
    ...GIT_GLOBAL_BOOLEAN_FLAGS,
    ...[...GIT_GLOBAL_EQUALS_FLAGS].map((flag) => `${flag}=*`),
  ].join("|");
  const revParseFlagsCase = [...GIT_FAST_PATH_REV_PARSE_FLAGS].sort().join("|");
  return [
    'subcmd=""',
    "skip_next=0",
    "fast_exit=0",
    "needs_guard=0",
    "in_rev_parse=0",
    'for arg in "$@"; do',
    '  if [ "$in_rev_parse" -eq 1 ]; then',
    '    case "$arg" in',
    `      ${revParseFlagsCase}) ;;`,
    "      -*) needs_guard=1; break ;;",
    "      *) ;;",
    "    esac",
    "    continue",
    "  fi",
    '  if [ "$skip_next" -eq 1 ]; then skip_next=0; continue; fi',
    '  case "$arg" in',
    `    ${valueFlagsCase}) skip_next=1 ;;`,
    `    ${exitFlagsCase}) fast_exit=1; break ;;`,
    `    ${singleGlobalCase}) ;;`,
    "    -*) needs_guard=1; break ;;",
    '    rev-parse) subcmd="$arg"; in_rev_parse=1 ;;',
    '    *) subcmd="$arg"; needs_guard=1; break ;;',
    "  esac",
    "done",
    "fast_passthrough=0",
    'if [ "$needs_guard" -eq 0 ] && [ "$skip_next" -eq 0 ]; then',
    '  if [ "$fast_exit" -eq 1 ] || [ -z "$subcmd" ] || [ "$in_rev_parse" -eq 1 ]; then',
    "    fast_passthrough=1",
    "  fi",
    "fi",
    ...renderGitFastPathEnvLines(),
  ];
}

export function renderGitLauncherScript(params: LauncherRenderParams): string {
  assertValidShebangBinary(params.bashBin);
  const checkEntry = `${params.releaseDir}/check-git-push.mjs`;
  const reinstallHint = "请运行 node tools/install-shims.ts 重新安装防泄露替身（见 docs/push-guard.md）。";
  return [
    `#!${params.bashBin}`,
    `# 由 orca-board tools/install-shims.ts 生成（version: ${params.version}）`,
    "# 内联纯 bash 快速分流，路径与快照 SHA-256 全部写死，不依赖 HOME 或 PATH。",
    "set -euo pipefail",
    `reinstall_hint=${shellSingleQuote(reinstallHint)}`,
    'depth="${ORCA_BOARD_GIT_DEPTH:-0}"',
    'if [[ ! "$depth" =~ ^[0-9]+$ ]]; then',
    '  echo "git 防泄露替身检测到非法的递归深度（ORCA_BOARD_GIT_DEPTH），已中止。${reinstall_hint}" >&2',
    "  exit 1",
    "fi",
    'if [ "$depth" -ge 4 ]; then',
    '  echo "git 防泄露替身检测到递归调用，已中止。${reinstall_hint}" >&2',
    "  exit 1",
    "fi",
    `real_git=${shellSingleQuote(params.realGit)}`,
    `shim_self=${shellSingleQuote(params.gitShimPath)}`,
    'if [ ! -x "$real_git" ] || [ -d "$real_git" ] || [ "$real_git" -ef "$0" ] || [ "$real_git" -ef "$shim_self" ]; then',
    '  echo "git 防泄露替身配置的 ORCA_BOARD_REAL_GIT 无效或指向替身自身（${real_git}）。${reinstall_hint}" >&2',
    "  exit 127",
    "fi",
    ...renderGitFastPathLines(),
    `ORCA_BOARD_SHIM_VERSION=${shellSingleQuote(params.version)} \\`,
    `ORCA_BOARD_SHIM_DIGEST=${shellSingleQuote(params.digest)} \\`,
    `ORCA_BOARD_GIT_SHIM=${shellSingleQuote(params.gitShimPath)} \\`,
    `ORCA_BOARD_REAL_GIT=${shellSingleQuote(params.realGit)} \\`,
    `ORCA_BOARD_REAL_GH=${shellSingleQuote(params.realGh)} \\`,
    `ORCA_BOARD_NODE_BIN=${shellSingleQuote(params.nodeBin)} \\`,
    `ORCA_BOARD_GITLEAKS_BIN=${shellSingleQuote(params.gitleaksBin)} \\`,
    `ORCA_BOARD_PRIVATE_GITLEAKS=${shellSingleQuote(params.privateConfig)} \\`,
    `exec ${shellSingleQuote(params.nodeBin)} ${shellSingleQuote(checkEntry)} "$@"`,
    "",
  ].join("\n");
}

export function renderGhLauncherScript(params: LauncherRenderParams): string {
  assertValidShebangBinary(params.bashBin);
  const checkEntry = `${params.releaseDir}/check-outbound-github.mjs`;
  return [
    `#!${params.bashBin}`,
    `# 由 orca-board tools/install-shims.ts 生成（version: ${params.version}）`,
    "# 路径与快照 SHA-256 全部写死，不依赖 HOME 或 PATH；升级或改动路径后请重新运行安装脚本。",
    `ORCA_BOARD_SHIM_VERSION=${shellSingleQuote(params.version)} \\`,
    `ORCA_BOARD_SHIM_DIGEST=${shellSingleQuote(params.digest)} \\`,
    `ORCA_BOARD_GH_SHIM=${shellSingleQuote(params.ghShimPath)} \\`,
    `ORCA_BOARD_REAL_GH=${shellSingleQuote(params.realGh)} \\`,
    `ORCA_BOARD_REAL_GIT=${shellSingleQuote(params.realGit)} \\`,
    `ORCA_BOARD_GITLEAKS_BIN=${shellSingleQuote(params.gitleaksBin)} \\`,
    `ORCA_BOARD_PRIVATE_GITLEAKS=${shellSingleQuote(params.privateConfig)} \\`,
    `exec ${shellSingleQuote(params.nodeBin)} ${shellSingleQuote(checkEntry)} "$@"`,
    "",
  ].join("\n");
}

function buildCliOptions(parsed: Readonly<Record<string, string>>): InstallShimsCliOptions {
  return {
    showHelp: false,
    ...(parsed["sourceRoot"] !== undefined ? { sourceRoot: parsed["sourceRoot"] } : {}),
    ...(parsed["binDir"] !== undefined ? { binDir: parsed["binDir"] } : {}),
    ...(parsed["installDir"] !== undefined ? { installDir: parsed["installDir"] } : {}),
    ...(parsed["realGit"] !== undefined ? { realGit: parsed["realGit"] } : {}),
    ...(parsed["realGh"] !== undefined ? { realGh: parsed["realGh"] } : {}),
    ...(parsed["nodeBin"] !== undefined ? { nodeBin: parsed["nodeBin"] } : {}),
    ...(parsed["gitleaksBin"] !== undefined ? { gitleaksBin: parsed["gitleaksBin"] } : {}),
    ...(parsed["privateConfig"] !== undefined ? { privateConfig: parsed["privateConfig"] } : {}),
    ...(parsed["bashBin"] !== undefined ? { bashBin: parsed["bashBin"] } : {}),
  };
}

export function parseInstallShimsArgs(
  argv: readonly string[],
): { readonly ok: true; readonly options: InstallShimsCliOptions } | { readonly ok: false; readonly error: string } {
  const parsed: Record<string, string> = {};
  for (let i = 0; i < argv.length; ) {
    const arg = argv[i] ?? "";
    if (arg === "-h" || arg === "--help") {
      return { ok: true, options: { showHelp: true } };
    }
    const field = VALUE_FLAG_KEYS[arg];
    if (field === undefined) {
      return { ok: false, error: `未知参数：${arg}\n\n${INSTALL_SHIMS_USAGE}` };
    }
    const nextValue = argv[i + 1];
    if (nextValue === undefined || nextValue.trim().length === 0) {
      return { ok: false, error: `参数 ${arg} 缺少路径值\n\n${INSTALL_SHIMS_USAGE}` };
    }
    parsed[field] = nextValue;
    i += 2;
  }
  return { ok: true, options: buildCliOptions(parsed) };
}
