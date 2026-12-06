#!/usr/bin/env bash
# git 防泄露替身快速入口：非 push 命令直接 exec 真 git（不启 Node）；push 交给 check-git-push.ts。
set -euo pipefail

depth="${ORCA_BOARD_GIT_DEPTH:-0}"
if [[ "$depth" =~ ^[0-9]+$ ]] && [ "$depth" -ge 4 ]; then
  echo "git 防泄露替身检测到递归调用，已中止。请检查 ~/.local/bin/git 或设置 ORCA_BOARD_REAL_GIT 指向真 git。" >&2
  exit 1
fi

subcmd=""
skip_next=0
for arg in "$@"; do
  if [ "$skip_next" -eq 1 ]; then
    skip_next=0
    continue
  fi
  case "$arg" in
    -C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env)
      skip_next=1
      ;;
    --|-v|--version|-h|--help|--html-path|--man-path|--info-path|--exec-path)
      break
      ;;
    -*)
      ;;
    *)
      subcmd="$arg"
      break
      ;;
  esac
done

if [ "$subcmd" = "push" ]; then
  script_path="$0"
  while [ -L "$script_path" ]; do
    link_target="$(readlink "$script_path")"
    case "$link_target" in
      /*) script_path="$link_target" ;;
      *) script_path="$(dirname "$script_path")/$link_target" ;;
    esac
  done
  self_dir="$(cd "$(dirname "$script_path")" && pwd)"
  ORCA_BOARD_GIT_SHIM="${ORCA_BOARD_GIT_SHIM:-$0}" exec "${ORCA_BOARD_NODE_BIN:-node}" "${self_dir}/check-git-push.ts" "$@"
fi

real_git="${ORCA_BOARD_REAL_GIT:-}"
if [ -n "$real_git" ]; then
  if [ -x "$real_git" ] && [ ! -d "$real_git" ] && ! [ "$real_git" -ef "$0" ] && { [ -z "${ORCA_BOARD_GIT_SHIM:-}" ] || ! [ "$real_git" -ef "$ORCA_BOARD_GIT_SHIM" ]; }; then
    ORCA_BOARD_GIT_DEPTH="$((depth + 1))" exec "$real_git" "$@"
  fi
  echo "ORCA_BOARD_REAL_GIT 无效或指向替身自身。" >&2
  exit 127
fi

IFS=':' read -ra path_dirs <<< "${PATH:-}"
for dir in "${path_dirs[@]}"; do
  [ -z "$dir" ] && continue
  cand="${dir}/git"
  if [ -x "$cand" ] && [ ! -d "$cand" ] && ! [ "$cand" -ef "$0" ] && { [ -z "${ORCA_BOARD_GIT_SHIM:-}" ] || ! [ "$cand" -ef "$ORCA_BOARD_GIT_SHIM" ]; }; then
    ORCA_BOARD_GIT_DEPTH="$((depth + 1))" exec "$cand" "$@"
  fi
done

echo "未在 PATH 中找到真正的 git 可执行文件（或 ORCA_BOARD_REAL_GIT 无效）。" >&2
exit 127
