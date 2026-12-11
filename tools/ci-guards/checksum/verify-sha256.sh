# 共用的 SHA-256 校验函数，兼容 GNU sha256sum、macOS /sbin/sha256sum 与 shasum -a 256。
# 用法：source ".../verify-sha256.sh"，再调用 verify_sha256 <64位十六进制> <文件路径> [标签]
# 或 resolve_sha256_cmd（将可用命令写入数组 SHA256_CMD）。

resolve_sha256_cmd() {
  if command -v sha256sum >/dev/null 2>&1; then
    SHA256_CMD=(sha256sum)
    return 0
  fi
  if command -v shasum >/dev/null 2>&1; then
    SHA256_CMD=(shasum -a 256)
    return 0
  fi
  echo "缺少 sha256sum 或 shasum，无法校验文件完整性" >&2
  return 1
}

is_valid_sha256_hex() {
  local value=${1:-}
  if [ "${#value}" -ne 64 ]; then
    return 1
  fi
  case "$value" in
    *[!0123456789abcdefABCDEF]*)
      return 1
      ;;
  esac
  return 0
}

verify_sha256() {
  local expected=${1:-}
  local target=${2:-}
  local label=${3:-download}
  local -a SHA256_CMD

  # macOS /sbin/sha256sum 遇到格式不对的校验行只出警告、退出码仍为 0，必须先确认是 64 位十六进制。
  if ! is_valid_sha256_hex "$expected"; then
    echo "SHA-256 校验失败（${label}）：期望校验和格式无效" >&2
    return 1
  fi
  if [ ! -f "$target" ]; then
    echo "SHA-256 校验失败（${label}）：待校验文件不存在：${target}" >&2
    return 1
  fi

  resolve_sha256_cmd || return 1
  if ! printf '%s  %s\n' "$expected" "$target" | "${SHA256_CMD[@]}" -c --quiet -; then
    echo "SHA-256 校验失败（${label}）：${target}" >&2
    return 1
  fi
}
