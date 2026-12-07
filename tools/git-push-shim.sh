#!/bin/bash
# git 防泄露替身快速入口：非 push 命令直接 exec 真 git（不启 Node）；push 交给 check-git-push。
# 本脚本不依赖 PATH 查找 bash/env/dirname/readlink/git/node，必需绝对路径由安装脚本写入启动文件。
set -euo pipefail

reinstall_hint="请运行 node tools/install-shims.ts 重新安装防泄露替身（见 docs/push-guard.md）。"

depth="${ORCA_BOARD_GIT_DEPTH:-0}"
if [[ ! "$depth" =~ ^[0-9]+$ ]]; then
  echo "git 防泄露替身检测到非法的递归深度（ORCA_BOARD_GIT_DEPTH），已中止。${reinstall_hint}" >&2
  exit 1
fi
if [ "$depth" -ge 4 ]; then
  echo "git 防泄露替身检测到递归调用，已中止。${reinstall_hint}" >&2
  exit 1
fi

real_git="${ORCA_BOARD_REAL_GIT:-}"
if [ -z "$real_git" ] || [[ "$real_git" != /* ]]; then
  echo "git 防泄露替身缺少有效的真 git 绝对路径（ORCA_BOARD_REAL_GIT 未设置或非绝对路径，不从 PATH 推导）。${reinstall_hint}" >&2
  exit 127
fi
if [ ! -x "$real_git" ] || [ -d "$real_git" ] || [ "$real_git" -ef "$0" ] || { [ -n "${ORCA_BOARD_GIT_SHIM:-}" ] && [ "$real_git" -ef "$ORCA_BOARD_GIT_SHIM" ]; }; then
  echo "git 防泄露替身配置的 ORCA_BOARD_REAL_GIT 无效、不可执行或指向替身自身（${real_git}）。${reinstall_hint}" >&2
  exit 127
fi

subcmd=""
skip_next=0
for arg in "$@"; do
  if [ "$skip_next" -eq 1 ]; then
    skip_next=0
    continue
  fi
  case "$arg" in
    -C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source)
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

if [ "$subcmd" != "push" ]; then
  ORCA_BOARD_GIT_DEPTH="$((depth + 1))" exec "$real_git" "$@"
fi

node_bin="${ORCA_BOARD_NODE_BIN:-}"
if [ -z "$node_bin" ] || [[ "$node_bin" != /* ]]; then
  echo "已拦下 git push：缺少有效的 node 绝对路径（ORCA_BOARD_NODE_BIN 未设置或非绝对路径，不从 PATH 推导）。${reinstall_hint}" >&2
  exit 1
fi
if [ ! -x "$node_bin" ] || [ -d "$node_bin" ]; then
  echo "已拦下 git push：配置的 ORCA_BOARD_NODE_BIN 不可执行（${node_bin}）。${reinstall_hint}" >&2
  exit 1
fi

script_path="${BASH_SOURCE[0]}"
if [[ "$script_path" == */* ]]; then
  self_dir="${script_path%/*}"
  [ -z "$self_dir" ] && self_dir="/"
else
  self_dir="."
fi
self_dir="$(cd "$self_dir" && pwd -P)"

if [ -f "${self_dir}/check-git-push.mjs" ]; then
  check_script="${self_dir}/check-git-push.mjs"
elif [ -f "${self_dir}/check-git-push.ts" ]; then
  check_script="${self_dir}/check-git-push.ts"
else
  echo "已拦下 git push：未找到检查脚本（${self_dir}/check-git-push.mjs 或 .ts）。${reinstall_hint}" >&2
  exit 1
fi

ORCA_BOARD_GIT_SHIM="${ORCA_BOARD_GIT_SHIM:-$0}" exec "$node_bin" "$check_script" "$@"
