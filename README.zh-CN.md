[English](README.md)

# orca-board

在自己的机器上指挥一群 AI 编程助手干活的工具。底层基于 `herdr-core`（`hc`），后台、命令工具与看板全部使用 TypeScript。

> 当前状态：第一版仍在开发中。

## 文档入口

- 对外使用指南：[中文使用指南](docs/guide/zh-CN/index.md) · [English Guide](docs/guide/en/index.md)
- 架构决定记录：[docs/adr/](docs/adr/)
- 项目词汇表：[GLOSSARY.md](GLOSSARY.md)

## 本地检查

```bash
pnpm install
bash tools/install-actionlint.sh
pnpm run check
```

本地检查还要求 `PATH` 中有 `gitleaks`（Linux 可直接执行 `bash tools/install-gitleaks.sh` 安装；macOS 可通过 Homebrew 或官方发布包安装）。如果本机没有预装系统 Chrome/Chromium（或希望与 CI 使用同一固定版本的无头浏览器），先执行 `bash tools/install-chromium-headless-shell.sh` 安装经 SHA-256 校验的 Playwright headless shell，或将 `ORCA_PLAYWRIGHT_EXECUTABLE_PATH` 指向本机的 Chromium/Chrome 可执行文件。

## 许可证

orca-board 使用 GNU Affero 通用公共许可证第 3 版（AGPL-3.0-only），全文见 [LICENSE](LICENSE)。

欢迎在 GitHub 上提问题、报 bug、提建议；不接收外部贡献者的代码合并请求（PR）。
