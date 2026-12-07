[简体中文](README.zh-CN.md)

# orca-board

A tool for directing multiple AI coding assistants on your own machine, built on top of `herdr-core` (`hc`) with TypeScript across server, CLI, and board.

> Status: v1 is currently under active development.

## Documentation

- User guides: [English Guide](docs/guide/en/index.md) · [中文使用指南](docs/guide/zh-CN/index.md)
- Architecture decisions: [docs/adr/](docs/adr/)
- Terminology: [GLOSSARY.md](GLOSSARY.md)

## Development

```bash
pnpm install
bash tools/install-actionlint.sh
pnpm run check
```

Local checks also require `gitleaks` on `PATH` (on Linux, run `bash tools/install-gitleaks.sh`; on macOS, install `gitleaks` via Homebrew or the official release). If your machine has no system Chrome/Chromium (or to use the same pinned headless browser as CI), install the SHA-256-verified Playwright headless shell first with `bash tools/install-chromium-headless-shell.sh`, or point `ORCA_PLAYWRIGHT_EXECUTABLE_PATH` at a local Chromium/Chrome binary.

## License

orca-board is licensed under the GNU Affero General Public License v3.0 only (AGPL-3.0-only). See [LICENSE](LICENSE).

Bug reports and suggestions are welcome as GitHub issues. Pull requests from outside contributors are not accepted.
