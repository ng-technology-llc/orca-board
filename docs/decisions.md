# 已定的事

交办人每定一件，记一条：日期、定了什么。新的写在最下面。推翻旧的就另起一条，注明推翻了哪条，旧条目不删。

难反悔、外人看了会奇怪、又是在几条路里挑出来的决定，另写一页 ADR（`docs/adr/`），这里只记一行加链接。

1. 2026-12-05：底层用 herdr-core，界面自己做，不用 Herdr app。见 [ADR 0001](adr/0001-core-without-herdr-app.md)。
2. 2026-12-05：从零做新项目，OrcBoard 只做参考。见 [ADR 0002](adr/0002-new-project-orcboard-as-reference.md)。
3. 2026-12-05：功能一个一个加，核心的先做，每做完一个给交办人看，再定下一个。
4. 2026-12-05：前后台都用 TypeScript，后台跑在 Node 上，从第一天起开最严的类型检查。见 [ADR 0003](adr/0003-typescript-front-and-back.md)。
5. 2026-12-05：工单记在 GitHub，仓库 `ng-technology-llc/orca-board` 设为公开，为的是能免费用 GitHub 自带的测试机跑 CI。公开意味着进仓库的东西外人都能看，推送前要过隐私检查。
6. 2026-12-05：用 gitleaks 扫密钥，两道：本机提交前一道（`.githooks/pre-commit`），GitHub 上每次推送和 PR 一道（`.github/workflows/secrets.yml`），版本固定。gitleaks 认不出机器名、路径、人名这类隐私，这些靠人工检查，以后交给防泄露功能。
