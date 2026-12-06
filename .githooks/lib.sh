# 两道钩子共用：找 gitleaks、找本机私人词配置。缺任何一样都拦下，不放行。
need_gitleaks() {
  command -v gitleaks >/dev/null || { echo "没装 gitleaks，先跑 tools/install-gitleaks.sh" >&2; exit 1; }
}
private_config() {
  local p=${ORCA_BOARD_PRIVATE_GITLEAKS:-$HOME/.config/orca-board/gitleaks-private.toml}
  [ -f "$p" ] || { echo "缺本机私人词配置：$p（见 docs/privacy-words.md）" >&2; exit 1; }
  printf '%s\n' "$p"
}
