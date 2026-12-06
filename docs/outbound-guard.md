# AI 往 GitHub 发文字前的防泄露钩子

`tools/check-outbound-github.ts` 供 Claude Code 与 Antigravity（`agy`）的 `PreToolUse` 钩子调用，在 AI 执行往 GitHub 发文字的 `gh` 命令前，用 `gitleaks stdin`（默认规则一遍 + 本机私人词配置一遍，均带 `--redact`）自动检查，命中即拦下。

## 检查范围与原则

- **只拦往 GitHub 发文字的命令**：`gh issue create|comment|edit`、`gh issue close|reopen`（带 `-c`/`--comment`）、`gh pr create|comment|edit|review`、`gh pr close|reopen`（带 `-c`/`--comment`）、`gh pr merge`（带正文或标题参数）、`gh release create|new|edit`、`gh gist create|edit`，以及带写入方法或字段的 `gh api`。别的命令（包括只读 `gh` 命令、`--help`、普通 shell 命令）立刻放行。
- **检查内容**：整条命令文本（含 heredoc 正文），加上命令引用的文件（`--body-file`、`-F`、`--notes-file`、`--input`、`@文件`、`< 文件` 以及 `cat 文件 | gh ... -F -`）。引用文件不存在、不可读、路径含未展开变量，或通过无法静态检查的管道喂给 `-` 时，一律拦下。
- **缺工具或配置时的行为**：没装 `gitleaks` 或缺本机私人词配置（环境变量 `ORCA_BOARD_PRIVATE_GITLEAKS`，默认 `~/.config/orca-board/gitleaks-private.toml`）时，发文字命令一律拦下，别的命令不受影响。

## 前置准备

1. 在 `orca-board` 仓库内执行一次 `pnpm install`（保证 `zod` 依赖就绪，Node 版本与 `.node-version` 一致）。
2. 安装固定版本 `gitleaks`（`tools/install-gitleaks.sh`），确保 `gitleaks` 在 `PATH` 里。
3. 按 [privacy-words.md](privacy-words.md) 在本机准备好 `~/.config/orca-board/gitleaks-private.toml`（或设置 `ORCA_BOARD_PRIVATE_GITLEAKS`）。

## 登记到 Claude Code

将以下配置合并进 `~/.claude/settings.json`（把 `/path/to/orca-board` 换成该仓库在本机的绝对路径；`--host claude` 可选，加上后即使钩子输入损坏也能按 Claude Code 格式拦下）：

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node /path/to/orca-board/tools/check-outbound-github.ts --host claude"
          }
        ]
      }
    ]
  }
}
```

如果本机安装的 Claude Code 版本支持 `onFailure`，也可以在 handler 对象里加上 `"onFailure": "block"`，这样连 `node` 找不到或脚本超时都会默认拦下。

## 登记到 Antigravity（`agy`）

将以下条目合并进 `~/.gemini/config/hooks.json`（把 `/path/to/orca-board` 换成该仓库在本机的绝对路径；注意按官方说明，`~/.gemini/antigravity-cli/settings.json` 不会加载钩子）：

```json
{
  "outbound-github-guard": {
    "PreToolUse": [
      {
        "matcher": "run_command",
        "hooks": [
          {
            "type": "command",
            "command": "node /path/to/orca-board/tools/check-outbound-github.ts --host agy",
            "timeout": 30
          }
        ]
      }
    ]
  }
}
```

登记完成后，可在 `agy` 里输入 `/hooks` 确认钩子已加载。

## 登记后自检

用一条干净的假输入在终端直接试跑（不发真请求，不碰真私人词）：

```bash
printf '%s\n' '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git status"}}' \
  | node /path/to/orca-board/tools/check-outbound-github.ts --host claude

printf '%s\n' '{"hookEventName":"PreToolUse","toolCall":{"name":"run_command","args":{"CommandLine":"git status"}}}' \
  | node /path/to/orca-board/tools/check-outbound-github.ts --host agy
```

前者应退出码为 `0` 且无输出；后者应退出码为 `0` 且输出 `{"decision":"allow"}`。
