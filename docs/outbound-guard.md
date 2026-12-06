# AI 往 GitHub 发文字前的防泄露替身（`gh` 包装）

`tools/check-outbound-github.ts` 是 `gh` 的替身程序。把它挂到 `PATH` 里排在真 `gh`（如 `/usr/bin/gh`）前面后，无论是 Claude Code、`agy` 还是人在终端里调用 `gh`，都会先经过它：shell 已经把引号、heredoc、`$(...)`、变量全部展开成最终参数数组，替身只需要按参数检查，不需要做 shell 解析，也不需要分别登记两家 AI 的钩子。

## 检查范围与行为

- **只拦往 GitHub 发文字的命令**：`gh issue create|comment|edit`、`gh issue close|reopen`（带 `-c`/`--comment`）、`gh pr create|comment|edit|review`、`gh pr close|reopen`（带 `-c`/`--comment`）、`gh pr merge`（带 `--body`/`--body-file`/`--subject`）、`gh release create|new|edit`、`gh gist create|edit`，以及写入方法或带字段的 `gh api`。别的命令（包括只读 `gh`、`--help`、`--version`）立刻交给真 `gh`。
- **检查内容**：拼起 `--body`/`-b`、`--title`/`-t`、`--notes`/`-n`、`--comment`/`-c`、`--subject`、`--desc`/`-d`、`-f`/`-F`/`--field`/`--raw-field` 的值，加上 `--body-file`/`-F`/`--notes-file`/`--input`/`@文件`/`--add` 引用的文件内容；参数为 `-` 时读入标准输入，检查通过后再原样转交给真 `gh`。交互式用法（未指定 `-`）不会吃掉终端输入。
- **查法与兜底**：通过 `tools/guard-shared.ts` 统一调用 `gitleaks stdin --redact --ignore-gitleaks-allow`（空工作目录隔离 `.gitleaksignore`，并对标点/中文边界附带仅用于扫描的规整副本）扫两遍——默认规则一遍、本机私人词配置一遍（环境变量 `ORCA_BOARD_PRIVATE_GITLEAKS`，默认 `~/.config/orca-board/gitleaks-private.toml`）。命中时输出打码后的规则与位置并以非 0 退出，不调用真 `gh`；没装 `gitleaks`、缺私人词配置或引用文件读不了时，发文字命令同样拦下，别的命令不受影响。
- **找真 `gh`**：自动在 `PATH` 里跳过替身自己找下一个可执行 `gh`，也支持用环境变量 `ORCA_BOARD_REAL_GH` 直接指定真 `gh` 的路径；内置递归保护，不会调到自己。真 `gh` 的输出与退出码原样透传。

## 前置准备

1. 在 `orca-board` 仓库内执行一次 `pnpm install`（保证 `zod` 依赖就绪，Node 版本与 `.node-version` 一致）。
2. 安装固定版本 `gitleaks`（`tools/install-gitleaks.sh`），确保 `gitleaks` 在 `PATH` 里。
3. 按 [privacy-words.md](privacy-words.md) 在本机准备好 `~/.config/orca-board/gitleaks-private.toml`（或设置 `ORCA_BOARD_PRIVATE_GITLEAKS`）。
4. 确认本机 `PATH` 中 `~/.local/bin` 排在真 `gh` 所在目录（如 `/usr/bin`）前面。

## 安装替身

在 `~/.local/bin/gh` 写入启动文件（把 `/path/to/orca-board` 换成该仓库在本机的绝对路径）：

```bash
#!/usr/bin/env bash
exec env ORCA_BOARD_GH_SHIM="$0" node /path/to/orca-board/tools/check-outbound-github.ts "$@"
```

赋可执行权限：

```bash
chmod +x ~/.local/bin/gh
```

若真 `gh` 不在 `PATH` 里或想显式固定它的位置，可在启动文件里同时传 `ORCA_BOARD_REAL_GH=/usr/bin/gh`。

## 安装后自检

```bash
# 确认命中的是替身
command -v gh

# 非发文字命令应直接透传给真 gh
gh --version
```

## 已知绕过方式

替身靠 `PATH` 拦截 `gh` 调用，以下方式不会经过它，需知晓边界：

- 直接用绝对路径调用真 `gh`（例如 `/usr/bin/gh issue create ...`）。
- 不用 `gh`，改用 `curl`、脚本或别的程序直接调 GitHub 接口。
