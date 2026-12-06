# orca-board

一个人指挥一群 AI 编程助手干活的工具。底层用 herdr-core（`hc`），前后台都用 TypeScript。

已定的事见 `docs/decisions.md`，架构决定见 `docs/adr/`。

## Agent skills

### Issue tracker

工单记在 GitHub Issues（公开仓库 ng-technology-llc/orca-board），用 `gh` 操作。See `docs/agents/issue-tracker.md`.

### Triage labels

默认五个标签：needs-triage、needs-info、ready-for-agent、ready-for-human、wontfix。See `docs/agents/triage-labels.md`.

### Domain docs

single-context：根目录一个 `GLOSSARY.md`，ADR 在 `docs/adr/`。See `docs/agents/domain.md`.
