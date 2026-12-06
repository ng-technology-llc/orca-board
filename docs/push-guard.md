# 本机所有仓库推代码前的防泄露替身（`git` 包装）

`tools/git-push-shim.sh` 与 `tools/check-git-push.ts` 组成 `git` 替身。把它挂到 `PATH` 里排在真 `git`（如 `/usr/bin/git`）前面后，本机任何仓库执行 `git push` 都会在推出去前自动用 `gitleaks` 查一遍密钥和隐私，同时保持日常 `git` 命令的速度，也不弄坏各仓库自己的钩子。

## 工作方式与范围

- **日常命令零感知**：`tools/git-push-shim.sh` 用纯 bash 跳过全局参数判断子命令；不是 `push`（如 `status`、`diff`、`log`、`commit`、`rev-parse`）以及帮助/版本命令，直接 `exec` 真 `git`，不启动 Node。
- **只在 `push` 时查提交**：
  - 先核对 `gitleaks` 与本机私人词配置（环境变量 `ORCA_BOARD_PRIVATE_GITLEAKS`，默认 `~/.config/orca-board/gitleaks-private.toml`）是否就绪；缺任何一样立刻拦下，别的 `git` 命令不受影响。
  - 推之前先查出当前仓库原本生效的 `pre-push` 钩子，再用 `-c core.hooksPath=...` 临时注入 `tools/git-push-hooks/pre-push` 调真 `git push`，让 Git 自己算出精确的 `(local_ref, local_sha, remote_ref, remote_sha)`。
  - 查法同 `.githooks/pre-push`：删分支跳过；新分支查 `$local_sha --not --remotes`（只查远端还没有的提交）；更新分支查 `$remote_sha..$local_sha`（远端提交本地不存在时退回 `$local_sha --not --remotes`）。由 `tools/guard-shared.ts` 调真 `git log` 提取提交说明和新增改动行，再统一交给 `gitleaks stdin --redact --ignore-gitleaks-allow`（空工作目录隔离 `.gitleaksignore`，并附带标点规整副本）跑默认密钥规则和本机私人词规则各一遍，命中即输出打码后的规则、提交和文件位置并以非 0 退出中止推送。
- **保留仓库自己的钩子**：
  - 非 `push` 命令完全不碰 `core.hooksPath`，仓库的 `pre-commit`、`commit-msg` 等钩子照常原生运行。
  - `push` 过完防泄露检查后，恢复 `GIT_CONFIG_PARAMETERS` 并把原参数与标准输入原样转交给仓库自己的 `pre-push` 钩子（无论是局部 `core.hooksPath` 如 `.githooks`/husky，还是默认 `.git/hooks/pre-push`）。
  - 即使传了 `git push --no-verify`，防泄露检查仍会执行（只跳过仓库自己的 `pre-push` 钩子）。
- **找真 `git`**：自动在 `PATH` 里跳过替身自身找下一个可执行 `git`，也支持用环境变量 `ORCA_BOARD_REAL_GIT` 直接指定真 `git` 路径；内置递归保护。

## 前置准备

1. 在 `orca-board` 仓库内执行一次 `pnpm install`（保证 `zod` 依赖就绪，Node 版本与 `.node-version` 一致）。
2. 安装固定版本 `gitleaks`（`tools/install-gitleaks.sh`），确保 `gitleaks` 在 `PATH` 里。
3. 按 [privacy-words.md](privacy-words.md) 在本机准备好 `~/.config/orca-board/gitleaks-private.toml`（或设置 `ORCA_BOARD_PRIVATE_GITLEAKS`）。
4. 确认本机 `PATH` 中 `~/.local/bin` 排在真 `git` 所在目录（如 `/usr/bin`）前面。

## 怎么登记

在 `~/.local/bin/git` 写入启动文件（把 `/path/to/orca-board` 换成该仓库在本机的绝对路径）：

```bash
#!/usr/bin/env bash
exec env ORCA_BOARD_GIT_SHIM="$0" /path/to/orca-board/tools/git-push-shim.sh "$@"
```

赋可执行权限：

```bash
chmod +x ~/.local/bin/git
```

若真 `git` 不在 `PATH` 里或想显式固定它的位置，可在启动文件里同时传 `ORCA_BOARD_REAL_GIT=/usr/bin/git`；若需要固定 Node 路径，可同时传 `ORCA_BOARD_NODE_BIN=/path/to/node`。

也可以直接用 `node /path/to/orca-board/tools/check-git-push.ts <git参数...>` 单独调用 TypeScript 程序。

## 登记后自检

```bash
# 确认命中的是替身
command -v git

# 普通 git 命令直接透传给真 git
git --version
git status
```

## 已知绕过与边界

替身靠 `PATH` 拦截 `git` 调用，以下情况不会经过它，需知晓边界：

- 直接用绝对路径调用真 `git`（例如 `/usr/bin/git push ...`）。
- 通过 git alias 间接触发推送（例如配置了 `alias.p = push` 后执行 `git p`），因为快速分流只按命令行子命令名判断，不展开 alias。
- 不走 `PATH` 里 `git` 的客户端（如直接用 libgit2 或编辑器内置的 git 二进制）。
- 仅在 `git push` 这一次调用期间临时覆盖 `core.hooksPath`，若仓库配置了极少见的 `reference-transaction` 钩子，本次推送更新远端跟踪引用时不会触发它。
