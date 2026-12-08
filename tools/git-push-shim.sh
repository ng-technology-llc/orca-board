#!/bin/bash
# git 防泄露替身快速入口：仅受审安全内置命令直通真 git（不启 Node）；push、别名、底层写与未识别写法交 check-git-push。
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
fast_exit=0
needs_guard=0
for arg in "$@"; do
  if [ "$skip_next" -eq 1 ]; then
    skip_next=0
    continue
  fi
  case "$arg" in
    -C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source)
      skip_next=1
      ;;
    -v|--version|-h|--help|--html-path|--man-path|--info-path|--exec-path)
      fast_exit=1
      break
      ;;
    -p|--paginate|-P|--no-pager|--bare|--no-replace-objects|--no-lazy-fetch|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--no-advice|--git-dir=*|--work-tree=*|--namespace=*|--super-prefix=*|--config-env=*|--attr-source=*|--exec-path=*|--list-cmds=*)
      ;;
    -*)
      needs_guard=1
      break
      ;;
    *)
      subcmd="$arg"
      break
      ;;
  esac
done

fast_passthrough=0
if [ "$needs_guard" -eq 0 ] && [ "$skip_next" -eq 0 ]; then
  if [ "$fast_exit" -eq 1 ] || [ -z "$subcmd" ]; then
    fast_passthrough=1
  else
    case "$subcmd" in
      add|am|annotate|apply|archive|bisect|blame|branch|bugreport|bundle|cat-file|check-attr|check-ignore|check-mailmap|check-ref-format|checkout|checkout-index|cherry|cherry-pick|clean|clone|column|commit|commit-graph|commit-tree|config|count-objects|describe|diagnose|diff|diff-files|diff-index|diff-tree|fast-export|fast-import|fetch|fetch-pack|fmt-merge-msg|for-each-ref|format-patch|fsck|fsck-objects|gc|grep|hash-object|help|index-pack|init|init-db|interpret-trailers|log|ls-files|ls-remote|ls-tree|mailinfo|mailsplit|maintenance|merge|merge-base|merge-file|merge-index|merge-tree|mktag|mktree|multi-pack-index|mv|name-rev|notes|pack-objects|pack-redundant|pack-refs|patch-id|prune|prune-packed|pull|range-diff|read-tree|rebase|reflog|remote|repack|replace|rerere|reset|restore|rev-list|rev-parse|revert|rm|shortlog|show|show-branch|show-index|show-ref|sparse-checkout|stage|stash|status|stripspace|switch|symbolic-ref|tag|unpack-file|unpack-objects|update-index|update-ref|update-server-info|var|verify-commit|verify-pack|verify-tag|version|whatchanged|worktree|write-tree)
        fast_passthrough=1
        ;;
    esac
  fi
fi

if [ "$fast_passthrough" -eq 1 ]; then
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
