# 看板和后台框架的事实对比

> 工单「看板和后台框架的事实对比」（#31，属于规划图 #5）的查证结果。只列事实和此长彼短，**不推荐、不下结论**；选哪个由交办人定（[ADR 0002](../adr/0002-new-project-orcboard-as-reference.md)），之后按规划图比较、盲审、写 ADR（[decisions.md](../decisions.md) 第 13 条）。

查询日期：2026-12-06。版本和发布日期取自 npm 官方仓库数据（`npm view <包> dist-tags time --json`），并对照官方发布记录；npm 上的时间是 UTC。其余出处是各项目的官方 GitHub 仓库（链接钉在具体 tag 或 commit 上，带行号）、官方文档、规范原文、论文原文；不得不用第三方材料的地方都标了「第三方」。「本次实测」指这次在一台 Linux x64 机器上（Node 26.13.1、pnpm 12）真装、真构建、真跑出来的数，做法写在各节里；macOS、Windows 没测。

## 已知条件

- TypeScript；Node 26.13.1；pnpm 12，项目设了 `minimumReleaseAge: 20160`，新发布的包满 14 天才装（[ADR 0003](../adr/0003-typescript-front-and-back.md)）。
- 能力只做一套接口，看板和 AI 共用（[ADR 0006](../adr/0006-one-interface-for-board-and-ai.md)）。接口清单用 Zod 4 只写一份，后台和看板的类型、命令工具的参数和帮助、OpenAPI 接口说明书都从它自动生成（[ADR 0010](../adr/0010-one-contract-cli-for-ai.md)）。
- 每次调用都带身份凭证，看板也带。实时推送只从后台到看板，每条带序号，断线后从断点补发。
- **每个人在自己的机器上装一套**，后台常驻本机，指挥自己的 AI；第一版就要让别人照说明能装起来、能用。所以本文专门查了「给别人装和以后升级」：要不要构建、装出来多大、依赖多少、Node 版本要求、能不能打成直接运行的发布包。
- 看板电脑和手机都用，要做成可加到主屏幕的网页应用；聊天式看对话：长列表在底部实时追加，往上翻加载旧内容。
- 代码全部由 AI 写，交办人不读代码。

「14 天内？」一列的意思：这个版本发布晚于 2026-11-22，按 14 天规定今天还装不上，括号里写今天能装的版本。各部分查询时刻差几个小时，卡在边上的版本「能装的版本」会差一档，以各部分的说明为准。

## 先看这里：最要紧的事实

- **ts-rest 已经停止维护**：仓库 2026-10-26 存档，README 写明不再发版、不修 bug 和安全问题；稳定版只认 Zod 3，配套包只声明支持 Express 4、Fastify 4、React 18（见一、B2 和四）。
- **14 天规定今天卡住了很多最新版**：tRPC、oRPC、hono、`@hono/zod-openapi`、Vite 8.4、Svelte、Vue、Preact、Solid、TanStack 全家的 `latest` 都在 14 天内。官方脚手架 create-vite 9.4.0 和 TanStack 的脚手架会把最新版写死，按 14 天规定直接装会失败，退到旧一点的版本才装得上（本次实测，见二、三、四）。
- **Node 26 在官方 CI 里测了的**只有 Fastify、Express、`@hono/node-server`；hono 核心、oRPC、tRPC、`@hono/zod-openapi` 没测。本次实测八种最小服务在 Node 26.13.1 上都能直接 `node server.ts` 跑起来（见一）。
- **推送和补发**：oRPC、tRPC、Hono 自带 SSE 推送，Fastify 要装官方插件 `@fastify/sse`（0.x），Express 和 `node:http` 要自己写。按序号补发漏掉的消息，各家都要自己存历史；oRPC 有现成的 Publisher，但在实验包里。浏览器自带的 `EventSource` 按规范不能加请求头，凭证怎么带跟选哪个框架无关，要另外处理（见一「规范里的事实」）。
- **OpenAPI 接口说明书**：oRPC 自带（3.1.1），`@hono/zod-openapi` 自带（3.0 / 3.1），Fastify 有官方插件 `@fastify/swagger`（3.0–3.2），tRPC 官方的只有 alpha 版。OpenAPI 3.2（2025-09-19 发布）新增 `itemSchema`，可以按条描述推送事件；本次实测能写出这种描述的只有第三方库 zod-to-openapi、zod-openapi，以及借用底层库的 `@hono/zod-openapi`。检查器 swagger-parser 不认 3.2，展示工具 Swagger UI 还不认 `itemSchema`（见一「生成 OpenAPI 接口说明书」）。
- **从清单生成命令工具**：只有 oRPC 和 tRPC 有现成方案，都是第三方的 trpc-cli，它的说明里没写怎么连一个已经在跑的后台；其余没查到（见一）。
- **给别人装（后台）**：八种组合用 esbuild 都能打成一个 JS 文件，放进没有 `node_modules` 的目录能直接跑（CommonJS 格式都行；ESM 格式时 Fastify、Express、ts-rest 要在文件开头补一行）；压缩后从 Hono 的 42.8 KB 到 ts-rest + Express 4 的 886 KB。不打包时 `node_modules`：Hono 4.0 MB、Express 4.2 MB、Fastify 15.1 MB；加上 Zod 的接口层组合，oRPC 12.4 MB、`@hono/zod-openapi` 14.4 MB，tRPC 因为自动带上 TypeScript 是 42.7 MB（不带是 12.2 MB）。Node 官方的「单个可执行文件」也能做，每个约 151 MB，但这个功能还在「积极开发中」（本次实测，见一）。
- **给别人装（看板）**：七种做法构建后都只有一个 JS 文件，发布时只带构建好的文件，装的人不用装构建工具。最小应用的 JS gzip 后：React 68.4 KB、Vue 25.7 KB、Svelte 15.9 KB、Solid 2 13.4 KB、Lit 9.1 KB、Preact 7.3 KB、不用框架 2.0 KB（本次实测，见二）。
- **聊天式长列表**：React 的现成库最多；TanStack Virtual 有官方聊天模式，可以贴底跟随、往上插入不跳，但 2026-05-25 才加，相关 issue 还开着几个；专做聊天的 `@virtuoso.dev/message-list` 收费。Solid 2.0.0 2026-11-17 才发，周边库还在跟进（见二、四）。
- **AI 写哪种更顺**：有分框架数字的公开评测只测了 React、Vue、Svelte、Angular、原生，结论随模型变；Solid、Preact、Lit 没查到（见二）。
- **TanStack Start 当整个后台**：正式版 1.169.0 2026-10-12 才发；在 Node 上常驻要靠 Nitro 3，而 Nitro 3 在 npm 上只有 beta、rc；启动钩子、定时任务 TanStack 文档没写；不出 OpenAPI 也不出命令工具；可以不做服务器端渲染；构建产物约 1.4 MB，能直接用 `node` 跑（本次实测，见四）。

## 目录

- 一、后台服务框架和接口层：Fastify、Hono、Express 5、`node:http`；oRPC、ts-rest、`@hono/zod-openapi`、tRPC
- 二、看板界面框架：React、Preact、Vue 3、Svelte 5、SolidJS、Lit、不用框架
- 三、构建工具：Vite 8 及各框架插件、Rsbuild、后台怎么跑 TypeScript
- 四、TanStack：Query、Router、Virtual，以及 TanStack Start 能不能当整个后台

## 一、后台服务框架和接口层

查询日期 2026-12-06。下面所有「最新」「近 12 个月」都按这一天算；npm 上的时间是协调世界时（UTC）。

本节只摆事实和取舍，不推荐、不下结论。前提照项目已定的条件：TypeScript，Node 26.13.1，pnpm 12（新发布的包要满 14 天才装），接口清单用 Zod 4 只写一份、其余都从它生成，并另外自动生成一份 OpenAPI 接口说明书；每个人在自己机器上装一套、后台常驻本机；每次调用都带身份凭证（看板也带）；实时推送只从后台到看板，每条带序号，断线后从断点补发；看板电脑和手机都用。

对象分两组：

- A 组，后台服务框架：Fastify、Hono（在 Node 上跑，要配 `@hono/node-server`）、Express 5、Node 自带的 `node:http`。
- B 组，以 Zod 为唯一来源的接口层：oRPC（`@orpc/*`）、ts-rest（`@ts-rest/*`）、Hono 的 `@hono/zod-openapi`、tRPC（`@trpc/*`）。

B 组是挂在 A 组上用的，不是二选一，见每个 B 组小节里的「能挂到哪些框架上」。

### 总表

| 对象 | 最新稳定版 | 发布日期 | 14 天内？（今天能装的版本） | 近 12 个月版本数 | Node 26 在 CI 里测了吗 | Zod 4 | SSE 自带？ | 补发自带？ | 出文档 / OpenAPI（版本） | 出命令行 | 直接 / 连带依赖 | 装出来大小 | 能否打成单文件 | 许可证 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Fastify | 5.12.8 | 2026-11-02 | 否 | 26 | 测了（20/22/24/26） | 核心不认；官方插件 `@fastify/type-provider-zod` 支持（要 Zod ≥ 4.2） | 核心没有；官方插件 `@fastify/sse`（0.x 版） | 插件能读 Last-Event-ID、有补发钩子，历史消息要自己存 | 官方插件 `@fastify/swagger`：3.0 / 3.1 / 3.2；本次实测 SSE 接口写不进去 | 没查到 | 15 / 48 | 15.1 MB | 能（本次实测：CJS 直接能跑，ESM 要加一行） | MIT |
| Hono + `@hono/node-server` | 4.13.23 / 2.1.11 | 2026-11-26 / 2026-11-20 | hono 是（能装 4.13.20）；node-server 否 | 71 / 36 | hono 没测（20/22/24）；node-server 测了（20/22/24/26） | 核心不带；官方中间件 `@hono/zod-validator` 支持 | 自带 `streamSSE` | 只帮你写 `id`；读 Last-Event-ID、补发自己写 | 核心不带（见 `@hono/zod-openapi` 一行） | 没查到 | 0 / 1，0 / 2 | 4.0 MB | 能（本次实测 CJS、ESM 都能跑） | MIT |
| Express 5 | 5.3.0 | 2026-10-09 | 否 | 3 | 测了（18 到 26） | 不带 | 没有 | 没有 | 不带 | 没查到 | 28 / 65 | 4.2 MB | 能（本次实测：CJS 能跑，ESM 要加一行） | MIT |
| `node:http`（Node 自带） | 随 Node 26.13.1 | 2026-11-10 | 不适用 | Node 26 这条线共 22 个版本 | 它就是 Node 本身 | 不带 | 没有，手写 | 没有 | 不带 | 没有 | 0 / 0 | 0 | 能 | Node.js 的 MIT 式条款 |
| oRPC | 1.17.3 | 2026-12-01 | 是（能装 1.16.4） | 51（`@orpc/server`） | 没测（CI 只用 22） | 支持，另支持 Standard Schema | 自带（Event Iterator） | 处理函数能拿到 lastEventId；实验包里的 Publisher 可按 id 补发 | 自带 `@orpc/openapi`：固定 3.1.1 | 第三方 trpc-cli（oRPC 官方生态页列出） | `@orpc/server` 11 / 17；全套 26 | 全套 12.4 MB（其中 zod 8.2 MB） | 能（本次实测 CJS、ESM 都能跑） | MIT |
| ts-rest | 3.52.1 | 2025-03-04 | 否 | 0 | 没测（仓库已存档，存档前 CI 用 20） | 不支持（稳定版只认 Zod 3） | 没查到 | 没查到 | `@ts-rest/open-api`：3.0（只认 Zod 3） | 没查到 | core 0 / 1；Express 适配包 0 / 70 | core 0.2 MB；core + Express 4 + Zod 3 共 9.8 MB | 能（本次实测：CJS 能跑，ESM 要加一行） | MIT |
| `@hono/zod-openapi` | 1.6.4 | 2026-12-04 | 是（能装 1.6.3） | 17 | 没测（CI 用 22.18.0） | 只认 Zod 4 | 靠 Hono 的 `streamSSE` | 同 Hono，自己写 | 自带 3.0 / 3.1；3.2 要直接调底层库（本次实测可行） | 没查到 | 3 / 7（含 hono、zod） | 14.4 MB（含 hono、node-server、zod） | 能（本次实测 CJS、ESM 都能跑） | MIT |
| tRPC | 11.36.6 | 2026-12-06 | 是（能装 11.29.7） | 80（`@trpc/server`） | 没测（CI 用 24.22.2） | 支持，另支持 Standard Schema | 自带（subscription，走 SSE） | `tracked(id)` 让客户端重连时自动带回 lastEventId；按 id 取漏掉的事件自己写 | 官方 `@trpc/openapi` 只有 alpha 版（3.1.1，不写订阅）；第三方 trpc-to-openapi（3.1，不写订阅） | 第三方 trpc-cli | `@trpc/server` 0 / 22（其中 21 个是自动带上的 TypeScript） | server + client + zod 42.7 MB（去掉 TypeScript 是 12.2 MB） | 能（本次实测 CJS、ESM 都能跑） | MIT |

各列怎么查的：

- **最新稳定版、发布日期**：`npm view <包> dist-tags --json` 取 `latest`，`npm view <包> time --json` 取它的发布时间，再对照官方 GitHub Releases / CHANGELOG。
- **14 天内？**：发布时间晚于 2026-11-22 记「是」，括号里是那时已满 14 天、同一大版本里最高的正式版。判断用的是 npm `time` 里的精确时间；hono 4.13.20 发布于 2026-11-22T06:39Z，按天算也是在 11-22 当天，不算「晚于」。
- **近 12 个月版本数**：数 npm `time` 里 2025-12-06 到 2026-12-06 之间发布的正式版（版本号形如 `x.y.z`，不带 `-beta` 之类后缀）。`node:http` 一行数的是 Node 官方发布索引里 `v26.*` 的个数。
- **Node 26 在 CI 里测了吗**：读官方仓库 `.github/workflows` 里的配置（钉在发布 tag 上），看 Node 版本矩阵里有没有 26；出处和行号在各小节里。
- **Zod 4**：看 `peerDependencies` 和官方文档。
- **SSE 自带？补发自带？**：看官方文档和源码，出处在各小节。
- **出文档 / OpenAPI（版本）**：这一列合并了原来的「出文档」，括号里是能生成的 OpenAPI 版本。官方自带、官方插件、第三方分开写在小节「生成 OpenAPI 接口说明书」里。
- **出命令行**：能不能从同一份清单生成命令行工具的参数和帮助；第三方的标「第三方」。
- **直接 / 连带依赖**：直接依赖数是 `npm view <包> dependencies` 的条目数。连带依赖数的查法：每个包在一个新的空目录里跑 `npm init -y && npm install <包> --package-lock-only --ignore-scripts`，数 `package-lock.json` 里 `packages` 的条目，减去根目录那一条。npm 7 以后会自动装不带 `optional` 标记的 peer 依赖，所以这个数里含 peer 依赖：比如 `@hono/zod-openapi` 会带上 hono 和 zod，`@trpc/server` 会带上 TypeScript。用的是 npm 11.20.0、Node 26.13.1，包取查询当天的 `latest`。
- **装出来大小**：每个包或每组包在新的空目录里真装一遍（`npm install <包> --ignore-scripts`），用 `du -sk node_modules` 量磁盘占用，换算成 MB（÷1024）。`du` 量的是占用的磁盘块，换一台机器或换文件系统会略有出入。
- **能否打成单文件**：本次实测，方法见小节「给别人装和以后升级」。
- **许可证**：npm 上的 `license` 字段，对照仓库里的 LICENSE 文件。

### A1. Fastify

- **版本**：`latest` 是 5.12.8（2026-11-02）。预发布线有 6.0.0-alpha.6（2026-11-02），6.x 的 alpha 从 2026-08-11 开始发。近 12 个月发了 26 个正式版。默认分支 `main` 最近一次提交是 2026-12-04（`gh api repos/fastify/fastify/commits?per_page=1`）。
- **版本支持政策**：官方 LTS 文档写明，每个大版本从发布起至少支持 6 个月；下一个大版本出来后，再给 6 个月安全更新（[LTS.md#L9-L17](https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/LTS.md#L9-L17)）。文档里的表格给 5.0.0 只列了 Node 20、22（[LTS.md#L63](https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/LTS.md#L63)），还没更新到 24 和 26。
- **Node 26**：`package.json` 没有 `engines` 字段（[package.json](https://github.com/fastify/fastify/blob/v5.12.8/package.json)）。CI 主测试的矩阵是 Node 20、22、24、26，在 macOS、Ubuntu、Windows 三种系统上各跑一遍（[ci.yml#L65-L66](https://github.com/fastify/fastify/blob/v5.12.8/.github/workflows/ci.yml#L65-L66)）；包管理器测试（[package-manager-ci.yml#L20](https://github.com/fastify/fastify/blob/v5.12.8/.github/workflows/package-manager-ci.yml#L20)）和集成测试（[integration.yml#L28](https://github.com/fastify/fastify/blob/v5.12.8/.github/workflows/integration.yml#L28)）也都测到 26。
- **Zod 4**：核心用 JSON Schema，不直接认 Zod。官方文档列的 Zod 类型提供器是 `@fastify/type-provider-zod`，示例里用的是 `zod/v4`（[Type-Providers.md#L26](https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/Type-Providers.md#L26)、[#L113-L124](https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/Type-Providers.md#L113-L124)）。这个插件最新是 1.0.4（2026-12-01，在 14 天内，今天能装 1.0.3，2026-10-25 发布），peer 依赖要求 `zod >=4.2.0`、`fastify ^5.5.0`、`@fastify/swagger >=9.5.1`（npm 数据）。Fastify 文档里没查到 Standard Schema 的说法（在 `docs/` 目录里搜过 standard schema）。
- **SSE 和补发**：核心没有 SSE。核心文档只在讲关闭钩子时提了一句，说 SSE 连接要显式关掉（[Hooks.md#L543](https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/Hooks.md#L543)）。官方生态页列了 `@fastify/sse`（[Ecosystem.md#L120-L121](https://github.com/fastify/fastify/blob/v5.12.8/docs/Guides/Ecosystem.md#L120-L121)）。这个插件最新是 0.6.2（2026-11-20），还在 0.x，近 12 个月发了 4 个版本；peer 依赖 `fastify ^5.x`，要求 Node ≥ 20.20.2（npm 数据）。它的 README 写着自带基于 Last-Event-ID 的消息重放（[README#L13](https://github.com/fastify/sse/blob/v0.6.2/README.md#L13)），能读到 `reply.sse.lastEventId`（[#L254](https://github.com/fastify/sse/blob/v0.6.2/README.md#L254)）；但示例里的历史消息放在应用自己的 `messageHistory` 里，存在哪、留多少，都要自己写（[#L221-L248](https://github.com/fastify/sse/blob/v0.6.2/README.md#L221-L248)）。
- **文档和命令行**：官方插件 `@fastify/swagger`（[Ecosystem.md#L124-L126](https://github.com/fastify/fastify/blob/v5.12.8/docs/Guides/Ecosystem.md#L124-L126)），细节见「生成 OpenAPI 接口说明书」。从清单生成命令行工具的官方做法：没查到。
- **能挂的接口层**：oRPC 有 Fastify 适配器（[oRPC adapters/fastify.md](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/fastify.md)）；tRPC 有 Fastify 适配器（[tRPC adapters.md#L16](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/adapters.md#L16)）；ts-rest 的 Fastify 适配包只认 Fastify 4（见 B2）。
- **依赖**：直接 15 个，连带 48 个，装出来 15.1 MB。
- **许可证**：MIT（[package.json](https://github.com/fastify/fastify/blob/v5.12.8/package.json)，`"license": "MIT"`）。

### A2. Hono（含 `@hono/node-server`）

- **版本**：hono 的 `latest` 是 4.13.23（2026-11-26，在 14 天内；今天能装 4.13.20，2026-11-22 发布）。预发布线 `next` 是 5.0.0-rc.1（2026-10-10）。近 12 个月发了 71 个正式版。默认分支最近一次提交是 2026-11-26。
  - `@hono/node-server` 的 `latest` 是 2.1.11（2026-11-20），近 12 个月 36 个正式版，默认分支最近一次提交 2026-11-20。它的 2.0.0 是 2026-04-21 发的，在近 12 个月里。
- **版本支持政策**：没查到。查过 hono 仓库的 `docs/`、hono 官网仓库的文件名（搜过 lts、support、policy）、hono 仓库里有没有 SECURITY.md（没有这个文件）。
- **Node 26**：
  - `engines`：hono 写的是 `node >=16.9.0`（[package.json#L711-L713](https://github.com/honojs/hono/blob/v4.13.23/package.json#L711-L713)）；`@hono/node-server` 写的是 `node >=20`（[package.json#L107-L109](https://github.com/honojs/node-server/blob/v2.1.11/package.json#L107-L109)），peer 依赖 `hono ^4 || ^5.0.0-0`（[#L125-L127](https://github.com/honojs/node-server/blob/v2.1.11/package.json#L125-L127)）。
  - hono 的 CI：专门测 Node 的那一项，矩阵是 `20.x`、`22.x`、`24.x`，没有 26（[ci.yml#L163-L168](https://github.com/honojs/hono/blob/v4.13.23/.github/workflows/ci.yml#L163-L168)）。其余各项用 `.tool-versions` 里的 `nodejs 24.21.0`（[.tool-versions#L1](https://github.com/honojs/hono/blob/v4.13.23/.tool-versions#L1)）。另外，这一项在跑测试前又按 `.tool-versions` 装了一次 Node（[ci.yml#L181-L185](https://github.com/honojs/hono/blob/v4.13.23/.github/workflows/ci.yml#L181-L185)）。我推测实际跑测试的可能都是 24.21.0，没去翻 CI 日志核实。
  - `@hono/node-server` 的 CI 矩阵是 `20.x`、`22.x`、`24.x`、`26.x`（[ci.yml#L17](https://github.com/honojs/node-server/blob/v2.1.11/.github/workflows/ci.yml#L17)）。
- **Zod 4**：hono 核心不带校验库。官方中间件 `@hono/zod-validator` 0.9.1 的 peer 依赖是 `zod ^3.25.0 || ^4.0.0`；另有 `@hono/standard-validator` 0.4.1，接的是 Standard Schema（npm 数据）。
- **SSE 和补发**：自带 `streamSSE`，从 `hono/streaming` 引入（[官网文档 streaming.md#L63-L84](https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/helpers/streaming.md#L63-L84)）。每条消息可以带 `data`、`event`、`id`、`retry`（[sse.ts#L6-L11](https://github.com/honojs/hono/blob/v4.13.23/src/helper/streaming/sse.ts#L6-L11)），响应头自动设成 `text/event-stream`（[#L94](https://github.com/honojs/hono/blob/v4.13.23/src/helper/streaming/sse.ts#L94)）。源码里没有读取 `Last-Event-ID` 再补发的逻辑，`Last-Event-ID` 只在请求头名字的类型列表里出现过（[headers.ts#L139](https://github.com/honojs/hono/blob/v4.13.23/src/utils/headers.ts#L139)）。所以读这个头、按序号补发，都要自己写。
- **文档和命令行**：核心都不带。Hono 官方的 OpenAPI 方案是 `@hono/zod-openapi`（见 B3）。
- **类型共享方式**：Hono 自己的 RPC 客户端 `hc` 要拿后台 app 的类型（`typeof app`）当泛型参数（[官网文档 rpc.md#L3-L7](https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/guides/rpc.md#L3-L7)），也就是类型从后台代码来。
- **能挂的接口层**：oRPC 走 fetch 适配器（[oRPC adapters/hono.md](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/hono.md)）。tRPC 走 fetch 适配器（[tRPC adapters.md#L17](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/adapters.md#L17)），或者用 Hono 自己的中间件 `@hono/trpc-server`（0.4.2，2026-01-12 发布，近 12 个月 1 个版本，peer 依赖 `@trpc/server ^10.10.0 || >11.0.0-rc`）。`@hono/zod-openapi` 是 Hono 专用的。ts-rest 没有 Hono 适配包（见 B2）。
- **依赖**：hono 直接 0、连带 1；`@hono/node-server` 直接 0、连带 2（含自动带上的 hono）。两个一起装是 4.0 MB。
- **许可证**：MIT。

### A3. Express 5

- **版本**：`latest` 是 5.3.0（2026-10-09）；4.x 线 `latest-4` 是 4.22.3。近 12 个月发了 3 个正式版。默认分支 `master` 最近一次提交是 2026-11-02。
- **版本支持政策**：官方「版本支持」页写着，每个大版本只支持它的最新版；5.x 最低要 Node 18，2024 年 9 月开始支持，结束日期写的是 ongoing；4.x 也是 ongoing（[support.mdx#L6-L13](https://github.com/expressjs/expressjs.com/blob/32c51f69dd10525e60d606dd0504682a820fd3f2/src/content/pages/en/support.mdx#L6-L13)，网页 https://expressjs.com/en/support/）。
- **Node 26**：`engines` 是 `node >= 18`（[package.json#L82-L84](https://github.com/expressjs/express/blob/v5.3.0/package.json#L82-L84)）。CI 矩阵从 18 到 26 每个大版本都测，在 Ubuntu 和 Windows 上跑（[ci.yml#L48-L49](https://github.com/expressjs/express/blob/v5.3.0/.github/workflows/ci.yml#L48-L49)）。
- **Zod 4、SSE、补发、文档、命令行**：都不带。在 Express 源码 `lib/` 里搜 `event-stream`、`server-sent`，没有结果。
- **能挂的接口层**：oRPC 用 node 适配器挂进 Express；官方提醒，Express 的 body-parser 要放在 oRPC 中间件之后（[oRPC adapters/express.md#L10-L19](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/express.md#L10-L19)）。tRPC 有 Express 适配器（[tRPC adapters.md#L16](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/adapters.md#L16)）。ts-rest 的 Express 适配包 peer 依赖写的是 `express ^4.0.0`，不含 5（见 B2）。
- **依赖**：直接 28 个，连带 65 个，装出来 4.2 MB。
- **许可证**：MIT。

### A4. Node 自带的 `node:http`

- **版本**：跟着 Node 走。项目定的 Node 26.13.1 发布于 2026-11-10；Node 26 这条线目前最新是 26.14.0（2026-11-30），一共 22 个版本（来源：Node 官方发布索引 https://nodejs.org/dist/index.json）。
- **Node 26 的支持期**：Node 官方发布时间表写的是：2026-05-05 发布，2026-10-28 进入 LTS，2027-10-20 进入维护期，2029-04-30 停止支持（[nodejs/Release schedule.json#L146-L152](https://github.com/nodejs/Release/blob/c3e8696312969c95643cb52f05f124c161db87b2/schedule.json#L146-L152)）。
- **SSE、补发、Zod、文档、命令行**：都没有。Node 26 的 `http` 文档里没有 SSE 相关的接口（在 [http.md](https://github.com/nodejs/node/blob/v26.13.1/doc/api/http.md) 里搜 event-stream 和 server-sent，没有结果），只能自己设响应头、往响应里写。顺带一提，Node 26 自带的 `EventSource` 客户端还是实验功能，要加 `--experimental-eventsource` 才能用（[globals.md#L511-L522](https://github.com/nodejs/node/blob/v26.13.1/doc/api/globals.md#L511-L522)）。这跟命令行工具要不要接收推送有关。
- **能挂的接口层**：oRPC 的 node 适配器直接接 `node:http` 和 `node:http2`（[oRPC adapters/http.md#L15](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/http.md#L15)）。tRPC 的 Standalone 适配器就是给 Node 自带 HTTP 服务器包了一层（[standalone.md#L26](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/adapters/standalone.md#L26)）。
- **依赖**：0。
- **许可证**：Node.js 的 LICENSE 文件用的是 MIT 式条款（[LICENSE](https://github.com/nodejs/node/blob/v26.13.1/LICENSE)）。

### B1. oRPC（`@orpc/*`）

- **版本**：`@orpc/server`、`@orpc/client`、`@orpc/contract`、`@orpc/openapi`、`@orpc/zod` 一起发版，`latest` 都是 1.17.3（2026-12-01）。这个版本在 14 天内，今天能装的是 1.16.4（2026-11-19）；11-22 之后还发了 1.16.5 到 1.17.3 共 7 个正式版。预发布线是 2.0.0-beta.55（2026-12-05）。近 12 个月 `@orpc/server` 发了 51 个正式版，`@orpc/client` 和 `@orpc/contract` 各 52 个。默认分支最近一次提交是 2026-12-06。
- **版本支持政策**：SECURITY.md 只说报漏洞前先确认用的是最新版（[SECURITY.md#L9](https://github.com/middleapi/orpc/blob/v1.17.3/SECURITY.md#L9)）。没查到版本支持期限。
- **Node 26**：几个包都没有 `engines` 字段（npm 数据）。官方入门文档写的是「Node.js 18+（推荐 20+）」（[getting-started.md#L16](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/getting-started.md#L16)）。CI 只用 Node 22（[ci.yaml#L42-L44](https://github.com/middleapi/orpc/blob/v1.17.3/.github/workflows/ci.yaml#L42-L44)），没测 26。
- **Zod 4**：`@orpc/zod` 的 peer 依赖是 `zod >=3.25.0`（[package.json#L42-L45](https://github.com/middleapi/orpc/blob/v1.17.3/packages/zod/package.json#L42-L45)）。生成 OpenAPI 时，Zod 4 要用 `@orpc/zod/zod4` 里的转换器（[openapi-specification.md#L72-L86](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/openapi/openapi-specification.md#L72-L86)）。校验支持 Zod 和任何实现了 Standard Schema 的库（[procedure.md#L40](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/procedure.md#L40)）。
- **SSE 和补发**：
  - 自带 SSE，叫 Event Iterator，不用额外配置（[event-iterator.md#L6-L8](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/event-iterator.md#L6-L8)）。
  - 每条事件可以用 `withEventMeta` 带上 `id` 和 `retry`。客户端用官方的重试插件或浏览器 `EventSource` 重连时，会带回最后收到的事件 id，处理函数里能拿到 `lastEventId`，从那儿接着发（[#L45-L61](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/event-iterator.md#L45-L61)）。
  - 真正「按 id 补发」靠 Publisher：`MemoryPublisher` 设了 `resumeRetentionSeconds` 就会把事件留一段时间，订阅时把 `lastEventId` 传进去就能接上；默认不开（[publisher.md#L74-L97](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/helpers/publisher.md#L74-L97)、[#L151-L177](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/helpers/publisher.md#L151-L177)）。注意它是从 `@orpc/experimental-publisher` 这个包引入的（[#L39](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/helpers/publisher.md#L39)），包名里带 experimental。除了内存版，还有 ioredis 和 Upstash Redis 两种。
  - 客户端那边，重试插件会自动把 `lastEventId` 传回服务器（[publisher.md#L126](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/helpers/publisher.md#L126)）。
- **文档**：自带 `@orpc/openapi` 的 `OpenAPIGenerator`，输出版本写死为 3.1.1（[openapi-generator.ts#L117](https://github.com/middleapi/orpc/blob/v1.17.3/packages/openapi/src/openapi-generator.ts#L117)）。
- **命令行**：oRPC 官方生态页列了 trpc-cli，说明是「把 oRPC 路由变成带类型、带帮助的命令行工具」（[ecosystem.md#L44](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/ecosystem.md#L44)）。trpc-cli 是**第三方**项目：
  - 最新 0.17.1（2026-10-01），近 12 个月 11 个正式版，默认分支最近一次提交 2026-11-12，许可证 Apache-2.0（[package.json#L51](https://github.com/mmkal/trpc-cli/blob/9fe8aef8858e45e9cb17cf86574327336876d340/package.json#L51)），直接依赖只有 commander。
  - README 写明，要传的是 `@orpc/server` 的路由，不能是 `@orpc/contract` 的清单（[README#L1298](https://github.com/mmkal/trpc-cli/blob/9fe8aef8858e45e9cb17cf86574327336876d340/README.md#L1298)）；输入要能转成 JSON Schema，才能变成命令行参数（[#L505](https://github.com/mmkal/trpc-cli/blob/9fe8aef8858e45e9cb17cf86574327336876d340/README.md#L505)）。
  - README 讲的都是在命令行进程里直接调用路由（[#L73](https://github.com/mmkal/trpc-cli/blob/9fe8aef8858e45e9cb17cf86574327336876d340/README.md#L73)）。怎么让命令行去调一个已经在跑的后台，README 里没查到说明。
- **清单先行还是后台代码即清单**：两种都行。
  - 清单先行：用 `@orpc/contract` 定义清单，官方原话是 "a contract specifies the rules and expectations for a procedure ... to ensure that both client and server share a clear, consistent interface"（[define-contract.md#L6-L10](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/contract-first/define-contract.md#L6-L10)）。后台用 `implement(contract)` 去实现（[implement-contract.md#L36-L45](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/contract-first/implement-contract.md#L36-L45)）。`@orpc/contract` 只依赖 `@orpc/client`、`@orpc/shared`、`@standard-schema/spec`、`openapi-types`（npm 数据），可以单独成一个包。
  - 也可以先写后台路由，再导出清单给客户端用（[router-to-contract.md#L8](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/contract-first/router-to-contract.md#L8)、[#L20-L22](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/contract-first/router-to-contract.md#L20-L22)）。
- **能挂到哪些框架上**：官方适配器有 `node`（`node:http` 和 `node:http2`）、`fastify`、`fetch`（Hono 用这个）等（[adapters/http.md#L15-L16](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/http.md#L15-L16)），另有 Express 的接法（[adapters/express.md](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/express.md)）和 Hono 的接法（[adapters/hono.md](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/hono.md)）。A 组四个都能挂。
- **依赖**：
  - `@orpc/server`：直接 11、连带 17，3.3 MB。
  - `@orpc/contract`：直接 4、连带 11。
  - `@orpc/client`：连带 8。
  - `@orpc/openapi`：直接 9、连带 21。
  - 全套（server + contract + openapi + zod 适配 + zod）：连带 26，12.4 MB，其中 zod 本身 8.2 MB。
  - 这几个包只发 ESM 版本：`exports` 里只有 `import` 入口（[packages/server/package.json#L19-L21](https://github.com/middleapi/orpc/blob/v1.17.3/packages/server/package.json#L19-L21)）。
- **许可证**：MIT。

### B2. ts-rest（`@ts-rest/*`）

- **维护状态**：仓库已存档（GitHub API 显示 `archived: true`）。README 开头写着："ts-rest is no longer maintained. There are no planned releases, including V4, bug fixes, security updates, or support."，并且欢迎别人 fork（[README#L3-L11](https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/README.md#L3-L11)）。这段话是 2026-10-26 合进去的（[PR #878](https://github.com/ts-rest/ts-rest/pull/878)）。
- **版本**：`latest` 是 3.52.1（2025-03-04）。之后只发过预发布版，最后一个是 3.53.0-rc.1（2025-06-02）。近 12 个月没有发过任何版本。
- **Node 26**：没有 `engines` 字段。v3.52.1 时的 CI 只用 Node 20（[build-test.yml#L27](https://github.com/ts-rest/ts-rest/blob/v3.52.1/.github/workflows/build-test.yml#L27)）；存档时 `.github` 目录下已经没有 workflows 了。
- **Zod 4**：稳定版 3.52.1 的 peer 依赖是 `zod ^3.22.3`（[core/package.json#L21-L24](https://github.com/ts-rest/ts-rest/blob/v3.52.1/libs/ts-rest/core/package.json#L21-L24)），不含 4。支持 Standard Schema、从而支持 Zod 4 的改动，只写在一份没发正式版的变更记录里（[.changeset/odd-papayas-happen.md](https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/.changeset/odd-papayas-happen.md)），npm 上只有 3.53.0-rc 预发布版。
- **SSE、补发**：没查到。在存档时的文档目录 `docs/content/docs` 里搜过 event-stream、server-sent、EventSource，都没有结果。
- **文档**：官方包 `@ts-rest/open-api` 3.52.1 依赖 `@anatine/zod-openapi ^1.12.0`（[open-api/package.json#L10-L11](https://github.com/ts-rest/ts-rest/blob/v3.52.1/libs/ts-rest/open-api/package.json#L10-L11)），只认 Zod 3；本次实测输出的是 3.0.2，见「生成 OpenAPI 接口说明书」。
- **命令行**：没查到。
- **清单先行**：是。官方首页原话："Define an API contact, allowing you to share your API contract between client and server, or even publish it for a third party to consume."（[docs index.mdx#L24-L31](https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/docs/content/docs/index.mdx#L24-L31)）
- **能挂到哪些框架上**：官方适配包有 express、fastify、nest、next、serverless 等（`libs/ts-rest/` 目录）。其中 `@ts-rest/express` 的 peer 依赖是 `express ^4.0.0`（[express/package.json#L10-L12](https://github.com/ts-rest/ts-rest/blob/v3.52.1/libs/ts-rest/express/package.json#L10-L12)），`@ts-rest/fastify` 是 `fastify ^4.0.0`（[fastify/package.json#L10-L12](https://github.com/ts-rest/ts-rest/blob/v3.52.1/libs/ts-rest/fastify/package.json#L10-L12)）。所以 A 组里的 Express 5、Fastify 5 都不在它声明支持的范围内，也没有 Hono 和 `node:http` 的适配包。
- **依赖**：`@ts-rest/core` 直接 0、连带 1，0.2 MB。`@ts-rest/express` 连带 70（自动带上了 Express 4.22.3）。`@ts-rest/fastify` 连带 51（带上了 Fastify 4.29.1）。`@ts-rest/open-api` 直接 2、连带 7（带上了 Zod 3.25.76）。
- **许可证**：MIT。

### B3. `@hono/zod-openapi`

- **版本**：`latest` 是 1.6.4（2026-12-04）。在 14 天内，今天能装 1.6.3（2026-09-04）。近 12 个月发了 17 个正式版；1.0.0 是 2025-07-18 发的。它放在 Hono 官方的 `honojs/middleware` 仓库里，这个仓库默认分支最近一次提交是 2026-12-04。
- **Node 26**：`engines` 是 `node >=16.0.0`（[package.json#L59-L61](https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/package.json#L59-L61)）。所在仓库的 CI 用 `.tool-versions` 里的 `node 22.18.0`（[.tool-versions#L4](https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/.tool-versions#L4)、[ci.yml#L81-L83](https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/.github/workflows/ci.yml#L81-L83)），没测 26。
- **Zod 4**：peer 依赖 `zod ^4.0.0`、`hono >=4.10.0`（[package.json#L42-L45](https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/package.json#L42-L45)），只认 Zod 4。
- **SSE、补发**：自己没有，推送用 Hono 的 `streamSSE`。README 里没查到 SSE 相关内容（搜过 stream、event-stream）。路由的响应可以手写 `text/event-stream` 内容类型，本次实测能写进文档，见「生成 OpenAPI 接口说明书」。
- **文档**：自带两个入口，`getOpenAPIDocument` / `doc` 出 3.0，`getOpenAPI31Document` / `doc31` 出 3.1（[src/index.ts#L682-L730](https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/src/index.ts#L682-L730)），没有 3.2 的入口。
- **命令行**：没查到。
- **清单先行还是后台代码即清单**：介于两者之间。
  - 路由用 `createRoute` 定义，定义本身是普通的值，跟处理函数分开写，可以单独放一个包（[README#L64-L105](https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/README.md#L64-L105)）。这个包要依赖 `@hono/zod-openapi`。
  - 但带类型的客户端（RPC 模式）用的是挂好处理函数之后那个 app 的类型（[README#L381-L400](https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/README.md#L381-L400)）。
  - 生成文档也是从 app 上生成的。
- **能挂到哪些框架上**：只能用在 Hono 上；在 Node 上跑要配 `@hono/node-server`。
- **依赖**：直接 3 个（`@asteasolutions/zod-to-openapi`、`@hono/zod-validator`、`openapi3-ts`），连带 7 个（含自动带上的 hono 和 zod）。连同 hono、node-server、zod 一起装是 14.4 MB。
- **许可证**：MIT。

### B4. tRPC（`@trpc/*`）

- **版本**：`latest` 是 11.36.6，发布时间 2026-12-06T14:23Z，就是今天。在 14 天内，今天能装的是 11.29.7（2026-11-21）；11-22 之后发了 34 个正式版。近 12 个月 `@trpc/server` 发了 80 个正式版。11.0.0 是 2025-03-21 发的，npm 上没有 12.x。dist-tag `next` 还停在 11.13.0。默认分支最近一次提交是 2026-12-06。
- **版本支持政策**：SECURITY.md 的表格写 11.x 以上受支持，11 以下不支持（[SECURITY.md#L3-L8](https://github.com/trpc/trpc/blob/v11.36.6/SECURITY.md#L3-L8)）。
- **Node 26**：发布的包没有 `engines`；仓库根目录的 `engines` 写的是 `node ^24.0.0`、`pnpm ^12.0.0`（[package.json#L5-L8](https://github.com/trpc/trpc/blob/v11.36.6/package.json#L5-L8)），那是开发 tRPC 本身用的。CI 通过共用的安装步骤读 `.nvmrc`（[.github/setup/action.yml#L12-L14](https://github.com/trpc/trpc/blob/v11.36.6/.github/setup/action.yml#L12-L14)），里面写的是 24.22.2（[.nvmrc#L1](https://github.com/trpc/trpc/blob/v11.36.6/.nvmrc#L1)），没测 26。
- **Zod 4**：输入输出校验通过 Standard Schema 接任何实现了它的库，Zod 是官方默认推荐（[validators.md#L21](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/validators.md#L21)、[#L188-L192](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/validators.md#L188-L192)）。
- **SSE 和补发**：
  - 自带。订阅可以走 WebSocket 或 SSE，官方说拿不准就用 SSE（[subscriptions.md#L36-L45](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/subscriptions.md#L36-L45)）。
  - 用 `tracked(id, data)` 发事件，客户端断线后会自动重连，并带回最后收到的 id；这个 id 按 EventSource 规范传给服务器，在订阅的输入里以 `lastEventId` 出现（[#L86-L92](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/subscriptions.md#L86-L92)）。
  - 按 `lastEventId` 去哪里取漏掉的事件，示例里是应用自己查数据库（[#L271-L310](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/subscriptions.md#L271-L310)），框架不替你存。
- **凭证怎么带（跟 SSE 有关）**：
  - 同域时浏览器会自动带 cookie；跨域用 `withCredentials: true`（[httpSubscriptionLink.md#L69-L79](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/client/links/httpSubscriptionLink.md#L69-L79)）。
  - 想自定义请求头，要换成第三方的 EventSource 替代实现（[#L104-L108](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/client/links/httpSubscriptionLink.md#L104-L108)）。
  - 也可以用 `connectionParams`，但它是放在 URL 里发的，官方说别的办法更好（[#L249-L251](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/client/links/httpSubscriptionLink.md#L249-L251)）。
  - EventSource 重连时不会重新取配置，凭证过期了要配 `retryLink` 整个重建连接，而重建会丢掉之前记下的 id（[#L164-L169](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/client/links/httpSubscriptionLink.md#L164-L169)）。
- **文档**：官方 `@trpc/openapi` 还在 alpha（[openapi.md#L3-L4](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L3-L4)、[#L23](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L23)），要装 TypeScript 7.1-beta 或更新（[#L25](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L25)），订阅目前不写进文档（[#L50](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L50)）。第三方 trpc-to-openapi 见「生成 OpenAPI 接口说明书」。
- **命令行**：tRPC 官方社区页列了 trpc-cli（[awesome-trpc.md#L23](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/community/awesome-trpc.md#L23)），是**第三方**项目，情况见 B1。
- **后台代码即清单**：是。官方说 tRPC 是「为 TypeScript monorepo 设计的」（[concepts.md#L25](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/concepts.md#L25)）。客户端从后台代码里 `import type { AppRouter }`（[routers.md#L59](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/routers.md#L59)）。FAQ 说不强制 monorepo，但不用的话会失去前后台对得上的保证（[faq.md#L56-L58](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/faq.md#L56-L58)）。路由的定义和实现写在一起，没有单独的「清单」对象。
- **能挂到哪些框架上**：官方适配器有 Standalone（`node:http`）、Express、Fastify、Next.js、AWS Lambda、Fetch（[adapters.md#L10-L21](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/adapters.md#L10-L21)）。Hono 走 Fetch，或者用 Hono 的 `@hono/trpc-server`。
- **依赖**：`@trpc/server` 直接 0 个，但 peer 依赖里 `typescript >=5.7.2` 没标可选（[packages/server/package.json#L238-L240](https://github.com/trpc/trpc/blob/v11.36.6/packages/server/package.json#L238-L240)），npm 会自动装上。今天装上的是 TypeScript 7.0.2，它带了 20 个按平台区分的可选包，所以锁文件里有 22 条；在 Linux 上实际只落盘 3 个包。装出来 33.3 MB，其中 TypeScript 占 30.5 MB。server、client、zod 一起装是 42.7 MB，去掉 TypeScript 是 12.2 MB。项目本来就要装 TypeScript 做类型检查，这部分实际是共用的。
- **许可证**：MIT。

### 生成 OpenAPI 接口说明书

#### 1. 各方案能不能从 Zod 清单生成 OpenAPI

| 方案 | 归属 | 版本（日期） | 维护情况 | Zod 4 | 能出的 OpenAPI 版本 | 出处 |
|---|---|---|---|---|---|---|
| `@orpc/openapi` + `@orpc/zod/zod4` | oRPC 官方 | 1.17.3（2026-12-01，14 天内，能装 1.16.4） | 见 B1 | 支持 | 只有 3.1.1，写死 | [openapi-generator.ts#L117](https://github.com/middleapi/orpc/blob/v1.17.3/packages/openapi/src/openapi-generator.ts#L117) |
| `@hono/zod-openapi` | Hono 官方中间件 | 1.6.4（2026-12-04，14 天内，能装 1.6.3） | 见 B3 | 只认 4 | 3.0、3.1；3.2 要把它的登记表交给底层库的 `OpenApiGeneratorV32`（本次实测可行） | [src/index.ts#L682-L730](https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/src/index.ts#L682-L730) |
| `@ts-rest/open-api` | ts-rest 官方（已停止维护） | 3.52.1（2025-03-04） | 不再维护 | 不支持，只认 Zod 3（经 `@anatine/zod-openapi`） | 本次实测输出 3.0.2 | [open-api/package.json#L10-L11](https://github.com/ts-rest/ts-rest/blob/v3.52.1/libs/ts-rest/open-api/package.json#L10-L11) |
| `@fastify/swagger` + `@fastify/type-provider-zod` | 都是 Fastify 官方组织的插件 | swagger 9.9.5（2026-11-16）；zod 提供器 1.0.4（2026-12-01，14 天内，能装 1.0.3） | swagger 近 12 个月 10 个版本；zod 提供器 5 个 | 支持，要 Zod ≥ 4.2 | 默认 3.0.3，可设 3.1.0 或 3.2.0 | [swagger README#L202-L206](https://github.com/fastify/fastify-swagger/blob/v9.9.5/README.md#L202-L206)；[type-provider-zod README#L207](https://github.com/fastify/fastify-type-provider-zod/blob/v1.0.4/README.md#L207)、[#L310](https://github.com/fastify/fastify-type-provider-zod/blob/v1.0.4/README.md#L310) |
| `@trpc/openapi` | tRPC 官方，**alpha** | 11.36.6-alpha（2026-12-06）；11-22 及以前最新的是 11.29.7-alpha | 跟 tRPC 一起发版 | peer 依赖 `zod >=4.0.0`；生成时主要靠 TypeScript 类型静态分析，不靠 Zod 运行时（[openapi.md#L86](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L86)） | 3.1.1 | [generate.ts#L1945-L1946](https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/packages/openapi/src/generate.ts#L1945-L1946) |
| trpc-to-openapi | **第三方** | 3.5.0（2026-11-01） | 近 12 个月 7 个正式版；默认分支最近一次提交 2026-11-01；仓库没打 tag | peer 依赖 `zod ^3.25.0 \|\| ^4.0.0` | 默认 3.1.0；`openApiVersion` 能填 3.2.0，但它要求的 zod-openapi 5.x 类型只到 3.1.1，本次实测 3.2 结果有结构错误 | [generator/index.ts#L89](https://github.com/mcampa/trpc-to-openapi/blob/80fed2be4720bb00a985cb19efbfa71fa6cd3187/src/generator/index.ts#L89) |
| `@asteasolutions/zod-to-openapi` | **第三方**，不挑框架（Express、`node:http`、Hono 都能配；`@hono/zod-openapi` 底层用的就是它） | 9.1.0（2026-07-19） | 近 12 个月 11 个正式版；默认分支最近一次提交 2026-07-19 | peer 依赖 `zod ^4.0.0` | 3.0、3.1、3.2（三个生成器），3.2 能写 `itemSchema` | [README#L254](https://github.com/asteasolutions/zod-to-openapi/blob/v9.1.0/README.md#L254)、[#L486-L520](https://github.com/asteasolutions/zod-to-openapi/blob/v9.1.0/README.md#L486-L520) |
| zod-openapi | **第三方**，不挑框架；trpc-to-openapi 底层用的是它的 5.x | 6.0.3（2026-11-24，14 天内，能装 6.0.2，2026-08-31） | 近 12 个月 5 个正式版；默认分支最近一次提交 2026-11-24 | peer 依赖 `zod ^4.0.0` | 源码接受 3.0.0–3.0.3、3.1.0、3.1.1、3.2.0（[openapi.ts#L1-L9](https://github.com/samchungy/zod-openapi/blob/4ae537518a1181cef5031af59c5d3ee7c108cb9b/src/openapi.ts#L1-L9)）；README 的版本列表还停在 3.1（[README#L941-L946](https://github.com/samchungy/zod-openapi/blob/4ae537518a1181cef5031af59c5d3ee7c108cb9b/README.md#L941-L946)） | [CHANGELOG#L25-L35](https://github.com/samchungy/zod-openapi/blob/4ae537518a1181cef5031af59c5d3ee7c108cb9b/CHANGELOG.md#L25-L35) |
| `@anatine/zod-openapi` | **第三方**（ts-rest 用它） | 2.2.8（2025-04-04） | 近 12 个月 0 个版本；所在仓库最近一次提交 2026-06-29 | 不支持，peer 依赖 `zod ^3.20.0` | 本次没单独测 | npm 数据 |
| Zod 自带的 `z.toJSONSchema()` | Zod 官方 | 随 zod 4.6.7（2026-10-12） | — | — | 只出 JSON Schema，不出整份 OpenAPI；`target` 可选 draft-2020-12（默认）、draft-07、draft-04、openapi-3.0 | [json-schema.mdx#L39-L58](https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L39-L58)、[#L155-L164](https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L155-L164) |

关于 `z.toJSONSchema()`，Zod 官方文档（https://zod.dev/json-schema）还写了这几点：

- `z.date()`、`z.transform()` 等类型没有对应的 JSON Schema 写法，默认会直接报错；设 `unrepresentable: "any"` 后改成输出空 schema `{}`（[#L60-L72](https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L60-L72)、[#L226-L255](https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L226-L255)）。
- 默认输出转换后的「输出类型」，要输入类型得设 `io: "input"`（[#L140-L151](https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L140-L151)）。
- 循环引用默认用 `$defs` 断开（[#L122-L125](https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L122-L125)）。
- 带 `id` 的元数据会登记在 `z.globalRegistry` 里（[#L166-L203](https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L166-L203)）。
- Zod 实现了 Standard Schema（[library-authors.mdx#L21](https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/library-authors.mdx#L21)）。

Express 和 `node:http` 自己都不出文档，要配上表里不挑框架的第三方库。

#### 2. 生成质量（本次实测）

**方法**。在 Linux x64、Node 26.13.1、npm 11.20.0 下，每个方案装在各自的空目录里，版本取查询当天的 `latest`（个别版本在 14 天内，见上表）。生成脚本是 `.ts` 文件，直接用 `node` 跑，靠 Node 26 自带的去类型。

**测试清单**。同一份小清单，5 个接口：

1. `GET /tasks/{id}`：普通查询，返回 `Task`；找不到时返回 404 加出错格式 `ErrorBody {code, message}`。
2. `GET /tasks?page&limit`：分页参数，用 `z.coerce.number().int().min(1).default(1)` 写。
3. `POST /tasks`：要 Bearer 鉴权。请求体 `CreateTask` 里有一个 `refine`（标题不能全是空格）和一个 `transform`（逗号分隔的字符串转成数组）。返回 201；出错时 400、401 返回 `ErrorBody`。
4. `GET /folders/{id}`：递归类型 `Folder`（子目录还是 `Folder`）。
5. `GET /events`：SSE 推送，要鉴权；每条事件是一个判别联合 `Event`，外面包一层 `{id, event?, data}`。

`Task` 里放了：可选字段 `note`；可空的日期字符串 `due`（`z.iso.datetime().nullable()`）；`createdAt`；判别联合 `assignee`（人或 AI）。`createdAt` 分两种各跑一遍：一种用 `z.date()`，一种用 `z.iso.datetime()`。

可复用的类型按各方案文档写的方式登记成 components：oRPC 用 `commonSchemas`；zod-to-openapi 和 `@hono/zod-openapi` 用 `register` / `.openapi(名字)`；zod-openapi 和 trpc-to-openapi 用 `.meta({ id })`；Fastify 用 `z.globalRegistry.add`。

**校验器**。两个：

- `@apidevtools/swagger-parser` 13.1.0 的 `validate()`。
- `@redocly/cli` 2.87.0 的 `lint`，用默认的 recommended 规则。

Redocly 对所有方案都报了 `no-empty-servers`、`operation-summary`、`security-defined` 三类错。这是因为测试清单本身没写 `servers`、没写接口摘要，而且有不要鉴权的接口；跟生成器无关，所以下表只记它的结构错误（`struct`）和其他跟生成器有关的提示。

| 方案（输出版本） | 能生成吗 | swagger-parser | Redocly 结构检查 | 出错格式写进去了吗 | 鉴权写进去了吗 | 复用类型抽成 components 了吗 | SSE 接口长什么样 | 走样、丢失的地方 |
|---|---|---|---|---|---|---|---|---|
| zod-to-openapi 9.1.0（3.1 / 3.2） | 能 | 3.1 通过；3.2 不认这个版本 | 都没有结构错误 | 404、400、401 都引用 `ErrorBody` | 写进了 `security` | 9 个都抽出来了 | 3.1 用 `schema` 引用 `SseEnvelope`；3.2 用 `itemSchema` 引用 `SseEnvelope` | `refine` 丢了；`z.date()` 没报错，写成 `string` 加 `format: date-time`；判别联合写成 `oneOf`，没写 `discriminator`；递归用 `$ref` 指回自己，正常 |
| zod-openapi 6.0.3（3.1 / 3.2） | 能 | 3.1 通过；3.2 不认 | 都没有结构错误 | 同上 | 同上 | 9 个都抽出来了 | 同上（3.2 用 `itemSchema`） | `refine` 丢了；`z.date()` 写成光秃秃的 `string`，没有 `format`；日期字符串带了一大段正则 `pattern`；`int()` 多了 `maximum: 9007199254740991`；对象加了 `additionalProperties: false` |
| `@hono/zod-openapi` 1.6.4（3.1 用 `doc31`；3.2 把登记表交给 `OpenApiGeneratorV32`） | 能 | 3.1 通过；3.2 不认 | 都没有结构错误 | 404、400、401 都引用 `ErrorBody` | 写进了 | 9 个都抽出来了 | 3.1 用 `schema`；3.2 路由里写 `itemSchema` 能原样输出 | 跟 zod-to-openapi 一样（底层就是它） |
| oRPC 1.17.3（3.1.1） | 能 | 通过 | 没有结构错误 | 写进了，但格式是 oRPC 自己的错误外壳 `{defined, code, status, message, data}`，我们的 `ErrorBody` 放在 `data` 里，另外还并列一种「未定义错误」 | 用路由的 `spec` 回调加上 `security`，写进了 | 8 个抽出来了（SSE 外壳不是它的写法，所以没用上） | `text/event-stream` 用 `schema` 写成 `oneOf`，分 `message`、`done`、`error` 三种事件，每种都有 `event`、`data`、`id`、`retry` | `refine` 丢了；`z.date()` 写成 `string` 加 `format: date-time`，外加 `x-native-type: date`；判别联合写成 `anyOf` |
| Fastify 5.12.8 + `@fastify/swagger` 9.9.5 + `@fastify/type-provider-zod` 1.0.4（3.1 / 3.2） | 去掉 SSE 接口才能生成 | 3.1 通过；3.2 不认 | 没有结构错误；有 5 条「component 没被用到」的提示 | 404、400、401 都引用 `ErrorBody` | 写进了 | 抽出来 18 个，同一个类型分了「输入版」和「输出版」两份（如 `Task` 和 `TaskInput`），其中 5 个没被用到 | 写不进去：响应里按 `content: {'text/event-stream': {schema: Zod}}` 写，报 "Invalid schema passed"；换成 `z.toJSONSchema()` 转好的 JSON Schema，报序列化器构建失败。本次没找到能用的写法，不等于做不到 | `refine` 丢了；`z.date()` 写成 `string` 加 `format: date-time` |
| ts-rest 3.52.1 + `@ts-rest/open-api`（清单改用 Zod 3 写；3.0.2） | 能 | 通过 | 没有结构错误 | 写进了，但每处都内联展开，没有引用 | 稳定版没有专门的鉴权字段，要自己写 `operationMapper` 把元数据搬进 `security`，这样写进去了 | 0 个，全部内联 | 用 `c.otherResponse({contentType: 'text/event-stream', ...})` 写的那个 200 响应只剩一句描述，没有内容类型，也没有结构 | 递归的 `Folder`（Zod 3 用 `z.lazy`）变成空 schema `{}`；判别联合保留了 `discriminator`；`refine` 丢了 |
| trpc-to-openapi 3.5.0（3.1 / 3.2） | 能（订阅除外） | 3.1 通过；3.2 不认 | 3.1 没有结构错误；3.2 报 `nullable` 不该出现在这里（3.0 的写法混进了 3.2 文档） | 写进了，但用的是它自己的错误类型（`error.NOT_FOUND`、`error.UNAUTHORIZED` 等），不是我们的 `ErrorBody` | `protect: true` 生成一个叫 `Authorization` 的 Bearer 方案，写进了 | 我们的类型都抽出来了，另加 5 个错误类型 | 写不进去：订阅加了 OpenAPI 元数据就报错 "Subscriptions are not supported by OpenAPI v3"（[paths.ts#L50-L54](https://github.com/mcampa/trpc-to-openapi/blob/80fed2be4720bb00a985cb19efbfa71fa6cd3187/src/generator/paths.ts#L50-L54)），不加就直接略过 | 创建接口的成功状态是 200，不是 201；`z.date()` 写成光秃秃的 `string` |
| `@trpc/openapi` 11.36.6-alpha（3.1.1，配 TypeScript 7.1.0-beta） | 清单里有递归类型 `Folder` 时崩溃（Maximum call stack size exceeded）；去掉 `Folder` 后能生成 | 不通过，报参数对象里有多余字段（我推测是因为 `style` 和 `content` 同时出现） | 没有结构错误 | 只有 tRPC 统一的错误外壳（`default` 响应加 `DefaultErrorShape`），没有按状态码分 | 没写进去：用中间件做的鉴权，文档里看不出来 | 只抽出 2 个错误类型，业务类型全部内联 | 订阅被排除，文档里没有（与官方文档一致） | 路径是过程名（`/getTask`、`/createTask`），不是 REST 路径；GET 的输入塞进一个叫 `input` 的查询参数，整体作为 JSON 传；`due` 的 `format: date-time` 丢了 |

通用的几点：

- 所有方案都把 `refine` 丢了，这在意料之中，`refine` 没法写成 JSON Schema。`min`、`max` 这类检查都保留了。
- `transform` 只测了用在请求体（输入侧）的情况，各方案都按转换前的 `string` 写，没有出错。
- `z.date()` 没有让任何一个方案报错，各家写法不同，见表。
- 本次的 SSE 外壳为了简单，把 `data` 直接写成对象。按 OpenAPI 3.2 规范的写法，`data` 应该是字符串，里面装的 JSON 再用 `contentMediaType` 和 `contentSchema` 去描述（见下面第 4 点）。这种写法本次没有实测。zod-to-openapi 的 README 说，可以原样塞进手写的 SchemaObject（[README#L490](https://github.com/asteasolutions/zod-to-openapi/blob/v9.1.0/README.md#L490)）。用 Zod 的 `.meta()` 加这两个字段能不能行，我没试，是推测。

#### 3. 在 OpenAPI 里描述单向推送（SSE）

把上面实测的结果单独拎出来：

- **能写成 3.2 的 `itemSchema`（按条描述）**：zod-to-openapi、zod-openapi，以及借底层生成器的 `@hono/zod-openapi`。
  - 本次实测，这三种生成的 3.2 文档都过了 Redocly 的结构检查。
  - zod-to-openapi 的 README 把 `text/event-stream` 列为 `itemSchema` 的用途之一（[README#L486-L520](https://github.com/asteasolutions/zod-to-openapi/blob/v9.1.0/README.md#L486-L520)）。
  - zod-openapi 的类型定义和处理逻辑里都有 `itemSchema`（[content.ts#L48-L57](https://github.com/samchungy/zod-openapi/blob/4ae537518a1181cef5031af59c5d3ee7c108cb9b/src/create/content.ts#L48-L57)）。
- **只能用 3.1 的 `schema` 描述「整个流」**：
  - oRPC 会自动生成，事件外壳带 `id` 和 `retry`（[openapi-utils.ts#L56-L95](https://github.com/middleapi/orpc/blob/v1.17.3/packages/openapi/src/openapi-utils.ts#L56-L95)）。oRPC 2.0 的 beta 版改成输出 `openapi: '3.2.0'`，但 SSE 仍然用 `schema`（[beta 源码 openapi-generator-operation.ts#L740-L741](https://github.com/middleapi/orpc/blob/b3adb83fd5b645c9f1671db4cc01ca72abc4f45f/packages/openapi/src/openapi-generator-operation.ts#L740-L741)）。
  - zod-to-openapi、zod-openapi、`@hono/zod-openapi` 输出 3.1 时也是这样，要手写。
- **写不进去**：
  - Fastify 加 Zod 类型提供器：本次实测两种写法都报错。`@fastify/swagger` 9.9.5 的源码里一次也没出现过 `itemSchema`。
  - ts-rest：内容类型和结构都丢了。
  - trpc-to-openapi：订阅直接报错。
  - `@trpc/openapi`：订阅被排除。官方文档写的是 "SSE support is planned"（[openapi.md#L50](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L50)），README 的待办里也列着（[README#L44](https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/packages/openapi/README.md#L44)）。

#### 4. OpenAPI 新版对推送的支持（规范原文）

- **版本**：3.2.0 发布于 2025-09-19（[GitHub release](https://github.com/OAI/OpenAPI-Specification/releases/tag/3.2.0)；规范页 https://spec.openapis.org/oas/v3.2.0.html 抬头写 "Version 3.2.0 19 September 2025"）。3.2.1 发布于 2026-09-10（[GitHub release](https://github.com/OAI/OpenAPI-Specification/releases/tag/3.2.1)），release note 说没有大的改动；3.2.1 在 SSE 这一块只改了官方示例里两处笔误。3.3 没有正式发布，只有一个开发分支 `v3.3-dev`。3.1.x 的三个版本里，`itemSchema`、`text/event-stream`、`jsonl` 这些词一次都没出现过。
- **规范原文要点**（下列锚点在 3.2.0 页面上逐个核对过）：
  - Media Type Object 新增字段 `itemSchema`："A schema describing each item within a sequential media type."（[#media-type-object](https://spec.openapis.org/oas/v3.2.0.html#media-type-object)、[#media-type-item-schema](https://spec.openapis.org/oas/v3.2.0.html#media-type-item-schema)）
  - 「整份内容和流式内容」一节说，`schema` 要套在整份内容上，得把内容全部读进内存，对流式内容是个难题（[#complete-vs-streaming-content](https://spec.openapis.org/oas/v3.2.0.html#complete-vs-streaming-content)）。
  - 「顺序型媒体类型」一节把 `text/event-stream` 和 `application/jsonl`、`application/x-ndjson`、`application/json-seq`、`multipart/mixed` 列在一起（[#sequential-media-types](https://spec.openapis.org/oas/v3.2.0.html#sequential-media-types)）。
  - `itemSchema` 要对流里的每一项单独套用（[#streaming-sequential-media-types](https://spec.openapis.org/oas/v3.2.0.html#streaming-sequential-media-types)）。
  - SSE 专门一节（[#special-considerations-for-server-sent-events](https://spec.openapis.org/oas/v3.2.0.html#special-considerations-for-server-sent-events)）：事件数据要按 `text/event-stream` 规范解析之后再套用 schema；`retry` 当整数，其余字段当字符串；`data` 里装 JSON 时，用 `contentMediaType` 和 `contentSchema` 描述，并提醒 `contentSchema` 默认不会自动校验。规范给的通用事件结构是 `data`、`event`、`id` 为字符串，`retry` 为非负整数。
  - 官方示例在 [#server-sent-event-streams](https://spec.openapis.org/oas/v3.2.0.html#server-sent-event-streams)：`text/event-stream` 下用 `itemSchema`，按 `event` 的取值用 `oneOf` 区分事件类型。
  - OpenAPI 的媒体类型登记表里 SSE 条目的原文："the more common use case is to use the itemSchema field to apply the same schema to each event as it is streamed"（https://spec.openapis.org/registry/media-type/sse.html）。
  - 官方 3.2 JSON Schema 的 media-type 定义里有 `itemSchema`、`itemEncoding`、`prefixEncoding`（[schema 2026-11-12 源文件#L851-L884](https://github.com/OAI/spec.openapis.org/blob/482a23a1512de624822033bf21688a943c6a69ec/oas/3.2/schema/2026-11-12#L851-L884)）。
- **工具对 3.2 和 `itemSchema` 的支持**（版本是 npm `latest`；标「14 天内」的，括号里是今天能装的版本）：

| 工具 | 最新版（日期） | 认 3.2 吗 | 认 `itemSchema` 吗 | 出处 |
|---|---|---|---|---|
| `@redocly/cli`（检查器） | 2.87.0（2026-12-02，14 天内，能装 2.82.0） | 认，2.3.0 起 | 认（3.2 类型定义里有）；没有专门针对 SSE 的检查规则 | [CHANGELOG#L1886-L1890](https://github.com/Redocly/redocly-cli/blob/5deee6a6fbc69141af35d3bfd2c3f0cd83575a66/packages/cli/CHANGELOG.md#L1886-L1890)、[oas3_2.ts#L250-L261](https://github.com/Redocly/redocly-cli/blob/5deee6a6fbc69141af35d3bfd2c3f0cd83575a66/packages/core/src/types/oas3_2.ts#L250-L261) |
| `@apidevtools/swagger-parser`（检查器） | 13.1.0（2026-09-20） | 不认，直接报 "Unsupported OpenAPI version"（本次实测也是这样） | 不适用 | [lib/index.js#L14-L16](https://github.com/APIDevTools/swagger-parser/blob/b86714364809f4806728d80c24771859e3224a4e/lib/index.js#L14-L16)；加 3.2 支持的 [PR #286](https://github.com/APIDevTools/swagger-parser/pull/286) 还没合 |
| Swagger UI（展示） | swagger-ui-dist 5.36.0（2026-11-23，14 天内，能装 5.35.1） | 基本支持，5.32.0 起 | 还没实现 | [v5.32.0 release](https://github.com/swagger-api/swagger-ui/releases/tag/v5.32.0)、[SPEC.md#L79-L80](https://github.com/swagger-api/swagger-ui/blob/d157bfe091710f3a21d4c3be55985293d84b6e57/src/core/plugins/oas3/SPEC.md#L79-L80) |
| Redoc（展示） | 3.3.0（2026-12-02，14 天内，能装 3.2.0） | 认，3.0.0 起 | 认（同时有 `schema` 时先用 `schema`） | [CHANGELOG#L118-L122](https://github.com/Redocly/redoc/blob/0bbf0617684310b268fa6d6f66773e796898a411/CHANGELOG.md#L118-L122)、[register-media-type-content.ts#L26](https://github.com/Redocly/redoc/blob/0bbf0617684310b268fa6d6f66773e796898a411/src/adapters/openapi/register-media-type-content.ts#L26) |
| Scalar API Reference（展示） | `@scalar/api-reference` 1.87.0（2026-12-04，14 天内。按日期算能装 1.83.0，它发布于 2026-11-22T22:48Z，要到 2026-12-06T22:48Z 才满 14×24 小时；在那之前能装的是 1.82.1，2026-11-20 发布） | 认 | 认，会把示例拼成 SSE 帧；但同一条更新记录写着，导入文档时「仍只升级到 3.1」 | [CHANGELOG#L592-L598](https://github.com/scalar/scalar/blob/2ef66ac6a803274ea2e2a5c27d6c2ee85ffe6499/packages/api-reference/CHANGELOG.md#L592-L598)、[#L620](https://github.com/scalar/scalar/blob/2ef66ac6a803274ea2e2a5c27d6c2ee85ffe6499/packages/api-reference/CHANGELOG.md#L620) |
| 生成器 | 见本节第 1 点表格 | 能出 3.2：zod-to-openapi、zod-openapi、`@fastify/swagger`；oRPC 1.x、`@trpc/openapi`、`@hono/zod-openapi` 自带入口都不行 | 能写 `itemSchema`：zod-to-openapi、zod-openapi；`@fastify/swagger` 源码里没有 | 见上 |

### 给别人装和以后升级

#### 1. 要不要构建步骤

- **框架本身**：A、B 两组的包在 npm 上发的都是编译好的 JavaScript，用的人不用编译。例如 Fastify 直接发 CommonJS 源码（[package.json#L5-L6](https://github.com/fastify/fastify/blob/v5.12.8/package.json#L5-L6)）；oRPC 只发 ESM 的 `dist`（[package.json#L19-L21](https://github.com/middleapi/orpc/blob/v1.17.3/packages/server/package.json#L19-L21)）。没有哪个框架要求使用者自己跑编译。
- **项目自己的 TS 代码**：Node 26 默认就能直接跑 `.ts` 文件，方法是把类型标注换成空白（去类型），这项功能已经是稳定版（Stability 2），而且不做类型检查（[typescript.md#L30](https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L30)、[#L79-L83](https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L79-L83)）。限制有这些：
  - 不读 `tsconfig.json`，路径别名（paths）不生效（[#L90-L93](https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L90-L93)）。
  - `import` 必须写全 `.ts` 扩展名（[#L135-L139](https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L135-L139)）。
  - `enum`、带运行代码的 `namespace`、构造函数参数属性、import 别名会报错，装饰器也不支持（[#L145-L179](https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L145-L179)）。Node 26.0.0 删掉了原来能转换这些语法的 `--experimental-transform-types` 开关（[#L4-L7](https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L4-L7)）。
  - 不处理放在 `node_modules` 下面的 TS 文件（[#L219-L223](https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L219-L223)）。
- **本次实测**（Node 26.13.1）：
  - 8 个最小 hello 服务（`node:http`、Fastify、Hono、Express、oRPC、ts-rest + Express 4、`@hono/zod-openapi`、tRPC Standalone）都写成带类型标注的 `server.ts`，直接 `node server.ts` 就能起来，用 curl 请求返回正确，没加任何开关，也没有警告。
  - 把一个「清单包」用软链接放进 `node_modules`（模拟工作区里的本地包），能直接跑；把同样的文件真的拷进 `node_modules`，报 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`。也就是说：清单包留在自己仓库里引用，可以不编译；如果把清单包发到 npm、让别人装，就得发编译好的 JS。后一句是按文档 L219-L223 和这次实测推出来的。
- **生成接口说明书时的额外要求**：`@trpc/openapi` 要装 TypeScript 7.1-beta 或更新（[openapi.md#L25](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L25)）。npm 上 TypeScript 的 `latest` 是 7.0.2，`beta` 是 7.1.0-beta。而且 7.1.0-beta 不满足 `@trpc/server` 的 peer 依赖 `typescript >=5.7.2`，因为预发布版不算在范围内。本次实测，npm 要加 `--legacy-peer-deps` 才装得上。
- **官方部署说明里的构建步骤**：Hono 的 Node 上手文档在「构建与部署」一段里先 `npm run build`，再把 `node_modules` 和 `dist` 拷进镜像（[nodejs.md#L296-L345](https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/getting-started/nodejs.md#L296-L345)）。这是它给的做法，不是硬性要求。

#### 2. 装出来多大、依赖多少

本次实测，每组包装在新的空目录里，`npm install <包> --ignore-scripts`，用 `du -sk node_modules` 量。版本取查询当天的 `latest`。

| 装的东西 | 连带依赖数（锁文件条目） | 磁盘占用 |
|---|---|---|
| fastify 5.12.8 | 48 | 15.1 MB |
| hono 4.13.23 + `@hono/node-server` 2.1.11 | 2 | 4.0 MB |
| express 5.3.0 | 65 | 4.2 MB |
| `@orpc/server` 1.17.3 | 17 | 3.3 MB |
| oRPC 全套（server、contract、openapi、zod 适配）+ zod 4.6.7 | 26 | 12.4 MB |
| `@ts-rest/core` 3.52.1 | 1 | 0.2 MB |
| `@ts-rest/core` + `@ts-rest/express` + express 4.22.3 + zod 3.25.76 | 71 | 9.8 MB |
| hono + `@hono/node-server` + `@hono/zod-openapi` 1.6.4 + zod 4.6.7 | 8 | 14.4 MB |
| `@trpc/server` 11.36.6（自动带上 TypeScript 7.0.2） | 22（Linux 上实际 3 个） | 33.3 MB（去掉 TypeScript 是 2.7 MB） |
| `@trpc/server` + `@trpc/client` + zod 4.6.7 | 24 | 42.7 MB（去掉 TypeScript 是 12.2 MB） |
| zod 4.6.7 单独 | 1 | 8.2 MB |

#### 3. 对 Node 版本的要求和官方支持政策

- **各包的 `engines`**：
  - Fastify：没写。
  - hono：`>=16.9.0`。
  - `@hono/node-server`：`>=20`。
  - Express：`>= 18`。
  - oRPC：没写，文档说 18+。
  - ts-rest：没写。
  - `@hono/zod-openapi`：`>=16.0.0`。
  - tRPC 发布的包：没写。
  - 出处都在 A、B 各小节。
- **Node 26**：2029-04-30 停止支持，前面写过（[schedule.json#L146-L152](https://github.com/nodejs/Release/blob/c3e8696312969c95643cb52f05f124c161db87b2/schedule.json#L146-L152)）。
- **Fastify**：每个大版本至少支持 6 个月；下一个大版本出来后，再给 6 个月安全更新（[LTS.md#L9-L17](https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/LTS.md#L9-L17)）。
- **Express**：每个大版本只支持最新版；5.x 和 4.x 都还在支持期（[support.mdx#L6-L13](https://github.com/expressjs/expressjs.com/blob/32c51f69dd10525e60d606dd0504682a820fd3f2/src/content/pages/en/support.mdx#L6-L13)）。
- **tRPC**：支持 11.x 以上（[SECURITY.md#L3-L8](https://github.com/trpc/trpc/blob/v11.36.6/SECURITY.md#L3-L8)）。
- **oRPC**：只说用最新版（[SECURITY.md#L9](https://github.com/middleapi/orpc/blob/v1.17.3/SECURITY.md#L9)）。
- **Hono**：没查到版本支持政策。
- **ts-rest**：已经声明不再维护。

#### 4. 能不能打成一个可以直接运行的发布包

**(1) 用打包工具打成单个 JS 文件。**

- **官方说明**：Fastify、Express、Hono、oRPC、tRPC 都没查到「打成单个 JS 文件」的官方说明。查过 Fastify 的 `docs/`、tRPC 的 `www/v11/docs`、oRPC 的 `apps/content/docs`，搜 esbuild、bundle、webpack；Hono 官网的 Node 部署文档也看过。
  - Fastify 只在 Serverless 指南里给了一段 Netlify 用的 webpack 配置，用的是把 `node_modules` 排除在外的做法（[Serverless.md#L582-L630](https://github.com/fastify/fastify/blob/v5.12.8/docs/Guides/Serverless.md#L582-L630)）。
  - oRPC 只有「把客户端发到 npm」时用 tsdown 打包的说明（[publish-client-to-npm.md#L19](https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/advanced/publish-client-to-npm.md#L19)）。
- **本次实测方法**：esbuild 0.28.2（2026-08-08 发布），参数 `--bundle --platform=node --target=node26`，分别打 CJS 和 ESM 两种格式，另各打一份 `--minify` 压缩版。打好的文件放进一个**没有 `node_modules`** 的空目录里用 `node` 运行，再用 curl 请求确认返回正确。8 个 hello 服务里，oRPC 一个顺带生成 OpenAPI，`@hono/zod-openapi` 一个顺带出文档。

| hello 服务 | CJS 能跑吗 | ESM 能跑吗 | 单文件大小（未压缩 / 压缩） |
|---|---|---|---|
| `node:http` | 能 | 能 | 316 B / 150 B |
| Fastify 5.12.8 | 能 | 不能，报 `Dynamic require of "..." is not supported`；在文件开头加一行用 `createRequire` 造 `require` 之后能跑（实测） | 1.52 MB / 635 KB |
| Hono 4.13.23 + node-server 2.1.11 | 能 | 能 | 110 KB / 42.8 KB |
| Express 5.3.0 | 能 | 不能，同上 | 1.15 MB / 806 KB |
| oRPC 1.17.3（含 OpenAPI 生成、zod） | 能，还能生成文档 | 能 | 886 KB / 502 KB |
| ts-rest 3.52.1 + Express 4 + Zod 3 | 能 | 不能，同上 | 1.28 MB / 886 KB |
| `@hono/zod-openapi` 1.6.4 + node-server + zod | 能，还能出文档 | 能 | 944 KB / 525 KB |
| tRPC 11.36.6 Standalone + zod | 能 | 能 | 859 KB / 494 KB |

- **本次没测的**：Fastify 的日志库用独立线程输出（transport）的情况、按目录自动加载插件的做法、原生扩展（`.node` 文件）。这些在打成单文件时可能出问题，这是推测，没验证。

**(2) Node 官方的「单个可执行文件」（Single Executable Applications，简称 SEA）。**

- **现状**：稳定等级 1.1，「积极开发中」（[single-executable-applications.md#L21](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L21)）。从 v25.5.0 起可以直接用 `node --build-sea 配置文件` 生成（[#L10-L12](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L10-L12)、[#L102-L131](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L102-L131)）。
- **限制**：
  - 嵌进去的主脚本默认只能加载 Node 内置模块，所以要先把应用打成单个 JS 文件（[#L534-L542](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L534-L542)）。
  - 生成时用的 Node 必须和被注入的 Node 是同一个版本（[#L130-L131](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L130-L131)）。
  - 跨平台生成时不能开代码缓存和启动快照（[#L133-L138](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L133-L138)）。
  - macOS 要签名，Windows 可选签名（[#L69-L80](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L69-L80)）。
  - 官方 CI 只定期测 Windows、arm64 的 macOS 和 Linux；x64 的 macOS 目前不支持，测试里跳过（[#L762-L771](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L762-L771)）。
  - 把资源挂成只读虚拟文件系统是 v26.9.0 才加的，稳定等级 1.0「早期开发」（[#L180-L186](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L180-L186)）。原生扩展不能直接从虚拟文件系统加载（[#L307-L312](https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L307-L312)）。
- **本次实测**（Linux x64，Node 26.13.1）：把上表 8 个 CJS 单文件分别用 `node --build-sea` 做成可执行文件，全部能生成、能运行，curl 返回正确。每个文件 150.7 MB 到 152.3 MB，绝大部分是 Node 本体（本机 node 可执行文件 150.3 MB）。macOS 和 Windows 没测。

#### 5. 升级

- **近 12 个月有没有大版本升级**：A、B 两组里只有 `@hono/node-server` 有。2.0.0 于 2026-04-21 发布，release note 写了两处不兼容：不再支持 Node 18，删掉了 Vercel 适配器（[v2.0.0 release](https://github.com/honojs/node-server/releases/tag/v2.0.0)）。
  - 其余的当前大版本都早于 12 个月：Fastify 5.0.0（2024-09-17）、hono 4.0.0（2024-02-09）、Express 5.0.0（2024-09-10）、oRPC 1.x 第一个正式版 1.0.3（2025-04-15）、tRPC 11.0.0（2025-03-21）、`@hono/zod-openapi` 1.0.0（2025-07-18）、zod 4.0.0（2025-07-09）。日期都来自 npm `time`。
- **已经在路上的大版本**（都是预发布）：
  - Fastify 6.0.0-alpha.6。
  - Hono 5.0.0-rc.1。官方迁移文档写明 v5 只发 ESM，在 Node 上要 22.12 或更新，各运行环境的适配器拆成了单独的包（[migrating-to-v5.md#L11-L15](https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/guides/migrating-to-v5.md#L11-L15)）。
  - oRPC 2.0.0-beta.55。v1.17.3 的文档里没查到 v1 升 v2 的迁移指南，`docs/migrations` 下只有从 tRPC 迁过来的 `from-trpc.md`。
  - tRPC 和 Express 在 npm 上没有下一个大版本的预发布。
- **官方迁移指南**：
  - Fastify v4→v5：[Migration-Guide-V5.md](https://github.com/fastify/fastify/blob/v5.12.8/docs/Guides/Migration-Guide-V5.md)
  - Express 4→5：https://expressjs.com/en/guide/migrating-5.html（[源文件](https://github.com/expressjs/expressjs.com/blob/32c51f69dd10525e60d606dd0504682a820fd3f2/src/content/pages/en/guide/migrating-5.mdx)）
  - Hono v4→v5：[migrating-to-v5.md](https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/guides/migrating-to-v5.md)；更早的版本见 [MIGRATION.md](https://github.com/honojs/hono/blob/v4.13.23/docs/MIGRATION.md)
  - tRPC v10→v11：[migrate-from-v10-to-v11.md](https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/migrate-from-v10-to-v11.md)
- **发版频率**：近 12 个月正式版个数，tRPC 80、Hono 71、oRPC 51、Fastify 26、`@hono/zod-openapi` 17、Express 3、ts-rest 0。在 pnpm 的 14 天规定下，今天 tRPC、oRPC、hono、`@hono/zod-openapi` 的 `latest` 都还装不上，能装的版本见总表。

### 规范里的事实（SSE / EventSource）

出处是 WHATWG HTML 规范第 9.2 节 Server-sent events（https://html.spec.whatwg.org/multipage/server-sent-events.html），页面写的是 "Last Updated 5 December 2026"。

- **浏览器的 `EventSource` 不能自定义请求头**：构造函数只收一个 URL 和一个可选的 `EventSourceInit`，而 `EventSourceInit` 里只有一个字段 `withCredentials`，默认 `false`（[#the-eventsource-interface](https://html.spec.whatwg.org/multipage/server-sent-events.html#the-eventsource-interface)、[#eventsourceinit](https://html.spec.whatwg.org/multipage/server-sent-events.html#eventsourceinit)）。所以凭证只能靠下面几种办法：
  - cookie：同源时会带上；跨域时要把 `withCredentials` 设为 `true`（[#dom-eventsourceinit-withcredentials](https://html.spec.whatwg.org/multipage/server-sent-events.html#dom-eventsourceinit-withcredentials)）。
  - 放在 URL 里。
  - 不用浏览器自带的 `EventSource`，改用别的实现。tRPC 文档里就是这么建议的（见 B4）。
- **Last-Event-ID 怎么带**：
  - 服务器在事件里写 `id:` 字段，浏览器会把它记成这个 `EventSource` 对象的「最后事件 ID」（[#concept-event-stream-last-event-id](https://html.spec.whatwg.org/multipage/server-sent-events.html#concept-event-stream-last-event-id)）。
  - 重连时，如果这个值不为空，浏览器把它放进 `Last-Event-ID` 请求头发给服务器。原文："If the EventSource object's last event ID string is not the empty string: ... Set (`Last-Event-ID`, lastEventIDValue) in request's header list."（[#reestablish-the-connection](https://html.spec.whatwg.org/multipage/server-sent-events.html#reestablish-the-connection)）
  - 9.2.4 节专门定义了这个请求头（[#last-event-id](https://html.spec.whatwg.org/multipage/server-sent-events.html#last-event-id)）。
- **最后事件 ID 只存在于这一个 `EventSource` 对象里**：新建对象时它是空字符串（见 [#the-eventsource-interface](https://html.spec.whatwg.org/multipage/server-sent-events.html#the-eventsource-interface) 下面「每个 EventSource 对象带有……a last event ID string」那段）。所以浏览器自动重连会带上它；但页面刷新、或者程序自己新建连接时，要由应用自己把序号传给服务器，比如放在 URL 里。后面这句是按规范推出来的。
- **重连规则**：浏览器请求时可以带 `Accept: text/event-stream`，缓存模式设为 `no-store`；响应正常结束后浏览器会自动重连；连接被判定失败（"fail the connection"）后不再重连（[#sse-processing-model](https://html.spec.whatwg.org/multipage/server-sent-events.html#sse-processing-model)）。
- **媒体类型**：事件流的 MIME 类型是 `text/event-stream`（[#parsing-an-event-stream](https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream)）。

### 取舍

只列事实层面的此长彼短，不做推荐。

**维护和版本**

- ts-rest 已存档，官方声明不再发版、不修安全问题；其余七个对象近 12 个月都在发版。
- tRPC（80 个正式版）、Hono（71）、oRPC（51）发版很勤，今天它们的 `latest` 在 pnpm 的 14 天规定下都还装不上。Express（3）、Fastify（26）的 `latest` 今天能装。
- Fastify 和 Express 有写成文字的版本支持政策；tRPC 只在 SECURITY.md 里写了支持哪个大版本；oRPC 只说用最新版；Hono 没查到政策。

**Node 26**

- 官方 CI 里测了 Node 26 的：Fastify、Express、`@hono/node-server`。
- 没测的：hono 核心（测到 24）、oRPC（只测 22）、`@hono/zod-openapi`（22.18.0）、tRPC（24.22.2）、ts-rest（20，已存档）。

**Zod 4**

- oRPC、tRPC、`@hono/zod-openapi` 直接支持 Zod 4。
- Fastify 要靠官方插件 `@fastify/type-provider-zod`，要求 Zod ≥ 4.2。
- ts-rest 稳定版只认 Zod 3。
- Express 和 `node:http` 不带校验层。
- oRPC 和 tRPC 还支持 Standard Schema，换校验库不用换接口层。

**推送和补发**

- oRPC、tRPC、Hono 自带 SSE。Fastify 要装官方插件 `@fastify/sse`（0.x）。Express、`node:http` 要自己写。ts-rest 没查到。
- 断线补发：
  - oRPC 在处理函数里直接给 `lastEventId`；按 id 补发有现成的 Publisher，但在实验包里，默认不开，内存版重启就没了。
  - tRPC 用 `tracked(id)` 让客户端自动带回 id，取漏掉的事件要自己写。
  - `@fastify/sse` 给了 Last-Event-ID 和补发钩子，历史要自己存。
  - Hono、Express、`node:http` 全部自己写。
- 浏览器自带的 `EventSource` 不能加请求头，这是规范层面的事实，跟选哪个框架无关。tRPC 文档给了改用第三方实现的办法；其余方案文档里没写凭证怎么带（推测要自己处理）。

**清单能否单独成包**

- oRPC（`@orpc/contract`）和 ts-rest 都是清单先行，清单可以单独成包。
- `@hono/zod-openapi` 的路由定义能单独放，但带类型的客户端要用后台 app 的类型。
- tRPC 是后台代码即清单，客户端从后台代码拿类型。
- 清单包如果写成 TS 又要发到 npm 让别人装，Node 26 不会去类型跑 `node_modules` 里的 TS，需要发编译后的 JS；在自己仓库里用软链接引用则不用编译（本次实测）。

**组合**

- oRPC 能挂到 A 组全部四个框架上。
- tRPC 能挂 `node:http`、Express、Fastify，Hono 走 fetch 或 `@hono/trpc-server`。
- `@hono/zod-openapi` 只能配 Hono。
- ts-rest 只声明支持 Express 4 和 Fastify 4。
- Express、`node:http`、Hono 都能配不挑框架的第三方 OpenAPI 生成器（zod-to-openapi、zod-openapi）。

**OpenAPI 接口说明书**

- 自带或有官方插件的：oRPC（3.1.1）、`@hono/zod-openapi`（3.0 / 3.1）、Fastify 的 `@fastify/swagger`（3.0 / 3.1 / 3.2）、ts-rest（3.0，只认 Zod 3）。
- tRPC 官方的还是 alpha，路径用过程名，不是 REST 风格。
- 能写出 3.2 `itemSchema` 来描述推送的只有两个第三方库：zod-to-openapi、zod-openapi。`@hono/zod-openapi` 可以借它的底层库做到。
- 本次实测，过了两个校验器、错误格式和鉴权也都写进去了的：zod-to-openapi、zod-openapi、`@hono/zod-openapi`、oRPC（错误用的是它自己的外壳）、Fastify（但 SSE 接口写不进去）。
- ts-rest 递归类型变成空、推送响应丢了内容；`@trpc/openapi` 遇到递归类型崩溃、没通过 swagger-parser；trpc-to-openapi 的 3.2 输出有结构错误。
- 3.2 文档的生态：Redocly、Redoc、Scalar 认 `itemSchema`；Swagger UI 还没实现 `itemSchema`；swagger-parser 不认 3.2。

**命令行工具**

- 只有 oRPC 和 tRPC 有现成的、从清单生成命令行工具的方案，都是第三方的 trpc-cli，而且 README 讲的是在命令行进程里直接跑路由，没写怎么连已在运行的后台。
- 其余方案要么走 OpenAPI 加通用命令行工具（第三方，例如 restish v2.3.0，2026-06-30 发布，Go 写的，MIT，能读 OpenAPI 生成命令，[README#L73](https://github.com/rest-sh/restish/blob/v2.3.0/README.md#L73)），要么自己写。

**给别人装**

- 依赖最少：`node:http`（0）、Hono + node-server（2）、`@ts-rest/core`（1）。
- 最多：Express（65）、Fastify（48）、ts-rest 的 Express 适配包（70）。
- 磁盘占用：Hono + node-server 4.0 MB，Express 4.2 MB，Fastify 15.1 MB。加上 zod 的接口层组合在 12.4 MB 到 14.4 MB 之间。tRPC 因为自动带上 TypeScript，有 42.7 MB，去掉 TypeScript 是 12.2 MB。
- 打成单个 JS 文件，8 种组合用 CJS 格式都能跑。用 ESM 格式时，Fastify、Express 和 ts-rest + Express 4 要在文件开头补一行 `createRequire`；Hono、oRPC、tRPC、`@hono/zod-openapi` 不用补。压缩后最小的是 Hono（42.8 KB），最大的是 ts-rest + Express 4（886 KB）。
- Node 官方单个可执行文件 8 种都能做出来，每个约 151 MB（本次实测，只在 Linux x64 上测）；这个功能本身还在「积极开发中」，macOS 要签名，x64 的 macOS 不在官方测试范围内。

**升级**

- 近 12 个月只有 `@hono/node-server` 出过大版本（2.0，不再支持 Node 18）。
- 在路上的有 Fastify 6（alpha）、Hono 5（RC，只发 ESM、Node ≥ 22.12）、oRPC 2（beta，没查到迁移指南）。

### 第一部分出处

正文里每条都就地注明了出处，这里按类别汇总。GitHub 源码链接都钉在发布 tag 或 commit 上。

**npm 仓库数据**（`npm view <包> dist-tags time dependencies peerDependencies license engines --json`，查询日期 2026-12-06）

- https://www.npmjs.com/package/fastify
- https://www.npmjs.com/package/hono
- https://www.npmjs.com/package/@hono/node-server
- https://www.npmjs.com/package/express
- https://www.npmjs.com/package/@orpc/server
- https://www.npmjs.com/package/@orpc/contract
- https://www.npmjs.com/package/@orpc/openapi
- https://www.npmjs.com/package/@orpc/zod
- https://www.npmjs.com/package/@ts-rest/core
- https://www.npmjs.com/package/@ts-rest/open-api
- https://www.npmjs.com/package/@hono/zod-openapi
- https://www.npmjs.com/package/@trpc/server
- https://www.npmjs.com/package/@trpc/openapi
- https://www.npmjs.com/package/zod
- https://www.npmjs.com/package/@fastify/sse
- https://www.npmjs.com/package/@fastify/swagger
- https://www.npmjs.com/package/@fastify/type-provider-zod
- https://www.npmjs.com/package/@hono/zod-validator
- https://www.npmjs.com/package/@hono/standard-validator
- https://www.npmjs.com/package/@hono/trpc-server
- https://www.npmjs.com/package/@asteasolutions/zod-to-openapi
- https://www.npmjs.com/package/zod-openapi
- https://www.npmjs.com/package/trpc-to-openapi
- https://www.npmjs.com/package/@anatine/zod-openapi
- https://www.npmjs.com/package/trpc-cli
- https://www.npmjs.com/package/@redocly/cli
- https://www.npmjs.com/package/@apidevtools/swagger-parser
- https://www.npmjs.com/package/typescript
- https://www.npmjs.com/package/esbuild
- Node 发布索引：https://nodejs.org/dist/index.json

**规范原文**

- https://github.com/OAI/OpenAPI-Specification/releases/tag/3.2.0
- https://github.com/OAI/OpenAPI-Specification/releases/tag/3.2.1
- https://github.com/OAI/spec.openapis.org/blob/482a23a1512de624822033bf21688a943c6a69ec/oas/3.2/schema/2026-11-12#L851-L884
- https://html.spec.whatwg.org/multipage/server-sent-events.html
- https://html.spec.whatwg.org/multipage/server-sent-events.html#concept-event-stream-last-event-id
- https://html.spec.whatwg.org/multipage/server-sent-events.html#dom-eventsourceinit-withcredentials
- https://html.spec.whatwg.org/multipage/server-sent-events.html#eventsourceinit
- https://html.spec.whatwg.org/multipage/server-sent-events.html#last-event-id
- https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream
- https://html.spec.whatwg.org/multipage/server-sent-events.html#reestablish-the-connection
- https://html.spec.whatwg.org/multipage/server-sent-events.html#sse-processing-model
- https://html.spec.whatwg.org/multipage/server-sent-events.html#the-eventsource-interface
- https://spec.openapis.org/oas/v3.2.0.html
- https://spec.openapis.org/oas/v3.2.0.html#complete-vs-streaming-content
- https://spec.openapis.org/oas/v3.2.0.html#media-type-item-schema
- https://spec.openapis.org/oas/v3.2.0.html#media-type-object
- https://spec.openapis.org/oas/v3.2.0.html#sequential-media-types
- https://spec.openapis.org/oas/v3.2.0.html#server-sent-event-streams
- https://spec.openapis.org/oas/v3.2.0.html#special-considerations-for-server-sent-events
- https://spec.openapis.org/oas/v3.2.0.html#streaming-sequential-media-types
- https://spec.openapis.org/registry/media-type/sse.html

**Node.js 官方**

- https://github.com/nodejs/node/blob/v26.13.1/doc/api/globals.md#L511-L522
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/http.md
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L102-L131
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L10-L12
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L130-L131
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L133-L138
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L180-L186
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L21
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L307-L312
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L534-L542
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L69-L80
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/single-executable-applications.md#L762-L771
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L135-L139
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L145-L179
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L219-L223
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L30
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L4-L7
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L79-L83
- https://github.com/nodejs/node/blob/v26.13.1/doc/api/typescript.md#L90-L93
- https://github.com/nodejs/node/blob/v26.13.1/LICENSE
- https://github.com/nodejs/Release/blob/c3e8696312969c95643cb52f05f124c161db87b2/schedule.json#L146-L152

**Fastify（含官方插件）**

- https://github.com/fastify/fastify/blob/v5.12.8/docs/Guides/Ecosystem.md#L120-L121
- https://github.com/fastify/fastify/blob/v5.12.8/docs/Guides/Ecosystem.md#L124-L126
- https://github.com/fastify/fastify/blob/v5.12.8/docs/Guides/Migration-Guide-V5.md
- https://github.com/fastify/fastify/blob/v5.12.8/docs/Guides/Serverless.md#L582-L630
- https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/Hooks.md#L543
- https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/LTS.md#L63
- https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/LTS.md#L9-L17
- https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/Type-Providers.md#L113-L124
- https://github.com/fastify/fastify/blob/v5.12.8/docs/Reference/Type-Providers.md#L26
- https://github.com/fastify/fastify/blob/v5.12.8/.github/workflows/ci.yml#L65-L66
- https://github.com/fastify/fastify/blob/v5.12.8/.github/workflows/integration.yml#L28
- https://github.com/fastify/fastify/blob/v5.12.8/.github/workflows/package-manager-ci.yml#L20
- https://github.com/fastify/fastify/blob/v5.12.8/package.json
- https://github.com/fastify/fastify/blob/v5.12.8/package.json#L5-L6
- https://github.com/fastify/fastify-swagger/blob/v9.9.5/README.md#L202-L206
- https://github.com/fastify/fastify-type-provider-zod/blob/v1.0.4/README.md#L207
- https://github.com/fastify/fastify-type-provider-zod/blob/v1.0.4/README.md#L310
- https://github.com/fastify/sse/blob/v0.6.2/README.md#L13
- https://github.com/fastify/sse/blob/v0.6.2/README.md#L221-L248
- https://github.com/fastify/sse/blob/v0.6.2/README.md#L254

**Hono（含 node-server、middleware、官网）**

- https://github.com/honojs/hono/blob/v4.13.23/docs/MIGRATION.md
- https://github.com/honojs/hono/blob/v4.13.23/.github/workflows/ci.yml#L163-L168
- https://github.com/honojs/hono/blob/v4.13.23/.github/workflows/ci.yml#L181-L185
- https://github.com/honojs/hono/blob/v4.13.23/package.json#L711-L713
- https://github.com/honojs/hono/blob/v4.13.23/src/helper/streaming/sse.ts#L6-L11
- https://github.com/honojs/hono/blob/v4.13.23/src/helper/streaming/sse.ts#L94
- https://github.com/honojs/hono/blob/v4.13.23/src/utils/headers.ts#L139
- https://github.com/honojs/hono/blob/v4.13.23/.tool-versions#L1
- https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/.github/workflows/ci.yml#L81-L83
- https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/package.json#L42-L45
- https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/package.json#L59-L61
- https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/README.md#L381-L400
- https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/README.md#L64-L105
- https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/packages/zod-openapi/src/index.ts#L682-L730
- https://github.com/honojs/middleware/blob/49b931c7f143e24c5879ae9ab8cf8f613999d0fc/.tool-versions#L4
- https://github.com/honojs/node-server/blob/v2.1.11/.github/workflows/ci.yml#L17
- https://github.com/honojs/node-server/blob/v2.1.11/package.json#L107-L109
- https://github.com/honojs/node-server/blob/v2.1.11/package.json#L125-L127
- https://github.com/honojs/node-server/releases/tag/v2.0.0
- https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/getting-started/nodejs.md#L296-L345
- https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/guides/migrating-to-v5.md
- https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/guides/migrating-to-v5.md#L11-L15
- https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/guides/rpc.md#L3-L7
- https://github.com/honojs/website/blob/681776c93263b130189e561ce19fdec69360d63a/docs/helpers/streaming.md#L63-L84

**Express**

- https://expressjs.com/en/guide/migrating-5.html
- https://expressjs.com/en/support/
- https://github.com/expressjs/express/blob/v5.3.0/.github/workflows/ci.yml#L48-L49
- https://github.com/expressjs/express/blob/v5.3.0/package.json#L82-L84
- https://github.com/expressjs/expressjs.com/blob/32c51f69dd10525e60d606dd0504682a820fd3f2/src/content/pages/en/guide/migrating-5.mdx
- https://github.com/expressjs/expressjs.com/blob/32c51f69dd10525e60d606dd0504682a820fd3f2/src/content/pages/en/support.mdx#L6-L13

**oRPC**

- https://github.com/middleapi/orpc/blob/b3adb83fd5b645c9f1671db4cc01ca72abc4f45f/packages/openapi/src/openapi-generator-operation.ts#L740-L741
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/express.md
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/express.md#L10-L19
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/fastify.md
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/hono.md
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/http.md#L15
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/adapters/http.md#L15-L16
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/advanced/publish-client-to-npm.md#L19
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/contract-first/define-contract.md#L6-L10
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/contract-first/implement-contract.md#L36-L45
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/contract-first/router-to-contract.md#L20-L22
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/contract-first/router-to-contract.md#L8
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/ecosystem.md#L44
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/event-iterator.md#L45-L61
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/event-iterator.md#L6-L8
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/getting-started.md#L16
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/helpers/publisher.md#L126
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/helpers/publisher.md#L151-L177
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/helpers/publisher.md#L39
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/helpers/publisher.md#L74-L97
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/openapi/openapi-specification.md#L72-L86
- https://github.com/middleapi/orpc/blob/v1.17.3/apps/content/docs/procedure.md#L40
- https://github.com/middleapi/orpc/blob/v1.17.3/.github/workflows/ci.yaml#L42-L44
- https://github.com/middleapi/orpc/blob/v1.17.3/packages/openapi/src/openapi-generator.ts#L117
- https://github.com/middleapi/orpc/blob/v1.17.3/packages/openapi/src/openapi-utils.ts#L56-L95
- https://github.com/middleapi/orpc/blob/v1.17.3/packages/server/package.json#L19-L21
- https://github.com/middleapi/orpc/blob/v1.17.3/packages/zod/package.json#L42-L45
- https://github.com/middleapi/orpc/blob/v1.17.3/SECURITY.md#L9

**ts-rest**

- https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/.changeset/odd-papayas-happen.md
- https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/docs/content/docs/index.mdx#L24-L31
- https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/README.md#L3-L11
- https://github.com/ts-rest/ts-rest/blob/v3.52.1/.github/workflows/build-test.yml#L27
- https://github.com/ts-rest/ts-rest/blob/v3.52.1/libs/ts-rest/core/package.json#L21-L24
- https://github.com/ts-rest/ts-rest/blob/v3.52.1/libs/ts-rest/express/package.json#L10-L12
- https://github.com/ts-rest/ts-rest/blob/v3.52.1/libs/ts-rest/fastify/package.json#L10-L12
- https://github.com/ts-rest/ts-rest/blob/v3.52.1/libs/ts-rest/open-api/package.json#L10-L11
- https://github.com/ts-rest/ts-rest/pull/878

**tRPC**

- https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/packages/openapi/README.md#L44
- https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/packages/openapi/src/generate.ts#L1945-L1946
- https://github.com/trpc/trpc/blob/v11.36.6/.github/setup/action.yml#L12-L14
- https://github.com/trpc/trpc/blob/v11.36.6/.nvmrc#L1
- https://github.com/trpc/trpc/blob/v11.36.6/package.json#L5-L8
- https://github.com/trpc/trpc/blob/v11.36.6/packages/server/package.json#L238-L240
- https://github.com/trpc/trpc/blob/v11.36.6/SECURITY.md#L3-L8
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/client/links/httpSubscriptionLink.md#L104-L108
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/client/links/httpSubscriptionLink.md#L164-L169
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/client/links/httpSubscriptionLink.md#L249-L251
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/client/links/httpSubscriptionLink.md#L69-L79
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/community/awesome-trpc.md#L23
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/concepts.md#L25
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/faq.md#L56-L58
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/migrate-from-v10-to-v11.md
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L23
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L25
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L3-L4
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L50
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/openapi.md#L86
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/adapters.md#L10-L21
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/adapters.md#L16
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/adapters.md#L17
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/adapters/standalone.md#L26
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/routers.md#L59
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/subscriptions.md#L271-L310
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/subscriptions.md#L36-L45
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/subscriptions.md#L86-L92
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/validators.md#L188-L192
- https://github.com/trpc/trpc/blob/v11.36.6/www/v11/docs/server/validators.md#L21

**Zod**

- https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L122-L125
- https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L140-L151
- https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L155-L164
- https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L166-L203
- https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L226-L255
- https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L39-L58
- https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/json-schema.mdx#L60-L72
- https://github.com/colinhacks/zod/blob/v4.6.7/packages/docs/content/library-authors.mdx#L21
- https://zod.dev/json-schema

**第三方 OpenAPI 生成器和命令行工具**

- https://github.com/asteasolutions/zod-to-openapi/blob/v9.1.0/README.md#L254
- https://github.com/asteasolutions/zod-to-openapi/blob/v9.1.0/README.md#L486-L520
- https://github.com/asteasolutions/zod-to-openapi/blob/v9.1.0/README.md#L490
- https://github.com/mcampa/trpc-to-openapi/blob/80fed2be4720bb00a985cb19efbfa71fa6cd3187/src/generator/index.ts#L89
- https://github.com/mcampa/trpc-to-openapi/blob/80fed2be4720bb00a985cb19efbfa71fa6cd3187/src/generator/paths.ts#L50-L54
- https://github.com/mmkal/trpc-cli/blob/9fe8aef8858e45e9cb17cf86574327336876d340/package.json#L51
- https://github.com/mmkal/trpc-cli/blob/9fe8aef8858e45e9cb17cf86574327336876d340/README.md#L1298
- https://github.com/mmkal/trpc-cli/blob/9fe8aef8858e45e9cb17cf86574327336876d340/README.md#L505
- https://github.com/mmkal/trpc-cli/blob/9fe8aef8858e45e9cb17cf86574327336876d340/README.md#L73
- https://github.com/rest-sh/restish/blob/v2.3.0/README.md#L73
- https://github.com/samchungy/zod-openapi/blob/4ae537518a1181cef5031af59c5d3ee7c108cb9b/CHANGELOG.md#L25-L35
- https://github.com/samchungy/zod-openapi/blob/4ae537518a1181cef5031af59c5d3ee7c108cb9b/README.md#L941-L946
- https://github.com/samchungy/zod-openapi/blob/4ae537518a1181cef5031af59c5d3ee7c108cb9b/src/create/content.ts#L48-L57
- https://github.com/samchungy/zod-openapi/blob/4ae537518a1181cef5031af59c5d3ee7c108cb9b/src/openapi.ts#L1-L9

**OpenAPI 检查器和展示工具**

- https://github.com/APIDevTools/swagger-parser/blob/b86714364809f4806728d80c24771859e3224a4e/lib/index.js#L14-L16
- https://github.com/APIDevTools/swagger-parser/pull/286
- https://github.com/Redocly/redoc/blob/0bbf0617684310b268fa6d6f66773e796898a411/CHANGELOG.md#L118-L122
- https://github.com/Redocly/redoc/blob/0bbf0617684310b268fa6d6f66773e796898a411/src/adapters/openapi/register-media-type-content.ts#L26
- https://github.com/Redocly/redocly-cli/blob/5deee6a6fbc69141af35d3bfd2c3f0cd83575a66/packages/cli/CHANGELOG.md#L1886-L1890
- https://github.com/Redocly/redocly-cli/blob/5deee6a6fbc69141af35d3bfd2c3f0cd83575a66/packages/core/src/types/oas3_2.ts#L250-L261
- https://github.com/scalar/scalar/blob/2ef66ac6a803274ea2e2a5c27d6c2ee85ffe6499/packages/api-reference/CHANGELOG.md#L592-L598
- https://github.com/scalar/scalar/blob/2ef66ac6a803274ea2e2a5c27d6c2ee85ffe6499/packages/api-reference/CHANGELOG.md#L620
- https://github.com/swagger-api/swagger-ui/blob/d157bfe091710f3a21d4c3be55985293d84b6e57/src/core/plugins/oas3/SPEC.md#L79-L80
- https://github.com/swagger-api/swagger-ui/releases/tag/v5.32.0

## 二、看板界面框架

查询日期 2026-12-06。第二、三部分只列事实和此长彼短，不推荐、不下结论。

几条通用说明：

- 「14 天内」指版本发布时间晚于 2026-11-22（UTC，按 pnpm `minimumReleaseAge: 20160` 分钟往前推）。这样的版本在项目现有 pnpm 设置下今天装不上，表里同时写出今天能装的上一版。
- 版本和日期都取自 npm 注册表（`npm view <包> dist-tags time --json`），并对照了官方 GitHub Releases。日期一律是 UTC。
- 「本次实测」都是在一台 Linux x64 机器上做的：Node 26.13.1、pnpm 12.23.0。做法写在「最小应用实测」一节。
- KB 指 1000 字节，和 Vite 构建输出用的单位一致；MiB 指 1024×1024 字节，用于 `du -sk` 的结果。
- 前提：每个人在自己机器上装一套，看板由本机后台提供。

### 总表

| 框架 | 最新稳定版 | 发布日期 | 14 天内？（今天能装的版本） | 近 12 个月版本数（稳定 / 全部） | 最小应用 JS gzip（实测） | 最小应用 dist 总大小（实测） | 要不要构建 | 做成可加到主屏幕的网页应用 | 聊天式虚拟滚动现成库 | AI 评测数据 |
|---|---|---|---|---|---|---|---|---|---|---|
| 不用框架（原生 TS + DOM） | — | — | — | — | 2.0 KB | 45.4 KB | 源码是 TS 就要转成 JS（浏览器不能直接跑 TS） | vite-plugin-pwa 的通用写法（文档说插件和框架无关） | @tanstack/virtual-core（有 `anchorTo:'end'`、`followOnAppend`） | 有（三篇论文含原生 HTML/JS；另有一项第三方实验） |
| React | 19.3.1 | 2026-10-14 | 否（19.3.1） | 26 / 406 | 68.4 KB | 267.5 KB | JSX 要编译；可以用 `createElement` 不写 JSX，但 npm 包只有 CommonJS | vite-plugin-pwa 有 React 专页 | @tanstack/react-virtual、react-virtuoso、virtua（都免费）；@virtuoso.dev/message-list（收费） | 有（Web-Bench、DesignBench、WebCompass 等） |
| Preact | 11.3.0 | 2026-12-05 | 是（11.2.0） | 22 / 27 | 7.3 KB | 59.0 KB | 官方有「不经构建」文档（htm + import map） | vite-plugin-pwa 有 Preact 专页 | 没查到 Preact 专用的 | 没查到 |
| Vue 3 | 3.5.47 | 2026-12-03 | 是（3.5.46） | 22 / 58 | 25.7 KB | 107.4 KB | `.vue` 单文件组件要编译；官方有浏览器版（不能用单文件组件） | vite-plugin-pwa 有 Vue 专页 | @tanstack/vue-virtual、virtua、vue-virtual-scroller | 有（Web-Bench、DesignBench、WebCompass） |
| Svelte 5 | 5.60.2 | 2026-12-04 | 是（5.59.1） | 81 / 81 | 15.9 KB | 81.9 KB | 必须编译 | vite-plugin-pwa 有 Svelte 专页（SvelteKit 自带 service worker 支持） | virtua、@tanstack/svelte-virtual（Svelte 5 支持的 issue 未关）、@humanspeak/svelte-virtual-chat | 有（只有 Web-Bench） |
| SolidJS | 2.0.5（2.0.0 发于 2026-11-17） | 2026-12-06 | 是（2.0.3；1.x 线 1.9.20） | 16 / 81 | Solid 2：13.4 KB；Solid 1：5.9 KB | Solid 2：74.8 KB；Solid 1：56.4 KB | JSX 要编译；官方 `@solidjs/html` 可以不编译 | vite-plugin-pwa 有 SolidJS 专页（没写是 1.x 还是 2.x） | virtua（0.56 起只支持 Solid 2）、@solid-primitives/virtual（只支持 Solid 2）、@tanstack/solid-virtual（peer 仍是 Solid 1） | 没查到论文；第三方实验测过 SolidStart |
| Lit | 3.3.3 | 2026-05-14 | 否（3.3.3） | 2 / 2 | 9.1 KB | 64.1 KB | 官方有单文件 bundle 可以直接用；npm 包要解析裸模块名 | vite-plugin-pwa 的通用写法（文档没提 Lit） | @tanstack/lit-virtual、@lit-labs/virtualizer（实验性的 Labs 包） | 没查到论文；第三方实验测过 Gracile+Lit |

各列怎么查的：

- **版本和日期**：npm 的 `dist-tags.latest` 和 `time`，对照 GitHub Releases：
  - [facebook/react](https://github.com/facebook/react/releases)
  - [preactjs/preact](https://github.com/preactjs/preact/releases)
  - [vuejs/core](https://github.com/vuejs/core/releases)
  - [sveltejs/svelte](https://github.com/sveltejs/svelte/releases)
  - [solidjs/solid](https://github.com/solidjs/solid/releases)
  - [lit/lit](https://github.com/lit/lit/releases)
  - React 和 Solid 各有一个配套包（react-dom 19.3.1、@solidjs/web 2.0.5），版本和日期与主包相同。
- **近 12 个月版本数**：从 npm `time` 里数 2025-12-06 到 2026-12-06 发布的版本。「稳定」指不带 `-` 后缀的版本，「全部」含 canary、rc、beta 等预发布。
  - React 的稳定版数含 19.0.x、19.1.x、19.2.x 的回补版本。
  - React 的全部版本数主要是每天发的 canary 和 experimental 版本。
- **JS gzip、dist 大小**：本次实测，见下文「最小应用实测」。
  - 数字取自「14 天规定下」那一组。Solid 有 Solid 1、Solid 2 两组。
  - 各模板自带的示例页面不一样，所以这些数字是「官方最小模板」的大小，不是纯框架运行时的大小。
- **要不要构建、PWA 做法**：引官方文档，见各小节。
- **虚拟滚动**：见「聊天式长列表能用的库」。
- **AI 评测数据**：见「AI 写哪种更顺：公开数据」。

### 最小应用实测（本次实测）

做法：

- **建项目**：在一个新建空目录里，对七个官方模板 `vanilla-ts react-ts preact-ts vue-ts svelte-ts solid-ts lit-ts` 各跑一次 `pnpm dlx create-vite@9.3.4 <名> --template <模板> --no-interactive --no-immediate`，生成后不改动。
- **装依赖**：`pnpm install --config.minimumReleaseAge=20160`，和项目一样执行 14 天规定。
- **构建**：只跑 `vite build`。模板 build 脚本里的 `tsc`、`vue-tsc` 检查没跑。
- **JS 和 CSS 大小**：原始大小用 `wc -c`，gzip 大小用 `gzip -9 -c 文件 | wc -c`。
- **dist 总大小**：dist 里所有文件的字节数相加。
- **node_modules 大小**：`du -sk`。pnpm 是从全局仓库硬链接文件过来的，`du` 数的是这些文件本身的大小，实际新增的磁盘占用可能更小。
- **包数**：数 `node_modules/.pnpm` 下面的目录。
- **Solid 2**：create-vite 9.3.4 的 solid-ts 模板还是 Solid 1。所以另用 create-vite 9.4.0 的 solid-ts 模板（Solid 2）做了一次，唯一的改动是把 `vite` 的范围从 `^8.4.0` 改成 `^8.3.6`，原因见下一条。
- **为什么不直接用 create-vite 9.4.0**：create-vite 9.4.0（2026-11-26）的所有模板都要求 `vite ^8.4.0`。本次实测在 14 天规定下装它，pnpm 报 `ERR_PNPM_NO_MATURE_MATCHING_VERSION`，原因是 vite@8.4.0 发布于 2026-11-26，在 14 天以内。出处：[template-vanilla-ts/package.json@create-vite@9.4.0 第 13 行](https://github.com/vitejs/vite/blob/create-vite@9.4.0/packages/create-vite/template-vanilla-ts/package.json#L13)。
- **对照组**：另用 create-vite 9.4.0 的模板、不限 14 天，装最新版做了一组对照。结果附在表后。

14 天规定下的结果（Vite 8.3.8，底下的打包器是 rolldown 1.2.19）：

| 模板 | 实际装上的框架和插件版本 | JS 原始 | JS gzip | CSS 原始 / gzip | dist 总大小（其中模板示例图片） | node_modules（du） | 包数 |
|---|---|---|---|---|---|---|---|
| vanilla-ts | TypeScript 7.0.2 | 4,496 B | 2,000 B | 4,104 / 1,483 B | 45,378 B（36,319 B） | 67,140 KiB ≈ 65.6 MiB | 17 |
| react-ts | react / react-dom 19.3.1、@vitejs/plugin-react 6.3.0、oxlint 1.94.0 | 222,447 B | 68,374 B | 4,105 / 1,489 B | 267,455 B（40,445 B） | 98,888 KiB ≈ 96.6 MiB | 28 |
| preact-ts | preact 11.2.0、@preact/preset-vite 2.10.6 | 17,970 B | 7,348 B | 4,283 / 1,497 B | 59,030 B（36,319 B） | 93,924 KiB ≈ 91.7 MiB | 92 |
| vue-ts | vue 3.5.46、@vitejs/plugin-vue 6.0.11、vue-tsc、TypeScript 6.0.3 | 66,548 B | 25,722 B | 4,104 / 1,483 B | 107,426 B（36,319 B） | 85,968 KiB ≈ 84.0 MiB | 53 |
| svelte-ts | svelte 5.59.1、@sveltejs/vite-plugin-svelte 7.3.1、svelte-check、TypeScript 6.0.3 | 40,975 B | 15,888 B | 4,104 / 1,483 B | 81,856 B（36,319 B） | 78,788 KiB ≈ 76.9 MiB | 49 |
| solid-ts（Solid 1） | solid-js 1.9.20、vite-plugin-solid 2.11.17 | 15,517 B | 5,868 B | 4,105 / 1,491 B | 56,399 B（36,319 B） | 94,612 KiB ≈ 92.4 MiB | 78 |
| solid-ts（Solid 2） | solid-js / @solidjs/web 2.0.3、@solidjs/vite-plugin 3.0.1 | 33,870 B | 13,395 B | 4,105 / 1,491 B | 74,752 B（36,319 B） | 103,392 KiB ≈ 101.0 MiB | 44 |
| lit-ts | lit 3.3.3 | 26,845 B | 9,106 B | 466 / 301 B | 64,122 B（36,319 B） | 72,064 KiB ≈ 70.4 MiB | 23 |

几点实测中看到的事实：

- 每个 dist 里都只有 1 个 JS 文件，框架运行时已经打进这个文件。
- 除 vue-ts、svelte-ts 用 TypeScript 6.0.3 外，其余模板用 TypeScript 7.0.2。出处：[template-vue-ts/package.json@create-vite@9.3.4 第 18–20 行](https://github.com/vitejs/vite/blob/create-vite@9.3.4/packages/create-vite/template-vue-ts/package.json#L18-L20)。
- node_modules 里最大的几项是 TypeScript 7 的 Linux 原生程序（约 27 MiB）、rolldown 的原生程序（约 20 MiB）和 lightningcss 的原生程序（约 10 MiB）。所以即使是不用框架的模板，node_modules 也有约 66 MiB。
- preact-ts 和 Solid 1 的包数多，是因为它们的 Vite 插件用 Babel。@preact/preset-vite 2.10.6 的依赖里有 `@babel/plugin-transform-react-jsx` 等，见 [npm 注册表](https://registry.npmjs.org/@preact/preset-vite)。

不限 14 天的对照组（create-vite 9.4.0 模板，Vite 8.4.1）：

| 模板 | 框架版本 | JS gzip | dist 总大小 | node_modules |
|---|---|---|---|---|
| vanilla | — | 2.0 KB | 45.4 KB | 67.0 MiB |
| react | 19.3.1 | 68.3 KB | 266.9 KB | 98.5 MiB |
| preact | 11.3.0 | 7.3 KB | 59.0 KB | 92.4 MiB |
| vue | 3.5.47 | 25.9 KB | 107.9 KB | 85.6 MiB |
| svelte | 5.60.2 | 15.1 KB | 79.1 KB | 78.5 MiB |
| solid | 2.0.5 | 13.5 KB | 75.1 KB | 102.3 MiB |
| lit | 3.3.3 | 9.1 KB | 64.1 KB | 71.8 MiB |

官方文档自己声称的体积：

- Preact 首页写「Fast 3kB alternative to React」（[preactjs.com](https://preactjs.com/)）。
- Lit 首页写「Weighing in at around 5 KB (minified and compressed)」（[lit.dev](https://lit.dev/)）。
- React、Vue、Svelte、Solid 的首页或介绍页没查到具体体积数字。查过 [react.dev](https://react.dev/)、[vuejs.org 介绍页](https://vuejs.org/guide/introduction.html)、[svelte.dev](https://svelte.dev/)、[solidjs.com](https://www.solidjs.com/)。

### 不用框架（原生 TypeScript + DOM）

- **版本**：没有框架包。用 Vite 时只装 vite 和 typescript（vanilla-ts 模板）。
- **要不要构建**：TypeScript 手册原话：「there really aren't any browsers or other runtimes that can just run TypeScript unmodified」（[TS 手册 The Basics](https://www.typescriptlang.org/docs/handbook/2/basic-types.html)）。所以看板源码用 TS 写，就要有一步转成 JS。Node 能直接跑 TS 是 Node 自己的功能（见第三部分），浏览器不行。
- **做成可加到主屏幕的网页应用**：vite-plugin-pwa 文档原话：「This plugin is Framework-agnostic and so you can use it with Vanilla JavaScript, TypeScript and with any framework」。文档还给了原生写法的类型声明 `vite-plugin-pwa/vanillajs`（[vite-pwa 框架页](https://vite-pwa-org.netlify.app/frameworks/)）。
- **虚拟滚动**：TanStack [安装文档](https://tanstack.com/virtual/latest/docs/installation) 有「Virtual Core (no framework)」一节，可以直接用 `@tanstack/virtual-core`。virtua 没有官方的原生 DOM 版本，README 的「Other bindings」里列的 vanilla-virtua 是第三方的。详见下文表格。

### React

- **版本**：react / react-dom 19.3.1，2026-10-14 发布。同一天还发了 19.2.9、19.1.10、19.0.9 三个回补版（[npm 注册表](https://registry.npmjs.org/react)、[Releases](https://github.com/facebook/react/releases)）。19.3.0 发于 2026-09-09，官方博客：[React 19.3](https://react.dev/blog/2026/09/09/react-19-3)。
- **维护**：
  - 近 12 个月稳定版 26 个。
  - 默认分支 main 最近一次提交在 2026-12-04（[1b7f0e2940](https://github.com/facebook/react/commit/1b7f0e2940)）。
  - 2026-02-24 官方博客发了 [The React Foundation](https://react.dev/blog/2026/02/24/the-react-foundation)。
- **版本支持政策**：[Versioning Policy](https://react.dev/community/versioning-policy) 原话有两句：
  - 关于安全修复：「If we learn of a security vulnerability in React, we release a backported fix for all major versions that are affected」。
  - 关于大版本：「we try to minimize the number of major releases」。
- **要不要构建**：
  - JSX 需要转换。官方文档说不用 JSX 可以用 `createElement`：「If you don't like JSX or can't use it in your project, you can use createElement as an alternative」（[createElement](https://react.dev/reference/react/createElement)）。
  - `react` 的 npm 入口是 CommonJS（`module.exports = require('./cjs/react.production.js')`，见 [packages/react/npm/index.js@v19.3.1 第 1–7 行](https://github.com/facebook/react/blob/v19.3.1/packages/react/npm/index.js#L1-L7)），浏览器不能直接 `import`。
  - 官方「从零搭」页面推荐用 Vite、Parcel 或 Rsbuild 这类构建工具（[Build a React app from Scratch](https://react.dev/learn/build-a-react-app-from-scratch)）。
- **做成可加到主屏幕的网页应用**：
  - React 官方文档没讲。[安装页](https://react.dev/learn/installation) 和 [从零搭页](https://react.dev/learn/build-a-react-app-from-scratch) 都没提 PWA 或 service worker。
  - vite-plugin-pwa 有 [React 专页](https://vite-pwa-org.netlify.app/frameworks/react)，提供 `virtual:pwa-register/react`。
  - 全栈框架 Next.js 有官方 [PWA 指南](https://nextjs.org/docs/app/guides/progressive-web-apps)。
- **实测体积**：最小应用 JS gzip 68.4 KB，七个里最大。

### Preact

- **版本**：
  - 11.3.0 发于 2026-12-05，在 14 天内；今天能装 11.2.0（2026-11-06）。
  - 大版本 11.0.0 发于 2026-09-30（[npm 注册表](https://registry.npmjs.org/preact)、[Releases](https://github.com/preactjs/preact/releases)）。
  - 10.x 最后一版是 10.29.8（2026-08-01），11.0.0 之后没再发 10.x。
- **维护**：近 12 个月稳定版 22 个。main 最近一次提交在 2026-12-05（[961992ede7](https://github.com/preactjs/preact/commit/961992ede7)）。
- **升级**：
  - 有官方 [Preact 10 升级到 11 的指南](https://preactjs.com/guide/v11/upgrade-guide)。里面列的变化有：只发 ES 模块、TypeScript 最低 5.1、refs 默认转发、`defaultProps` 移进 `preact/compat` 等。
  - 指南没写 10.x 还支持多久。
- **要不要构建**：官方有 [No-Build Workflows](https://preactjs.com/guide/v11/no-build-workflows/) 页面，讲用 import map 加 HTM（标签模板字符串）不编译直接用。
  - 页面提醒：「Preact must be used only as a singleton」。
  - htm 的 npm 最新版是 3.1.1，发于 2022-04-26（[npm 注册表](https://registry.npmjs.org/htm)）。
- **做成可加到主屏幕的网页应用**：
  - vite-plugin-pwa 有 [Preact 专页](https://vite-pwa-org.netlify.app/frameworks/preact)，提供 `virtual:pwa-register/preact`。
  - Preact 官网没查到 PWA 专页：`preactjs.com/guide/v10/progressive-web-apps` 和 `/v11/progressive-web-apps` 都返回 404。
- **虚拟滚动**：没查到 Preact 专用的库。TanStack、virtua 的适配器列表里都没有 Preact。

### Vue 3

- **版本**：
  - 3.5.47 发于 2026-12-03，在 14 天内；今天能装 3.5.46（2026-11-20）。
  - 3.6 还在预发布，最新是 3.6.0-rc.18（2026-12-04）（[npm 注册表](https://registry.npmjs.org/vue)、[Releases](https://github.com/vuejs/core/releases)）。
- **维护**：近 12 个月稳定版 22 个，全部 58 个（含 3.6 的 alpha、beta、rc）。main 最近一次提交在 2026-12-06（[5cef53d1a8](https://github.com/vuejs/core/commit/5cef53d1a8)）。
- **版本支持政策**：[Releases 页](https://vuejs.org/about/releases.html) 写的是：
  - 「Vue does not have a fixed release cycle」。
  - 小版本「typical time frame of 3~6 months」，大版本「will be announced ahead of time」。
  - 没写旧版本支持多久。
- **要不要构建**：官方 [Quick Start](https://vuejs.org/guide/quick-start.html) 有「Using Vue from CDN」，提供 global 版和 ES 模块版，原话：「there is no "build step" involved」。限制有两条：
  - 原话：「you won't be able to use the Single-File Component (SFC) syntax」。
  - 原话：`<script setup>`「requires build tools」。
- **做成可加到主屏幕的网页应用**：Vue 官方文档没查到。vite-plugin-pwa 有 [Vue 专页](https://vite-pwa-org.netlify.app/frameworks/vue)；全栈框架 Nuxt 有 [@vite-pwa/nuxt](https://vite-pwa-org.netlify.app/frameworks/nuxt)。

### Svelte 5

- **版本**：
  - 5.60.2 发于 2026-12-04，在 14 天内；今天能装 5.59.1（2026-11-20）。
  - 5.0.0 是 2024-10-19 发的，近 12 个月没有大版本（[npm 注册表](https://registry.npmjs.org/svelte)、[Releases](https://github.com/sveltejs/svelte/releases)）。
- **维护**：
  - 近 12 个月发了 81 个版本，全是稳定版。main 最近一次提交在 2026-12-06（[653d2d0216](https://github.com/sveltejs/svelte/commit/653d2d0216)）。
  - 官方每月发「What's new in Svelte」，最近一篇是 2026-12-01（[链接](https://svelte.dev/blog/whats-new-in-svelte-december-2026)）。
  - 全栈框架 SvelteKit 3.0.0 发于 2026-10-01（[博客](https://svelte.dev/blog/sveltekit-3-is-here)）。
- **版本支持政策**：没查到。查过 svelte.dev 文档和博客。官方有 [Svelte 5 迁移指南](https://svelte.dev/docs/svelte/v5-migration-guide)。
- **要不要构建**：要。官方总览页说它「uses a compiler to turn declarative components ... into lean, tightly optimized JavaScript」（[Overview](https://svelte.dev/docs/svelte/overview)）。没查到官方「不经构建」的用法。
- **做成可加到主屏幕的网页应用**：
  - vite-plugin-pwa 有 [Svelte 专页](https://vite-pwa-org.netlify.app/frameworks/svelte)。
  - SvelteKit 自带 service worker 支持：放了 service worker 文件就会「bundled and automatically registered」，页面还说习惯用 Workbox 的「may prefer Vite PWA plugin」（[Service workers](https://svelte.dev/docs/kit/service-workers)）。
  - Svelte 本身没有。

### SolidJS

- **版本**：
  - solid-js 2.0.0 发于 2026-11-17，在 14 天以前。最新 2.0.5 发于今天 2026-12-06；今天能装 2.0.3（2026-11-19）。
  - 1.x 线还在发版，`v1-latest` 标签指向 1.9.20（2026-11-19）（[npm 注册表](https://registry.npmjs.org/solid-js)、[Releases](https://github.com/solidjs/solid/releases)）。
- **维护**：
  - main 最近一次提交在 2026-12-06（[c6b68980df](https://github.com/solidjs/solid/commit/c6b68980df)）。
  - 2.0.0 发布说明的原话：「Still on Solid 1.x? It lives on the 1.x branch, on npm as solid-js@v1-latest」，没写 1.x 支持多久（[solid-js@2.0.0 发布说明](https://github.com/solidjs/solid/releases/tag/solid-js@2.0.0)）。
- **升级**：
  - 官方 [从 Solid 1.x 迁移指南](https://docs.solidjs.com/migration/from-solid-1/) 写了：渲染函数挪到 `@solidjs/web`，Vite 插件换成 `@solidjs/vite-plugin`（取代 `vite-plugin-solid`），`createResource` 等 API 被移除。
  - create-vite 9.4.0 的 solid-ts 模板已经换成 Solid 2，9.3.4 还是 Solid 1（[9.3.4 模板第 12、17–18 行](https://github.com/vitejs/vite/blob/create-vite@9.3.4/packages/create-vite/template-solid-ts/package.json#L12-L18)、[9.4.0 模板第 12–19 行](https://github.com/vitejs/vite/blob/create-vite@9.4.0/packages/create-vite/template-solid-ts/package.json#L12-L19)）。
- **要不要构建**：JSX 要靠编译插件。
  - 官方 `@solidjs/html` README 原话：「This is useful to use Solid in non-compiled environments」。
  - 同一份 README 也说：「slightly less efficient than JSX, requires a larger runtime that isn't treeshakeable ... requires manual wrapping of expressions」（[packages/html/README.md@solid-js@2.0.5 第 3、22 行](https://github.com/solidjs/solid/blob/solid-js@2.0.5/packages/html/README.md#L3-L22)）。
- **做成可加到主屏幕的网页应用**：vite-plugin-pwa 有 [SolidJS 专页](https://vite-pwa-org.netlify.app/frameworks/solidjs)，提供 `virtual:pwa-register/solid`。页面没写适用 Solid 1 还是 2。
- **实测体积**：Solid 2 的最小应用 JS gzip 13.4 KB，Solid 1 是 5.9 KB（本次实测，模板内容不同）。

### Lit

- **版本**：3.3.3 发于 2026-05-14。近 12 个月只发了 2 个版本（3.3.2 发于 2025-12-23，3.3.3 发于 2026-05-14），没有大版本（[npm 注册表](https://registry.npmjs.org/lit)、[Releases](https://github.com/lit/lit/releases)）。
- **维护**：
  - main 最近一次提交在 2026-11-05（[b17fb14470](https://github.com/lit/lit/commit/b17fb14470)）。
  - 官方博客最近一篇是 2025-10-14 的 [Lit is Joining the OpenJS Foundation](https://lit.dev/blog/2025-10-14-openjs/)。
  - 版本支持政策没查到；有 [Lit 3 升级指南](https://lit.dev/docs/releases/upgrade/)。
- **要不要构建**：官方 [Getting started 的「Use bundles」](https://lit.dev/docs/getting-started/) 提供不依赖其他包的单文件 bundle，「any modern browser should be able to import and run」。
  - 同一页也说 bundle「can cause your page to download more code than it needs」。
  - npm 包用裸模块名，原话：「the build system needs to handle them」（[Requirements](https://lit.dev/docs/tools/requirements/)）。
- **做成可加到主屏幕的网页应用**：lit.dev 没查到；vite-plugin-pwa 文档也没提 Lit，只能用它的通用写法。
- **虚拟滚动**：@lit-labs/virtualizer 属于 Labs（实验性）包，详见下表。

### 聊天式长列表能用的库

需求：消息高度不固定；新消息追加时贴底跟随；往上加载旧消息插到前面时，屏幕上的位置不跳。

| 库 | 适用框架 | 最新版 / 日期 | 14 天内？（能装的版本） | 许可证 | 不定高度 | 贴底跟随 | 往上插入不跳 |
|---|---|---|---|---|---|---|---|
| @tanstack/virtual-core 及适配器 | 无框架；React；Vue 2.7/3；Svelte 3–5；Solid 1；Lit 3 | core 3.19.17、react 3.14.32、vue 3.13.58、svelte 3.13.58、solid 3.13.59、lit 3.15.9，都是 2026-12-03 | 是（core 3.19.11、react 3.14.26、vue / svelte 3.13.52、solid 3.13.53、lit 3.15.3，都是 2026-11-03） | MIT 免费 | 支持，`measureElement` [1] | 支持，`followOnAppend`（要配 `anchorTo:'end'`，追加前已在底部才跟随）[2][3] | 支持，`anchorTo:'end'`，3.16.0（2026-05-25）起有 [2][4] |
| virtua | React；Vue ≥3.2；Svelte ≥5；Solid ≥2（0.56 起）；Angular ≥20 | 0.56.0 / 2026-11-25 | 是（0.55.0，2026-11-18，peer 写 `solid-js >=1.0`） | MIT 免费 | 支持，自动测量 [5] | 没有内置开关；官方 Chat 示例用 `onResize` 加 `scrollToIndex` 自己实现 [6]；作者在 #584 说不加聊天专用 API [7] | 支持，`shift` [8] |
| react-virtuoso | React | 4.18.24 / 2026-11-20 | 否 | MIT 免费 | 支持，自动测量 [9] | 支持，`followOutput` [10] | 支持，`firstItemIndex` [10][11] |
| @virtuoso.dev/message-list | React | 1.25.3 / 2026-12-04 | 是（1.22.2，2026-11-21） | npm 写 "Commercial"，**收费** | 支持 [12] | 支持 [13] | 支持，`prepend` [14] |
| vue-virtual-scroller | Vue ≥3.3 | 3.0.5 / 2026-08-12 | 否 | MIT 免费 | 支持，`DynamicScroller` [15] | 没有内置开关；官方演示每次追加后手动调 `scrollToBottom()` [16]；issue #763 未关 | 支持，`shift` [17]；issue #934「shift 可能卡死」未关 |
| @lit-labs/virtualizer | Lit（Labs 包，官方警告可能有破坏性改动） | 2.1.1 / 2025-07-11 | 否 | BSD-3-Clause 免费 | 支持，用 ResizeObserver [18] | 官方文档没写；只有 `pin`，用户一滚动就解除 [19] | 官方文档没写；issue #4032（2023 年开）报告往前加数据不正常，至今未关、无人回复 |
| @solid-primitives/virtual | 只支持 Solid 2（peer `solid-js ^2.0.0`） | 1.1.0 / 2026-11-28 | 是（1.0.1，2026-11-19） | MIT 免费 | 1.1.0 起才支持（`estimatedRowHeight` + `measureElement`）[20]，今天能装的 1.0.1 没有 | 官方文档没写 | 官方文档没写 |
| @humanspeak/svelte-virtual-chat | Svelte 5 | 0.1.23 / 2026-08-10 | 否 | MIT 免费 | 支持 [21] | 支持 [21] | 支持 [21] |

表的出处和说明：

- **数据来源**：版本、日期、许可证取自 npm 注册表；功能出处是官方文档、示例或源码（源码链接钉在具体提交上）。
- **@virtuoso.dev/message-list 的收费条款**（[价格页](https://virtuoso.dev/pricing/)、[许可说明](https://virtuoso.dev/message-list/licensing/)、[EULA](https://virtuoso.dev/message-list-eula/)）：
  - 价格：标准版 $14/席/月，按年付 $168/席；Pro 版 $26/席/月。席位数等于同时在这个项目上写前端的人数。
  - 免费用法只有两种：在非生产环境试用 30 天，或者写不进生产的代码。没查到开源或非商业用途的豁免。
  - EULA 2.2 条限制用在「intended for use by developers or designers」的项目里，除非授权方书面同意。
  - 源码不公开。
- **@tanstack/svelte-virtual**：peer 写了 `svelte ^5`，但「Svelte 5 support」的 [issue #866](https://github.com/TanStack/virtual/issues/866) 从 2024-10 开到现在。
- **@tanstack/solid-virtual**：peer 仍是 `solid-js ^1.3.0`。
- **TanStack 的 chat 示例**：官方 [chat 文档](https://tanstack.com/virtual/latest/docs/chat) 的示例只有 React；Vue、Svelte、Solid、Lit 适配器没有 chat 示例。
- **@humanspeak/svelte-virtual-chat**：功能出处只有它自己的 README，没看源码核对。
- **14 天规定的影响**：TanStack 的 `anchorTo` 和 `followOnAppend` 从 virtual-core 3.16.0 起就有，今天能装的 react-virtual 3.14.26 依赖 virtual-core 3.19.11，包含这两项（[npm 注册表](https://registry.npmjs.org/@tanstack/react-virtual)）。

功能出处：

1. [measureElement 文档](https://tanstack.com/virtual/latest/docs/api/virtualizer#measureelement)；[源码 index.ts 第 379–383 行](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/packages/virtual-core/src/index.ts#L379-L383)
2. [chat 文档](https://tanstack.com/virtual/latest/docs/chat)；[anchorTo 文档](https://tanstack.com/virtual/latest/docs/api/virtualizer#anchorto)
3. [源码 index.ts 第 867–998 行](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/packages/virtual-core/src/index.ts#L867-L998)
4. [virtual-core CHANGELOG 3.16.0 条](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/packages/virtual-core/CHANGELOG.md#L295-L303)
5. [virtua README 第 15 行](https://github.com/inokawa/virtua/blob/48707d4c0b8e1dd2b2a9837334406c0e0bff7052/README.md#L15)；[源码 driver.ts 第 165–183 行](https://github.com/inokawa/virtua/blob/48707d4c0b8e1dd2b2a9837334406c0e0bff7052/src/core/driver.ts#L165-L183)
6. [Chat.stories.tsx 第 105–195 行](https://github.com/inokawa/virtua/blob/48707d4c0b8e1dd2b2a9837334406c0e0bff7052/stories/react/advanced/Chat.stories.tsx#L105-L195)
7. [virtua issue #584](https://github.com/inokawa/virtua/issues/584)
8. [Virtualizer.tsx 第 119–124 行](https://github.com/inokawa/virtua/blob/48707d4c0b8e1dd2b2a9837334406c0e0bff7052/src/react/Virtualizer.tsx#L119-L124)；[store.ts 第 186–190 行](https://github.com/inokawa/virtua/blob/48707d4c0b8e1dd2b2a9837334406c0e0bff7052/src/core/store.ts#L186-L190)
9. [auto-resizing 文档](https://virtuoso.dev/react-virtuoso/virtuoso/auto-resizing/)
10. [followOutput](https://virtuoso.dev/react-virtuoso/api-reference/virtuoso/#followoutput-followoutput)、[firstItemIndex](https://virtuoso.dev/react-virtuoso/api-reference/virtuoso/#firstitemindex-number)；[followOutputSystem.ts 第 28–64 行](https://github.com/petyosi/react-virtuoso/blob/acd71489b611d695d81daa54d668de53dcb517f1/packages/react-virtuoso/src/followOutputSystem.ts#L28-L64)
11. [sizeSystem.ts 第 515–540 行](https://github.com/petyosi/react-virtuoso/blob/acd71489b611d695d81daa54d668de53dcb517f1/packages/react-virtuoso/src/sizeSystem.ts#L515-L540)
12. [message-list：resize observer](https://virtuoso.dev/message-list/resize-observer-errors/)
13. [message-list：receive messages](https://virtuoso.dev/message-list/tutorial/receive-messages/)
14. [message-list：prepend](https://virtuoso.dev/message-list/scroll-modifier/#prepend)、[loading older messages](https://virtuoso.dev/message-list/tutorial/loading-older-messages/)
15. [DynamicScroller 文档](https://vue-virtual-scroller.netlify.app/guide/dynamic-scroller)
16. [chat 演示第 49–58 行](https://github.com/Akryum/vue-virtual-scroller/blob/fc4a52f41e90c2c8f3eb756baf9e29e1ffe3c45b/docs/demos/chat.md#L49-L58)；[issue #763](https://github.com/Akryum/vue-virtual-scroller/issues/763)
17. [prepend anchoring 文档](https://vue-virtual-scroller.netlify.app/guide/recycle-scroller#prepend-anchoring-and-cache-restore)；[issue #934](https://github.com/Akryum/vue-virtual-scroller/issues/934)
18. [virtualizer README 第 123–125 行](https://github.com/lit/lit/blob/43c6168acc4a30d70091ee30c307f692a02387d5/packages/labs/virtualizer/README.md#L123-L125)
19. [virtualizer README 第 210–238 行](https://github.com/lit/lit/blob/43c6168acc4a30d70091ee30c307f692a02387d5/packages/labs/virtualizer/README.md#L210-L238)；[issue #4032](https://github.com/lit/lit/issues/4032)
20. [solid-primitives virtual README 第 146–148 行](https://github.com/solidjs-community/solid-primitives/blob/ee0e31ab7c2eb34bfa6a5bb3a73aaff9ce359f16/packages/virtual/README.md#L146-L148)
21. [svelte-virtual-chat README 第 31–36 行](https://github.com/humanspeak/svelte-virtual-chat/blob/b8a3d7114b4bd0a9cbbe320e492252fc5df62d4e/README.md#L31-L36)

### 手机上的表现

没查到手机专门的数据。下面两项都不是手机实测。

**一、js-framework-benchmark 的官方结果**（[Chrome 158 结果页](https://krausest.github.io/js-framework-benchmark/2026/chrome158.html)，[发布说明](https://github.com/krausest/js-framework-benchmark/releases/tag/chrome158) 发于 2026-11-22）

- **怎么测的**：用桌面版 Chrome 158 自动跑，测的是增删改一张 1000 行或 10000 行表格的速度、内存和首屏。
  - 部分项目用了 2 倍或 4 倍 CPU 降速，这是模拟，不是真手机（项目说明见结果数据里各项的 description）。
  - [README](https://github.com/krausest/js-framework-benchmark) 和发布说明都没写测试机型号。
- **测的版本比现在的旧**：react-hooks 19.2.0、preact-hooks 11.0.0、vue 3.5.39、svelte 5.42.1、solid 1.9.3、lit 3.2.0、vanillajs。
- **表里数字怎么来的**：从官方结果页附带的数据里，对每项原始样本取中位数。官方页面的「加权几何平均」没有重算。

| 实现 | 建 1000 行（ms） | 1000 行后再加 1000 行（ms） | 建 10000 行（ms） | 加完 1000 行后的内存（MB） | 传输体积（brotli，kB） | 首屏（ms） |
|---|---|---|---|---|---|---|
| vanillajs | 20.2 | 23.0 | 205.4 | 1.86 | 2.5 | 49.5 |
| solid 1.9.3 | 21.1 | 24.5 | 220.8 | 2.67 | 4.5 | 47.5 |
| svelte 5.42.1 | 21.7 | 24.8 | 223.3 | 2.86 | 9.7 | 61.8 |
| lit 3.2.0 | 23.1 | 27.5 | 236.0 | 2.76 | 7.3 | 58.6 |
| vue 3.5.39 | 23.7 | 26.5 | 241.7 | 3.91 | 23.3 | 94.8 |
| react-hooks 19.2.0 | 24.6 | 28.0 | 341.6 | 4.39 | 51.4 | 228.9 |
| preact-hooks 11.0.0 | 25.1 | 30.3 | 265.3 | 3.26 | 5.9 | 60.3 |

**二、本次实测的打包体积**（见上文）：JS gzip 从 2.0 KB（不用框架）到 68.4 KB（React）不等。体积影响手机上的下载和解析时间，但本次没有在手机上测加载时间。

### AI 写哪种更顺：公开数据

**评测数据。** 有分框架数字的论文只查到下面几篇，测的都是 React、Vue、Angular、原生 HTML/JS，Web-Bench 另外测了 Svelte。没有一篇测 Solid、Preact、Lit。

| 名称 | 机构 / 来源 | 日期 | 测了哪些框架 | 和框架对比有关的数字（原文） | 局限 |
|---|---|---|---|---|---|
| Web-Bench（[arXiv 2505.07473](https://arxiv.org/abs/2505.07473)，[仓库](https://github.com/bytedance/web-bench)） | 字节跳动 | 2025-05-12 | React、Vue、Angular、Svelte | 附录 A.1.1，pass@2（%），顺序为 React / Vue / Angular / Svelte：<br>claude-3-7-sonnet（thinking）60 / 40 / 50 / 55<br>claude-3-7-sonnet 65 / 30 / 40 / 25<br>GPT-4o 35 / 30 / 5 / 20<br>DeepSeek-R1 40 / 30 / 30 / 40 | 每个框架一个项目；模型是 2025 年初的 |
| DesignBench（[arXiv 2506.06251](https://arxiv.org/abs/2506.06251)，v3） | 论文作者见 arXiv 页 | v3：2026-03-15 | React、Vue、Angular、原生 | Table 5，照截图生成页面的编译成功率，顺序为 React / Vue / Angular：<br>Claude-3.7 0.9541 / 0.9746 / 0.6867<br>GPT-4o 0.9725 / 0.9492 / 0.7108<br>（Table 2：生成任务 React 109 题、Vue 118 题、Angular 83 题、原生 120 题） | 测的是照着截图还原页面，不测交互逻辑；模型偏旧 |
| WebCompass（[arXiv 2604.18224](https://arxiv.org/abs/2604.18224)） | 论文作者见 arXiv 页 | 2026-04-20 | React、Vue、原生 HTML/JS | Table 6（附录 A.3，每类随机抽 60 题），顺序为 React / Vue / 原生。<br>「生成」分：Claude-Opus-4.5 79.16 / 72.85 / 79.23；GPT-5.2 62.08 / 65.08 / 75.13；Gemini-3-Pro-Preview 61.05 / 71.01 / 75.02。<br>其中「能跑」（RUN.）分：Claude-Opus-4.5 55.84 / 40.14 / 78.31；GPT-5.2 43.60 / 45.73 / 65.20；Gemini-3-Pro-Preview 54.37 / 43.58 / 74.84 | 样本小；由模型或代理当裁判打分 |
| MESCoder（[arXiv 2611.01383](https://arxiv.org/abs/2611.01383)）、MulFCoder（[arXiv 2610.34418](https://arxiv.org/abs/2610.34418)） | 论文作者见 arXiv 页 | 2026-11-01、2026-10-25 | React、Vue、Angular（MulFCoder 另含原生） | 两篇都在 DesignBench 等数据上提出新方法，带了基线数字。MulFCoder Table 1：GPT-4o 在 Design2Code 上原生 1.00、React 0.96、Vue 0.91、Angular 0.81（这组数字没有逐字核对原文） | 同 DesignBench |
| 【第三方】个人博客实验（[博客](https://nolanlawson.com/2026/10/28/the-ai-cost-of-javascript-frameworks/)，[代码](https://github.com/nolanlawson/agent-framework-benchmark)，[结果](https://github.com/nolanlawson/agent-framework-benchmark-results)） | 个人 | 2026-10-28 | 12 种技术栈，含 Vanilla、SvelteKit、SolidStart、Gracile+Lit、Next.js、Nuxt、Angular；没有 Preact | 用 Claude Code 加 Opus 5.5 把同一个小应用每种做 5 次，取中位数：<br>Vanilla $2.98 / 5.00M token<br>Nuxt $2.82 / 3.85M<br>Next.js $3.14 / 4.99M<br>SolidStart $3.79 / 7.13M<br>SvelteKit $4.28 / 8.53M<br>Gracile+Lit $4.65 / 9.04M<br>Angular $4.97 / 9.76M<br>失败情况：Angular 5 次里 2 次没做出能测的应用；Gracile+Lit 有 2 次根本没用 Lit | 测的是成本和 token，不是出错率；只有一个应用、一个模型；测的是全栈框架；作者自己写明结果随机性大 |

只测了一种框架、或没有分框架数字的评测：

- [WebDev Arena](https://arena.ai/blog/webdev-arena)：只测 Next.js / React。
- [Next.js Agent Evals](https://nextjs.org/evals)：只测 Next.js。
- [Svelte 官方评测仓库 sveltejs/ai](https://github.com/sveltejs/ai)：只测 Svelte。
- [angular/web-codegen-scorer](https://github.com/angular/web-codegen-scorer)：是评测工具，没公布跨框架结果。
- 论文类：
  - WebApp1K（arXiv 2408.00019）只测 React。
  - Design2Code（2403.03163）、FullFront（2505.17399）只测原生。
  - SWE-bench Multimodal（2410.03859）、FrontendBench（2506.13832）、WebGen-Bench（2505.03733）、FullStack Bench（2412.00535）没有分框架数字。

查过但没查到：

- 测 Solid、Preact、Lit 的论文或官方评测。搜过「LLM benchmark Svelte SolidJS Vue React」「Svelte Solid Lit code generation pass rate」，并把上面各论文逐篇查了测过哪些框架。
- 框架官方发布的跨框架 AI 出错率：没查到（查过各框架官网的文档和博客）。

**框架官方给 AI 的资料（这是资料，不是评测数据）：**

| 框架 | llms.txt | MCP | 其他 |
|---|---|---|---|
| React | 有 [react.dev/llms.txt](https://react.dev/llms.txt)；`llms-full.txt` 返回 404 | 实验性的 [React DevTools for agents](https://react.dev/reference/dev-tools/react-devtools-cdt-mcp)，要挂在 Chrome DevTools MCP 上用 | 没查到官方 skills |
| Vue | 有 [llms.txt](https://vuejs.org/llms.txt)、[llms-full.txt](https://vuejs.org/llms-full.txt) | 没查到 | github.com/vuejs-ai 组织自己写明「(Unofficial)」 |
| Svelte | 有 [llms.txt](https://svelte.dev/llms.txt)、[llms-full.txt](https://svelte.dev/llms-full.txt)；有官方 [AI 文档](https://svelte.dev/docs/ai/overview) | 有，@sveltejs/mcp 0.1.31（npm），远程地址 `mcp.svelte.dev` | 有官方 skills，在 [sveltejs/ai-tools](https://github.com/sveltejs/ai-tools) |
| Solid | 有 [docs.solidjs.com/llms.txt](https://docs.solidjs.com/llms.txt)、[www.solidjs.com/llms.txt](https://www.solidjs.com/llms.txt)；有 [AI tools 指南](https://docs.solidjs.com/guides/ai-tools) | 没查到 | 见表下 |
| Preact | 有 [llms.txt](https://preactjs.com/llms.txt)、[llms-full.txt](https://preactjs.com/llms-full.txt) | 没查到 | 没查到 |
| Lit | `lit.dev/llms.txt` 和 `llms-full.txt` 都返回 404 | 没查到 | 没查到 |
| （Vite） | 有 [vite.dev/llms.txt](https://vite.dev/llms.txt) | — | — |

Solid 的「其他」：

- solid-js 2.x 的 npm 包里自带 `skills/` 目录（solid-2.0、solid-2.0-cheatsheet、reactivity-diagnostics）和 `CHEATSHEET.md`（本次实测，在 2.0.3 的包里看到）。
- 本次用 pnpm 12 安装时，pnpm 把 solid-js 和 @solidjs/web 的 skills 列为「Packages awaiting approval」，要求批准。
- 2.0.0 发布说明有一条写「Built to be written by agents」（[发布说明](https://github.com/solidjs/solid/releases/tag/solid-js@2.0.0)），这是官方自己的说法。

### 给别人装和以后升级

**能不能只发构建好的静态文件。**

- Vite 官方说，`vite build` 的产物「suitable to be served over a static hosting service」（[Building for Production](https://vite.dev/guide/build)）。默认的构建目标是 Chrome / Edge 111+、Firefox 114+、Safari 16.4+。
- 本次实测七个模板的 dist 都只有 1 个 JS 文件，框架运行时已经打在里面。
- 所以如果发布时带上 dist，装的人用不着 Vite、编译插件和框架包，只要本机后台把这些文件发出去就行。七个选项在这一点上一样。
- 如果发布的是源码、让装的人自己构建，就要装下表「开发时」那一列的东西。

| 框架 | 框架包的直接依赖 / 连带依赖（条目数） | 最小应用开发时 node_modules（du） / 包数 | 发布时要带的 dist | 官方不经构建的用法 |
|---|---|---|---|---|
| 不用框架 | — | 65.6 MiB / 17 | 45.4 KB | 浏览器不能直接跑 TS，要先转成 JS |
| React | react 0 / 1；react-dom 1 / 3（含 peer react） | 96.6 MiB / 28 | 267.5 KB | 可以用 `createElement` 不写 JSX，但 npm 包是 CommonJS |
| Preact | preact 0 / 1 | 91.7 MiB / 92 | 59.0 KB | 有（htm + import map） |
| Vue | vue 5 / 23 | 84.0 MiB / 53 | 107.4 KB | 有（CDN 浏览器版，不能用单文件组件） |
| Svelte | svelte 15 / 19 | 76.9 MiB / 49 | 81.9 KB | 没查到 |
| Solid 2 | solid-js 3 / 4；@solidjs/web 3 / 6 | 101.0 MiB / 44 | 74.8 KB | 有（`@solidjs/html`，官方说效率较低） |
| Lit | lit 3 / 6 | 70.4 MiB / 23 | 64.1 KB | 有（单文件 bundle） |

这张表的数法：

- **框架包的依赖数**：在一个新建空目录里跑 `npm install <包> --package-lock-only --ignore-scripts`，数 package-lock 里 `packages` 的条目数（不含根）。版本是 npm 上的最新版。
  - npm 默认会连 peer 依赖一起装，所以 react-dom 的 3 条里含 react。
- **node_modules 和 dist**：取「14 天规定下」那组实测。

**近 12 个月的大版本、迁移指南、官方支持政策：**

| 框架 | 近 12 个月大版本 | 迁移指南 | 官方版本支持政策 |
|---|---|---|---|
| React | 没有（19.0.0 发于 2024-12-05） | [React 19 升级指南](https://react.dev/blog/2024/04/25/react-19-upgrade-guide) | 有：安全漏洞给所有受影响的大版本回补；尽量少出大版本（[Versioning Policy](https://react.dev/community/versioning-policy)） |
| Preact | 11.0.0（2026-09-30） | [10 → 11 升级指南](https://preactjs.com/guide/v11/upgrade-guide) | 没查到；升级指南没写 10.x 的支持期 |
| Vue | 没有（3.6 在 RC） | — | 只写了发版节奏，没写旧版支持期（[Releases](https://vuejs.org/about/releases.html)） |
| Svelte | 没有（5.0.0 发于 2024-10-19） | [v5 迁移指南](https://svelte.dev/docs/svelte/v5-migration-guide) | 没查到 |
| SolidJS | 2.0.0（2026-11-17） | [从 1.x 迁移](https://docs.solidjs.com/migration/from-solid-1/) | 没写；1.x 留在 1.x 分支和 npm `v1-latest` 标签 |
| Lit | 没有（3.0.0 发于 2023-10-10） | [Lit 3 升级指南](https://lit.dev/docs/releases/upgrade/) | 没查到 |

### 取舍

下面只列事实层面的此长彼短，不推荐。

**体积**

- React 最小应用的 JS gzip 是 68.4 KB，Preact 7.3 KB，Solid 1 是 5.9 KB，不用框架 2.0 KB（本次实测）。
- js-framework-benchmark 的传输体积和首屏数字也是 React 最大，但那是桌面 Chrome、较旧版本的数据。
- 手机专门的数据没查到。

**聊天式长列表的现成库**

- React 选择最多：TanStack、react-virtuoso、virtua 都有贴底和往上插入的说明；还有专门做聊天的 @virtuoso.dev/message-list，但它收费，而且 EULA 限制用在面向开发者的项目里。
- Vue 和 Svelte 能用 virtua 和 TanStack。TanStack 的 chat 示例只有 React 版，Svelte 适配器的 Svelte 5 支持 issue 还没关。
- Solid 2 能用 virtua 0.56 和 @solid-primitives/virtual，但这两个的最新版都在 14 天内；今天能装的 @solid-primitives/virtual 1.0.1 还不支持不定高度。
- Lit 的 @lit-labs/virtualizer 是实验性的 Labs 包，往前插入有一个未关的 issue。
- Preact 没查到专用库。
- 不用框架时可以直接用 @tanstack/virtual-core。

**新旧和稳定**

- Solid 2.0.0 发于 2026-11-17，周边库还在跟进：@tanstack/solid-virtual 的 peer 仍是 Solid 1，vite-plugin-pwa 文档没写支持哪一版。
- Preact 11.0.0 发于 2026-09-30。
- React、Vue、Svelte、Lit 近 12 个月没有大版本。
- Lit 近 12 个月只发了 2 个版本；Svelte 发了 81 个。

**不经构建**

- Preact（htm）、Vue（CDN 浏览器版）、Lit（单文件 bundle）、Solid（`@solidjs/html`）有官方的不经构建用法；Svelte 没有；React 的 npm 包是 CommonJS。
- 但项目定了 TypeScript，浏览器不能直接跑 TS，所以无论选哪个，看板源码都至少要转换一步。
- 发布时带上 dist 的话，装的人不需要这些构建工具，这一点七个选项一样。

**开发时要装的东西**

- 最小应用的 node_modules 在 65.6–101.0 MiB 之间，包数 17–92 个。
- 大头是 TypeScript 7、rolldown、lightningcss 的原生程序，所有选项都有；框架本身的差别比这小。
- Preact 和 Solid 1 的插件用 Babel，包数最多。

**AI 评测**

- 有分框架数字的只有 React、Vue、Svelte、原生，而且结论随模型变：
  - Web-Bench 里四个模型中有三个 React 最高，DeepSeek-R1 是 React 和 Svelte 并列。
  - DesignBench 里 Claude-3.7 是 Vue 编译成功率最高，GPT-4o 是 React 最高。
  - WebCompass 的生成分三个模型都是原生最高（Claude-Opus-4.5 上原生 79.23、React 79.16，很接近）。
- Solid、Preact、Lit 没查到评测数据。
- 官方给 AI 的资料方面：Svelte 有官方 MCP 和 skills；Solid 2 把 skills 放进了 npm 包；Lit 没有 llms.txt。

## 三、构建工具

### 总表

| 工具 / 插件 | 最新版 | 发布日期 | 14 天内？（能装的版本） | 对 Vite 的要求（peerDependencies） | Node 要求（engines） | 近 12 个月大版本 |
|---|---|---|---|---|---|---|
| vite | 8.4.1 | 2026-12-02 | 是（8.3.8，2026-11-11） | — | `^20.19.0 \|\| >=22.12.0` | 8.0.0（2026-03-12） |
| rolldown（Vite 8 的打包器） | 1.4.0 | 2026-12-02 | 是（1.3.3）；vite 8.4.1 依赖 `~1.3.4`，vite 8.3.8 依赖 `~1.2.18`（实测装上 1.2.19） | — | `^20.19.0 \|\| >=22.12.0` | 1.0.0（2026-05-07） |
| esbuild | 0.28.2 | 2026-08-08 | 否 | Vite 8 里是可选的 peer（`peerDependenciesMeta.esbuild.optional`） | `>=18` | 0.x（0.28.0 发于 2026-04-02） |
| create-vite | 9.4.0 | 2026-11-26 | 是（9.3.4）；9.4.0 的模板在 14 天规定下装不上（实测） | — | `^20.19.0 \|\| >=22.12.0` | 9.0.0（2026-03-12） |
| @vitejs/plugin-react | 6.3.1 | 2026-12-02 | 是（6.3.0） | `^8.0.0`（只配 Vite 8） | `^20.19.0 \|\| >=22.12.0` | 6.0.0（2026-03-12） |
| @vitejs/plugin-react-swc | 4.3.3 | 2026-07-30 | 否 | `^4 \|\| ^5 \|\| ^6 \|\| ^7 \|\| ^8` | `^20.19.0 \|\| >=22.12.0` | 没有 |
| @preact/preset-vite | 2.10.6 | 2026-07-18 | 否 | `2.x` 到 `8.x` | 没写 | 没有 |
| @vitejs/plugin-vue | 6.1.1 | 2026-12-02 | 是（6.0.11） | `^5.0.0` 到 `^8.0.0` | `^20.19.0 \|\| >=22.12.0` | 没有（6.0.0 发于 2025-06-24） |
| @sveltejs/vite-plugin-svelte | 7.3.3 | 2026-12-03 | 是（7.3.1，2026-09-23） | `^8.0.0`（只配 Vite 8） | `^20.19 \|\| ^22.12 \|\| >=24` | 7.0.0（2026-02-23） |
| vite-plugin-solid（Solid 1 用） | 2.11.17 | 2026-11-18 | 否 | `^3` 到 `^9`；`solid-js ^1.7.2` | 没写 | 没有 |
| @solidjs/vite-plugin（Solid 2 用） | 3.0.1 | 2026-11-17 | 否 | `^8.0.0 \|\| ^9.0.0`；`solid-js ^2.0.0` | `>=22.12.0` | 3.0.0（2026-11-17，换了包名） |
| Lit | 不需要专门插件，模板只用 vite 和 typescript | — | — | — | — | — |
| vite-plugin-pwa | 2.0.0 | 2026-10-03 | 否 | `^3.1.0` 到 `^8.0.0` | `>=20.19.0` | 2.0.0（2026-10-03） |
| @rsbuild/core（并列参考） | 2.3.8 | 2026-12-03 | 是（2.3.3） | 不用 Vite，底层是 @rspack/core `~2.3.6` | `^20.19.0 \|\| >=22.12.0` | 2.0.0（2026-04-22） |

表的出处：

- **版本、日期、peerDependencies、engines**：都取自 npm 注册表，例如 [vite](https://registry.npmjs.org/vite)、[@vitejs/plugin-react](https://registry.npmjs.org/@vitejs/plugin-react)、[vite-plugin-pwa](https://registry.npmjs.org/vite-plugin-pwa)。
- **Vite 8 的说法**：Vite 8 于 2026-03-12 发布，原话「Vite 8 ships with Rolldown as its single, unified, Rust-based bundler」，并说「Vite 8 requires Node.js 20.19+, 22.12+」（[Vite 8 发布博客](https://vite.dev/blog/announcing-vite8)）。
- **构建用的打包器**：[Vite 入门页](https://vite.dev/guide/) 说构建时「bundles your code with Rolldown」。
- **维护情况**（默认分支最近一次提交）：
  - [vitejs/vite](https://github.com/vitejs/vite/commit/c126c33a8b) 2026-12-03
  - [rolldown](https://github.com/rolldown/rolldown/commit/ad9b1542ab) 2026-12-06
  - [vite-plugin-pwa](https://github.com/vite-pwa/vite-plugin-pwa/commit/073aafc290) 2026-12-01
  - [preset-vite](https://github.com/preactjs/preset-vite/commit/1ceda99e51) 2026-07-18
  - [solid-vite-plugin](https://github.com/solidjs/solid-vite-plugin/commit/cbc6ce2908) 2026-11-17
- **vite-plugin-pwa**：
  - 文档说插件会生成 web app manifest，并借助 workbox-build 生成 service worker 和注册脚本（[vite-pwa 指南](https://vite-pwa-org.netlify.app/guide/)）。
  - 2.0.0 的发布说明只列了一项带警告标记的改动：允许 @vite-pwa/assets-generator ^2.0.0 作为 peer（[v2.0.0](https://github.com/vite-pwa/vite-plugin-pwa/releases/tag/v2.0.0)）。
- **Rsbuild**：[官网](https://rsbuild.rs/)；React 官方「从零搭」页把 Rsbuild 和 Vite、Parcel 并列（[链接](https://react.dev/learn/build-a-react-app-from-scratch)）。vite-plugin-pwa 的 peer 只写了 vite。

本次实测加 vite-plugin-pwa 的代价（14 天规定下，在 vanilla-ts 模板上装 vite-plugin-pwa 2.0.0，用最简配置 `registerType:'autoUpdate'` 加一个 manifest）：

- **开发时**：包数从 17 个变成 339 个，node_modules 从 65.6 MiB 变成 137.0 MiB。
  - 用 npm 单独数 vite-plugin-pwa 2.0.0 的依赖，package-lock 有 389 条（含 peer）。
- **发布时**：dist 从 45,378 B 变成 61,991 B。新增的文件有：
  - `sw.js`：1,094 B，gzip 后 696 B
  - `workbox-*.js`：15,112 B，gzip 后 5,228 B
  - `registerSW.js`：134 B
  - `manifest.webmanifest`

### 后台怎么跑 TypeScript

Node 自带去类型直接跑 TS，下面引的是 [Node v26.13.1 文档：Modules: TypeScript](https://nodejs.org/docs/v26.13.1/api/typescript.html)。

- **现状**：标为「Stability: 2 - Stable」。v23.6.0 / v22.18.0 起默认开启，v25.2.0 / v24.12.0 起转为稳定，v26.0.0 删除了 `--experimental-transform-types` 参数。
- **不支持的写法**：只去掉类型，需要「把 TS 语法换成新 JS 代码」的写法会报错，比如 `enum`、带运行时代码的 `namespace`、构造函数里的参数属性、import 别名。装饰器也不转换。
- **不读 tsconfig**：原话「Node.js ignores tsconfig.json files」，所以 `paths` 这类设置不生效。文档建议想要完整支持就用 tsx 这类第三方包。
- **写法限制**：`import` 必须写 `.ts` 扩展名；不支持 `.tsx`；拒绝处理 `node_modules` 里的 TS 文件。
- **本仓库现状**：package.json 里已经用 `node tools/check-*.ts` 直接跑 TS（仓库根目录 package.json 的 scripts）。

tsx 和 tsdown：

- **tsx**：4.23.15，2026-09-20 发布。npm 描述是「Node.js enhanced with esbuild to run TypeScript & ESM files」，依赖 esbuild `~0.28.0`。用 npm 数依赖，package-lock 有 29 条，其中 27 条是各平台的 esbuild 原生程序。engines `>=18.0.0`（[npm 注册表](https://registry.npmjs.org/tsx)、[仓库](https://github.com/privatenumber/tsx)，默认分支最近一次提交 2026-09-25）。
- **tsdown**：0.23.8，2026-12-02 发布，在 14 天内；今天能装 0.23.7（2026-11-06）。
  - 官网标题是「The Elegant Bundler for Libraries」（[tsdown.dev](https://tsdown.dev)）。
  - 还在 0.x，近 12 个月从 0.18 升到 0.23。
  - engines 是 `^22.18.0 || ^24.11.0 || >=26.0.0`（[npm 注册表](https://registry.npmjs.org/tsdown)）。

### 给别人装和以后升级

- **Node 要求**：Vite 8 和上表各官方插件的 engines 都包括 Node 26，项目的 Node 26.13.1 都满足。
  - 下限最高的是 @solidjs/vite-plugin（`>=22.12.0`，不支持 Node 20）；@preact/preset-vite 和 vite-plugin-solid 没写 engines。
  - tsdown 要求 22.18+、24.11+ 或 26+。
- **只在要构建时才相关的事**：
  - 原生程序：vite 8.4.1 的 package-lock 有 42 条，其中 29 条是各平台的原生程序（rolldown、lightningcss 等）。只有在装的人那边构建时，才会去下载这些对应平台的程序；发布 dist 时不需要。
  - TypeScript 7 也是按平台分发的原生程序，实测在 Linux x64 上约 27 MiB。
- **Vite 的发版节奏**：原话「Vite does not have a fixed release cycle」。补丁版通常每周一次，小版本通常两个月一次，大版本「generally follow the Node.js EOL schedule」，大约一年一次（[Releases](https://vite.dev/releases)）。
  - npm 上的实际时间：6.0.0 发于 2024-11-26，7.0.0 发于 2025-06-24，8.0.0 发于 2026-03-12。
- **Vite 的支持政策**（同一页）：
  - 当前小版本 8.4 收常规修复。
  - 上一个大版本的最新小版本 7.3，以及上一个小版本 8.3，收重要修复和安全补丁。
  - 再往前的 6.4 和 8.2 只收安全补丁。
  - 更旧的不再支持。
- **迁移指南**：[Migration from v7](https://vite.dev/guide/migration)，默认浏览器目标从 Chrome 107 升到 111，从 Safari 16.0 升到 16.4 等。
- **插件和 Vite 大版本的绑定**：
  - @vitejs/plugin-react 6.x 和 @sveltejs/vite-plugin-svelte 7.x 只接受 Vite 8。所以 Vite 升大版本时，这两个插件也要跟着换大版本：Vite 8.0.0 和 plugin-react 6.0.0 是同一天发的。
  - @vitejs/plugin-vue、@preact/preset-vite、vite-plugin-pwa 的 peer 同时接受好几个 Vite 大版本。
  - @solidjs/vite-plugin 已经写上了 `^9.0.0`。npm 上还没有 Vite 9 的版本。
- **14 天规定的影响**：
  - 今天（2026-12-06）最新的 vite 8.4.x 和 create-vite 9.4.0 都装不上。
  - 用 create-vite 9.4.0 生成的项目，在 14 天规定下直接安装会失败（实测）。
  - 用 9.3.4 生成的能装上，装上的是 vite 8.3.8。

### 取舍

下面只列事实层面的此长彼短，不推荐。

**Vite 8**

- 构建只用一个打包器 Rolldown，esbuild 变成可选。
- 有成文的发版节奏和支持政策：大约一年一个大版本；当前大版本之外，上一个大版本收重要修复和安全补丁，再上一个只收安全补丁。
- 部分官方插件只认当前大版本，升级时要一起换。

**Rsbuild**

- 是另一条路，React 官方文档把它和 Vite 并列。
- 但 vite-plugin-pwa 和本次实测用的官方 create-vite 模板都是 Vite 专用的。Rsbuild 这边对应的做法本次没查。

**后台跑 TS**

- **Node 自带**：不用装任何包，Node 文档标为稳定。代价是不能用 `enum` 等需要转换的写法，不读 tsconfig，`import` 要写 `.ts`。
- **tsx**：支持完整 TS，多一个依赖（带 esbuild 原生程序）。最近一版发于 2026-09-20。
- **tsdown**：定位是给库打包的工具，还在 0.x，近 12 个月出了 6 个小版本。

**发布方式**

- 发 dist 的话，装的人只需要 Node 和后台，看板这边不需要构建工具。代价是每次改看板都要先构建再发布。
- 发源码让装的人自己构建的话，要装 65–137 MiB 的开发依赖和各平台原生程序。

**14 天规定**

- 这批工具更新很勤：vite 近 12 个月 55 个稳定版，rolldown 40 个。
- 今天很多最新版都在 14 天内，官方脚手架的最新模板因此装不上。

### 第二、三部分出处

npm 注册表（版本、日期、peerDependencies、engines、许可证）：

- 框架：https://registry.npmjs.org/react 、https://registry.npmjs.org/react-dom 、https://registry.npmjs.org/preact 、https://registry.npmjs.org/vue 、https://registry.npmjs.org/svelte 、https://registry.npmjs.org/solid-js 、https://registry.npmjs.org/@solidjs/web 、https://registry.npmjs.org/@solidjs/html 、https://registry.npmjs.org/lit 、https://registry.npmjs.org/htm
- 构建工具和插件：https://registry.npmjs.org/vite 、https://registry.npmjs.org/rolldown 、https://registry.npmjs.org/esbuild 、https://registry.npmjs.org/create-vite 、https://registry.npmjs.org/@vitejs/plugin-react 、https://registry.npmjs.org/@vitejs/plugin-react-swc 、https://registry.npmjs.org/@preact/preset-vite 、https://registry.npmjs.org/@vitejs/plugin-vue 、https://registry.npmjs.org/@sveltejs/vite-plugin-svelte 、https://registry.npmjs.org/vite-plugin-solid 、https://registry.npmjs.org/@solidjs/vite-plugin 、https://registry.npmjs.org/vite-plugin-pwa 、https://registry.npmjs.org/@rsbuild/core
- 后台跑 TS：https://registry.npmjs.org/tsx 、https://registry.npmjs.org/tsdown
- 虚拟滚动库：https://registry.npmjs.org/@tanstack/virtual-core 、https://registry.npmjs.org/@tanstack/react-virtual 、https://registry.npmjs.org/virtua 、https://registry.npmjs.org/react-virtuoso 、https://registry.npmjs.org/@virtuoso.dev/message-list 、https://registry.npmjs.org/vue-virtual-scroller 、https://registry.npmjs.org/@lit-labs/virtualizer 、https://registry.npmjs.org/@solid-primitives/virtual 、https://registry.npmjs.org/@humanspeak/svelte-virtual-chat
- 其他：https://registry.npmjs.org/@sveltejs/mcp

官方发布记录：

- 框架：https://github.com/facebook/react/releases 、https://github.com/preactjs/preact/releases 、https://github.com/vuejs/core/releases 、https://github.com/sveltejs/svelte/releases 、https://github.com/solidjs/solid/releases 、https://github.com/solidjs/solid/releases/tag/solid-js@2.0.0 、https://github.com/lit/lit/releases
- 工具：https://github.com/vitejs/vite/releases 、https://github.com/vite-pwa/vite-plugin-pwa/releases/tag/v2.0.0
- 跑分：https://github.com/krausest/js-framework-benchmark/releases/tag/chrome158

源码（钉在 tag）：

- https://github.com/facebook/react/blob/v19.3.1/packages/react/npm/index.js#L1-L7
- https://github.com/solidjs/solid/blob/solid-js@2.0.5/packages/html/README.md#L3-L22
- https://github.com/vitejs/vite/blob/create-vite@9.3.4/packages/create-vite/template-solid-ts/package.json#L12-L18
- https://github.com/vitejs/vite/blob/create-vite@9.4.0/packages/create-vite/template-solid-ts/package.json#L12-L19
- https://github.com/vitejs/vite/blob/create-vite@9.4.0/packages/create-vite/template-vanilla-ts/package.json#L13
- https://github.com/vitejs/vite/blob/create-vite@9.3.4/packages/create-vite/template-vue-ts/package.json#L18-L20

官方文档：

- **React**：
  - https://react.dev/community/versioning-policy
  - https://react.dev/reference/react/createElement
  - https://react.dev/learn/installation
  - https://react.dev/learn/build-a-react-app-from-scratch
  - https://react.dev/blog/2026/09/09/react-19-3
  - https://react.dev/blog/2026/02/24/the-react-foundation
  - https://react.dev/blog/2024/04/25/react-19-upgrade-guide
- **Preact**：
  - https://preactjs.com/
  - https://preactjs.com/guide/v11/no-build-workflows/
  - https://preactjs.com/guide/v11/upgrade-guide
- **Vue**：
  - https://vuejs.org/guide/quick-start.html
  - https://vuejs.org/about/releases.html
- **Svelte**：
  - https://svelte.dev/docs/svelte/overview
  - https://svelte.dev/docs/svelte/v5-migration-guide
  - https://svelte.dev/docs/kit/service-workers
  - https://svelte.dev/blog/whats-new-in-svelte-december-2026
  - https://svelte.dev/blog/sveltekit-3-is-here
- **Solid**：
  - https://docs.solidjs.com/migration/from-solid-1/
- **Lit**：
  - https://lit.dev/
  - https://lit.dev/docs/getting-started/
  - https://lit.dev/docs/tools/requirements/
  - https://lit.dev/docs/releases/upgrade/
  - https://lit.dev/blog/2025-10-14-openjs/
- **Vite**：
  - https://vite.dev/guide/
  - https://vite.dev/guide/build
  - https://vite.dev/guide/migration
  - https://vite.dev/releases
  - https://vite.dev/blog/announcing-vite8
- **vite-plugin-pwa**：
  - https://vite-pwa-org.netlify.app/guide/
  - https://vite-pwa-org.netlify.app/frameworks/
  - https://vite-pwa-org.netlify.app/frameworks/react
  - https://vite-pwa-org.netlify.app/frameworks/preact
  - https://vite-pwa-org.netlify.app/frameworks/vue
  - https://vite-pwa-org.netlify.app/frameworks/svelte
  - https://vite-pwa-org.netlify.app/frameworks/solidjs
  - https://vite-pwa-org.netlify.app/frameworks/nuxt
- **Next.js**：
  - https://nextjs.org/docs/app/guides/progressive-web-apps
- **Node**：
  - https://nodejs.org/docs/v26.13.1/api/typescript.html
- **TypeScript**：
  - https://www.typescriptlang.org/docs/handbook/2/basic-types.html
- **其他工具**：
  - https://rsbuild.rs/
  - https://tsdown.dev
  - https://github.com/privatenumber/tsx

虚拟滚动库：见「聊天式长列表能用的库」表下的 1–21 号出处，以及：

- https://tanstack.com/virtual/latest/docs/chat
- https://github.com/TanStack/virtual/issues/866
- https://virtuoso.dev/pricing/
- https://virtuoso.dev/message-list/licensing/
- https://virtuoso.dev/message-list-eula/

跑分：

- https://krausest.github.io/js-framework-benchmark/2026/chrome158.html
- https://github.com/krausest/js-framework-benchmark

AI 评测和资料：

- 论文：
  - https://arxiv.org/abs/2505.07473
  - https://github.com/bytedance/web-bench
  - https://arxiv.org/abs/2506.06251
  - https://arxiv.org/abs/2604.18224
  - https://arxiv.org/abs/2611.01383
  - https://arxiv.org/abs/2610.34418
- 第三方：
  - https://nolanlawson.com/2026/10/28/the-ai-cost-of-javascript-frameworks/
  - https://github.com/nolanlawson/agent-framework-benchmark
  - https://github.com/nolanlawson/agent-framework-benchmark-results
- 只测一种框架的评测：
  - https://arena.ai/blog/webdev-arena
  - https://nextjs.org/evals
  - https://github.com/sveltejs/ai
  - https://github.com/angular/web-codegen-scorer
- 框架官方给 AI 的资料：
  - React：https://react.dev/llms.txt 、https://react.dev/reference/dev-tools/react-devtools-cdt-mcp
  - Vue：https://vuejs.org/llms.txt 、https://vuejs.org/llms-full.txt
  - Svelte：https://svelte.dev/llms.txt 、https://svelte.dev/llms-full.txt 、https://svelte.dev/docs/ai/overview 、https://github.com/sveltejs/ai-tools
  - Solid：https://docs.solidjs.com/llms.txt 、https://www.solidjs.com/llms.txt 、https://docs.solidjs.com/guides/ai-tools
  - Preact：https://preactjs.com/llms.txt 、https://preactjs.com/llms-full.txt
  - Vite：https://vite.dev/llms.txt

## 四、TanStack

查询日期 2026-12-06。npm 数据是当天 20:30 UTC 前后用 `npm view <包> dist-tags --json`、`npm view <包> time --json` 取的。「14 天内？」的意思是：按 pnpm 14 天规定（`minimumReleaseAge=20160` 分钟），这个版本今天还装不上。这次实测 pnpm 算出来的截止时刻是 2026-11-22 20:35 UTC，早于这个时刻发布的版本才能装。括号里写的是今天能装上的最高版本。有两个版本恰好在 11-22 当天发布、离截止只差几十分钟，表里单独注了。

「近 12 个月版本数」只数 2025-12-06 到 2026-12-06 之间发布的正式版本号（不带 -beta、-rc 之类后缀）。「依赖数」的数法：在新建空目录里跑 `npm install <包> --package-lock-only --ignore-scripts`，数 package-lock 里 `packages` 的条目，去掉根目录和包自己。npm 会把必需的 peer 依赖（比如 react）一起算进去，表里单独注了 peer 有几个。

### 总表

| 包 | 最新稳定版 | 发布日期 | 14 天内？（今天能装的最高版） | 近 12 个月版本数 | 依赖数（直接 / 连带总数） | 许可证 |
|---|---|---|---|---|---|---|
| @tanstack/react-query | 5.108.6 | 2026-12-06 | 是（5.108.3，2026-11-22 20:09 UTC，刚满 14 天） | 83 | 1 / 2（含 peer react 1 个） | MIT |
| @tanstack/query-core | 5.108.6 | 2026-12-06 | 是（5.108.3，2026-11-22 20:09 UTC） | 80 | 0 / 0 | MIT |
| @tanstack/react-router | 1.171.0 | 2026-12-05 | 是（1.170.46，2026-10-22） | 189 | 4 / 12（含 peer 3 个：react、react-dom、scheduler） | MIT |
| @tanstack/router-core | 1.172.0 | 2026-12-05 | 是（1.171.39，2026-10-22） | 157 | 4 / 4 | MIT |
| @tanstack/router-plugin（按文件自动生成路由的构建插件，可不用） | 1.170.1 | 2026-12-05 | 是（1.169.0，2026-11-08） | 219 | 9 / 63 | MIT |
| @tanstack/react-virtual | 3.14.32 | 2026-12-03 | 是（3.14.28，2026-11-22 17:58 UTC） | 47 | 1 / 4（含 peer 3 个） | MIT |
| @tanstack/virtual-core | 3.19.17 | 2026-12-03 | 是（3.19.13，2026-11-22 17:57 UTC） | 46 | 0 / 0 | MIT |
| @tanstack/react-start | 1.170.1 | 2026-12-05 | 是（1.169.7，2026-11-19；本次实测能装上） | 320 | 9 / 109（含 peer 3 个、平台二进制可选包 11 个；不含 vite） | MIT |
| nitro（用 Vite 构建、在 Node 上运行 Start 时，官方文档指定的部署层） | 无 3.x 正式版：npm 的 `latest` 标签指向 3.0.261103-rc | 2026-11-03 | 否 | 0 个正式版（期间发了 11 个 beta/rc） | 6 / 6 | MIT |

补充：
- 按 14 天规定算出的「能装版本」，对 react-start 1.169.7 和 react-router 1.170.46 做了实测：在 `pnpm install --config.minimumReleaseAge=20160` 下装成功，也能正常构建。依赖数换成这些能装的版本，数出来和上表一样（react-start 110、react-router 13、react-query 3、react-virtual 5，都含包自己）。
- 在今天之前的时刻查，react-query 能装的最高版会是 5.108.2（2026-11-20），react-virtual 会是 3.14.26（2026-11-03）。
- 出处：[npm @tanstack/react-query](https://www.npmjs.com/package/@tanstack/react-query)、[npm @tanstack/react-router](https://www.npmjs.com/package/@tanstack/react-router)、[npm @tanstack/react-virtual](https://www.npmjs.com/package/@tanstack/react-virtual)、[npm @tanstack/react-start](https://www.npmjs.com/package/@tanstack/react-start)、[npm nitro](https://www.npmjs.com/package/nitro)。nitro 的 3.0.0 在 npm 上已标为废弃，提示改用 3.0.1，但 3.0.1 只发过 alpha。

### 看板这边：Query、Router、Virtual

#### TanStack Query（取数据、缓存数据）

- **跟 React 的搭配**：`@tanstack/react-query` 5.108.6 的 peerDependencies 是 `react: ^18 || ^19`（[package.json L81-L84](https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/packages/react-query/package.json#L81-L84)）。
- **别的框架的适配包**：都在官方 TanStack/query 仓库里，由官方维护（[仓库 packages 目录](https://github.com/TanStack/query/tree/d03679b8f634106d013b7ebafcfaaa44116a8667/packages)）。
  - Preact：`@tanstack/preact-query` 5.108.6。
  - Vue：`@tanstack/vue-query` 5.108.6，支持 Vue 2.6+ 和 3.3+。
  - Solid：`@tanstack/solid-query` 5.108.6。
  - Svelte：`@tanstack/svelte-query` 6.4.9，要求 Svelte ^5.25。
  - Angular：`@tanstack/angular-query` 5.108.6，2026-09-21 起以这个包名发布，要求 Angular >=20.1。
  - Lit：`@tanstack/lit-query` 0.2.46。官方文档写明它「目前是实验性的，v0.1」（[lit/overview.md L6](https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/docs/framework/lit/overview.md?plain=1#L6)）。
- **往上翻加载旧内容**：`useInfiniteQuery` 支持两个方向翻页，往前翻用 `getPreviousPageParam` / `fetchPreviousPage` / `hasPreviousPage`。还可以用 `maxPages` 限制缓存里最多留几页（[infinite-queries.md L122-L134、L214-L227](https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/docs/framework/react/guides/infinite-queries.md?plain=1#L122-L134)）。
- **流式数据进缓存**：
  - 有 `experimental_streamedQuery`，名字前缀就写着「实验性」（[index.ts L51](https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/packages/query-core/src/index.ts#L51)）。它接一个异步迭代器（AsyncIterable），把收到的每一块追加成数组放进缓存。源码注释写明：流不结束，这个查询就一直处在「正在取数据」的状态（[streamedQuery.ts L53-L73](https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/packages/query-core/src/streamedQuery.ts#L53-L73)）。
  - Query 本身不管 SSE 连接、序号、断线补发。在官方 docs 目录里搜 websocket、EventSource、server-sent，零结果。
  - TanStack Virtual 的官方聊天示例是自己调 `setQueryData`，把流式回复一条条写进 `useInfiniteQuery` 的缓存（[examples/react/chat/src/queries.ts L33-L48](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/examples/react/chat/src/queries.ts#L33-L48)）。

#### TanStack Router（页面路由）

- **跟 React 的搭配**：`@tanstack/react-router` 1.171.0 要求 `react` / `react-dom` >=18（[package.json L124-L127](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/react-router/package.json#L124-L127)），Node 要求 `>=20.19`。
- **别的框架**：官方仓库里有 `@tanstack/solid-router` 1.170.44 和 `@tanstack/vue-router` 1.170.43。但官方文档目录只列了 React 和 Solid 两个框架，Vue 没有文档（[docs/router/config.json](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/router/config.json)）。
- **纯单页应用（不做服务器端渲染）**：支持。Router 本身就是浏览器里的路由，官方安装指南按 Vite、Rspack、Webpack、esbuild 分别给出纯前端用法（[with-vite](https://tanstack.com/router/latest/docs/framework/react/installation/with-vite)）。服务器端渲染是另外一篇指南，不是必选项（[ssr.md](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/router/guide/ssr.md)）。官方脚手架也有 `--router-only` 选项（`npx @tanstack/cli@0.72.16 create --help` 的输出里写着「不带 TanStack Start 的文件路由」）。
- **用 Zod 4 校验查询参数**：支持，直接把 Zod 4 的 schema 交给 `validateSearch`，不需要适配包（[search-params.md L218-L233](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/router/guide/search-params.md?plain=1#L218-L233)）。原因是 Router 认 Standard Schema 接口（[validators.ts L1-L10](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/router-core/src/validators.ts#L1-L10)）。另有一个 `@tanstack/zod-adapter` 1.167.0，但它的 peer 要求是 `zod ^3.23.8`，只给 Zod 3 用（[package.json L84](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/zod-adapter/package.json#L84)）。

#### TanStack Virtual（长列表只渲染看得见的部分，重点看聊天式长对话）

- **跟 React 的搭配**：`@tanstack/react-virtual` 支持 React 16.8 到 19（[package.json L70-L73](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/packages/react-virtual/package.json#L70-L73)）。
- **别的框架**：官方仓库里有 Vue、Solid、Svelte、Angular、Lit、Marko 的适配包（vue-virtual 3.13.58、solid-virtual 3.13.59、svelte-virtual 3.13.58、angular-virtual 6.1.18、lit-virtual 3.15.9、marko-virtual 3.16.18），都是官方维护。
- **聊天式列表有现成支持**：官方有专门的 Chat 指南（[docs/chat.md](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/docs/chat.md)、[tanstack.com 页面](https://tanstack.com/virtual/latest/docs/chat)）和 React 聊天示例（[examples/react/chat](https://github.com/TanStack/virtual/tree/35112b84bb857917925c47486ecc294a43f185aa/examples/react/chat)）。三个需求都写了：
  - **高度不固定**：每条消息挂上 `measureElement` 实测高度，配合 `estimateSize` 先估一个值（[chat.md L74-L95](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/docs/chat.md?plain=1#L74-L95)）。
  - **贴底跟随新消息**：`anchorTo: 'end'` 加 `followOnAppend: true`。新消息来了，只有本来就停在底部的人会被带下去；往上翻着看历史的人不会被拉走。离底部多近算「在底部」，由 `scrollEndThreshold` 决定。正在流式变长的最后一条也会保持贴底（[chat.md L54-L76](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/docs/chat.md?plain=1#L54-L76)）。
  - **往上插入旧内容时位置不跳**：`anchorTo: 'end'` 模式下，插入前先记住屏幕上那条消息，插入后找回同一条，再把滚动位置补回去。前提是用 `getItemKey` 给每条消息一个稳定 id，文档明说不能用序号当 key（[chat.md L38-L52](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/docs/chat.md?plain=1#L38-L52)）。
  - 另有 `scrollToEnd()`、`isAtEnd()` 可以做「回到最新」按钮（[chat.md L128-L146](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/docs/chat.md?plain=1#L128-L146)）。官方示例把 `useInfiniteQuery` 往前翻页和 `useVirtualizer` 的 `anchorTo: 'end'` 组合在一起用（[main.tsx L224-L250](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/examples/react/chat/src/main.tsx#L224-L250)）。
- **这套功能是什么时候加的**：virtual-core 3.16.0（2026-05-25）才加入 `anchorTo: 'end'`、`followOnAppend` 等。3.16.1 修了「往上插入时跳一帧」（[CHANGELOG L287-L303](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/packages/virtual-core/CHANGELOG.md?plain=1#L287-L303)）。之后的 3.16 到 3.19.17 修了很多滚动问题，大多和 Safari、iOS 的滚动行为有关。
- **官方 issue 里还开着的限制**（查询日期 2026-12-06，在 TanStack/virtual 搜 anchorTo、prepend、chat）：
  - [#1415](https://github.com/TanStack/virtual/issues/1415)：如果同一次更新里，屏幕上作为锚点的那条消息被删掉或合并了，往上插入时就不补偿，阅读位置会跳。
  - [#1398](https://github.com/TanStack/virtual/issues/1398)：桌面 Safari 上，用滚轮往上滚时如果插入旧消息，列表会跳几千像素。3.19.14 合入了针对 WebKit 滚轮的修复 #1400（[CHANGELOG L33](https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/packages/virtual-core/CHANGELOG.md?plain=1#L33)），但这个 issue 仍开着。
  - [#1297](https://github.com/TanStack/virtual/issues/1297)：滚动区域本身变矮时（比如上方冒出一条横幅），贴底会丢。
  - [#1366](https://github.com/TanStack/virtual/issues/1366)：只改 `paddingStart` 时，阅读位置保不住。
  - [#1406](https://github.com/TanStack/virtual/issues/1406)、[#1410](https://github.com/TanStack/virtual/issues/1410)：WebKit 上滚轮和平滑滚动叠在一起时的边角问题。
  - [#1267](https://github.com/TanStack/virtual/issues/1267)：只影响 Marko 适配包。

#### 跟接口层的现成配合

| 接口层 | 配合包 | 版本（日期） | 14 天内？（能装的版本） | 官方/第三方 | 支持的 Query 大版本 | 流式数据进 Query 缓存 |
|---|---|---|---|---|---|---|
| oRPC | `@orpc/tanstack-query` | 1.17.3（2026-12-01） | 是（1.16.4，2026-11-19） | 官方（oRPC 仓库）；另有 2.0.0-beta.55 在 `beta` 标签 | v5（peer `@tanstack/query-core >=5.80.2`）；文档说 Query 支持的框架它都支持 | 有，两个都带 `experimental_` 前缀：`experimental_streamedOptions` 把事件累积成数组（可设 `maxChunks` 只留最近几块），`experimental_liveOptions` 只留最新一条。底层是 oRPC 的 Event Iterator，即 SSE，服务端能拿到 `lastEventId` 续传 |
| ts-rest | `@ts-rest/react-query`（用 v5 时 import `@ts-rest/react-query/v5`） | 3.52.1（2025-03-04） | 否 | 官方，但仓库已于 2026-10-26 归档，README 写明「不再维护，没有计划中的发布，包括修 bug 和安全更新」 | v4、v5（peer `^4 \|\| ^5`）；peer react 只到 `^18`，peer zod 是 `^3.22.3` | 没查到。在仓库 `libs` 目录搜 text/event-stream、EventSource、ReadableStream，零结果。npm 上没有 `@ts-rest/tanstack-query` 这个包（E404） |
| tRPC | `@trpc/tanstack-react-query` | 11.36.6（2026-12-06） | 是（11.29.7，2026-11-21） | 官方（tRPC 仓库）。旧的 `@trpc/react-query` 只修 bug，下个大版本删除 | v5（peer `@tanstack/react-query ^5.106.0`），只支持 React | 有两种。一种是返回 async generator 的查询，经 `httpBatchStreamLink` 流进 `experimental_streamedQuery`。另一种是订阅（`httpSubscriptionLink` 走 SSE，或者走 `wsLink`），用 tRPC 自己的 `useSubscription`，不进 Query 缓存 |
| Hono / @hono/zod-openapi | 官方没有配合包 | — | — | Hono 官方文档「Hono Stacks」页里是直接用 `hc` 客户端手写 `useQuery` | — | 没查到官方做法 |
| Hono（第三方） | `hono-rpc-query` | 3.1.0（2026-11-24） | 是（3.0.0，2026-07-27） | 第三方，个人维护 | v5（peer `^5.75.5`），只支持 React | 没查到；npm 上的 README 还写着暂不支持 `infiniteQueryOptions` |
| Hono（第三方） | `hono-tanstack-query` | 0.0.3（`latest` 标签；同日还发了 0.1.0，都在 2026-03-08） | 否 | 第三方 | peer `>=5.0.0` | 没查到 |

出处：
- oRPC：[Tanstack Query 集成文档 L8、L98-L131](https://github.com/middleapi/orpc/blob/329095373ef72b882d6f91b07cecaa920812d3e3/apps/content/docs/integrations/tanstack-query.md?plain=1#L98-L131)、[Event Iterator (SSE) L8](https://github.com/middleapi/orpc/blob/329095373ef72b882d6f91b07cecaa920812d3e3/apps/content/docs/event-iterator.md?plain=1#L8)、[stream-query.ts](https://github.com/middleapi/orpc/blob/329095373ef72b882d6f91b07cecaa920812d3e3/packages/tanstack-query/src/stream-query.ts)。
- ts-rest：[README 维护状态](https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/README.md?plain=1#L1-L11)、[React Query v5 文档](https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/docs/content/docs/client/react-query-v5.mdx)。
- tRPC：[概览页](https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/www/v11/docs/client/tanstack-react-query.md)、[usage.md L234-L241、L738-L742](https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/www/v11/docs/client/tanstack-react-query/usage.md?plain=1#L234-L241)。
- Hono：[Hono Stacks L127 起](https://github.com/honojs/website/blob/702ff521208f3a15377d5d39d8bc007ecf4a413e/docs/concepts/stacks.md?plain=1#L127)。
- npm：[@orpc/tanstack-query](https://www.npmjs.com/package/@orpc/tanstack-query)、[@ts-rest/react-query](https://www.npmjs.com/package/@ts-rest/react-query)、[@trpc/tanstack-react-query](https://www.npmjs.com/package/@trpc/tanstack-react-query)、[hono-rpc-query](https://www.npmjs.com/package/hono-rpc-query)、[hono-tanstack-query](https://www.npmjs.com/package/hono-tanstack-query)。

### TanStack Start 能不能当整个后台

#### 1. 版本、是否正式版、底层、依赖

- **版本**：`@tanstack/react-start` 最新是 1.170.1（2026-12-05），近 12 个月发了 320 个版本。按 14 天规定今天能装的是 1.169.7（2026-11-19）。
- **正式版**：Start 的版本号一直跟着 Router 走 1.x，所以「1.0 正式版」要看官方发布记录怎么说。官方 CHANGELOG 和 GitHub Release 在 **1.169.0（2026-10-12）** 写明「TanStack Start is stable」（[react-start CHANGELOG L117-L121](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/react-start/CHANGELOG.md?plain=1#L117-L121)、[GitHub Release](https://github.com/TanStack/router/releases/tag/%40tanstack%2Freact-start%401.169.0)）。迁移说明原文是「`@tanstack/react-start` 1.169 is the first stable release of TanStack Start」（[migrate-from-release-candidate.md L7](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/migrate-from-release-candidate.md?plain=1#L7)）。到今天，正式版发布不到两个月。另外 npm 上的 `rc` 标签还指着 1.169.6，不影响 `latest`。
- **底层**：Start 本身是 Vite 插件（要求 `vite >=8.0.0`），也可以用 Rsbuild 插件（[react-start package.json L173-L178](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/react-start/package.json#L173-L178)）。服务端入口是一个「收一个 Request、返回一个 Response」的 fetch 处理函数（[server-entry-point.md L5-L22](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-entry-point.md?plain=1#L5-L22)）。用 Vite 构建、跑在 Node 上时，官方部署文档让你装 Nitro 的 Vite 插件 `nitro/vite`，并提示这个插件「仍在积极开发中」（[hosting.md L244-L266、L293-L310](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/hosting.md?plain=1#L244-L310)）。Nitro 3 在 npm 上还没有正式版，`latest` 是 3.0.261103-rc；官方脚手架生成的项目钉的是 3.0.260610-beta。
- **依赖和许可证**：react-start 有 9 个直接依赖，连带共 109 个包。这个数含 peer 3 个、lightningcss 的各平台二进制可选包 11 个，不含 vite。官方脚手架生成的最小项目（React + Vite + Nitro，含 TypeScript 等开发依赖）pnpm-lock 里有 173 个包。全部是 MIT 许可证。
- **Node 版本要求**：react-start 要求 `node >=22.12.0`（[package.json L159-L161](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/react-start/package.json#L159-L161)），vite 8 要求 `^20.19.0 || >=22.12.0`，nitro 3.0.261103-rc 要求 `>=22.22.0`。本次在 Node 26.13.1 上构建和运行都正常。

#### 2. 服务器函数、服务器路由，和 Zod 清单、OpenAPI、命令行工具、oRPC

- **服务器函数**（`createServerFn`）可以挂 Zod schema：用 `.validator(schema)` 校验输入，类型自动推导（[server-functions.md L178-L197](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-functions.md?plain=1#L178-L197)）。但有三点限制：
  - 只有输入校验。输出类型来自处理函数的返回值，没有输出 schema。
  - 地址是自动生成的 `/_serverFn/<id>`，id 默认是 SHA256 哈希值。自定义 id 的功能文档标的是实验性（[L419-L432](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-functions.md?plain=1#L419-L432)）。
  - 官方原话：服务器函数是给 Start 应用自己调用的，要让应用外部调用就用服务器路由（[L25](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-functions.md?plain=1#L25)）。
- **服务器路由**（`createFileRoute(...)({ server: { handlers } })`）：处理函数直接拿到原始 Request，返回 Response。文档里没有内建的 schema 校验（[server-routes.md L14-L22](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-routes.md?plain=1#L14-L22)）。
- **生成 OpenAPI 接口说明书**：
  - 官方：没有。在 TanStack/router 仓库的 docs 和 packages 里搜 openapi、swagger，零结果；搜官方 issue 也没有相关功能。
  - 第三方：没查到。在 npm 搜了「tanstack start openapi」「createServerFn openapi」，又试了 tanstack-start-openapi 等包名，都没有。
- **生成命令行工具**：官方和第三方都没查到。
- **跟 oRPC 组合**：oRPC 官方文档有「TanStack Start Adapter」一页。做法是把 oRPC 的处理器挂在 Start 的一条服务器路由 `/api/rpc/$` 下，挂的可以是 `RPCHandler`，也可以是生成 OpenAPI 用的 `OpenAPIHandler`（[oRPC tanstack-start.md L12、L32、L48](https://github.com/middleapi/orpc/blob/329095373ef72b882d6f91b07cecaa920812d3e3/apps/content/docs/adapters/tanstack-start.md?plain=1#L12-L48)）。也就是说，走这条路时 OpenAPI 是 oRPC 生成的，不是 Start 生成的。
- **跟 tRPC 组合**：tRPC 官方也有「Set up with TanStack Start」一页，以及一个 TanStack Start + SSE 聊天示例（[tRPC tanstack-start.md](https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/www/v11/docs/client/tanstack-react-query/tanstack-start.md?plain=1#L10-L18)）。

#### 3. 能不能作为常驻进程，长期订阅外部事件、做别的后台工作

- **运行时模型**：Start 只提供按请求处理的 fetch 函数，进程由部署层管。按官方 Node 做法（Nitro 的 `node-server` 预设），构建出来是一个常驻的 Node HTTP 服务（本次实测，见第 5 条）。官方文档提醒：在边缘运行时上，模块顶层的代码在模块加载时就跑了，不在每次请求时跑（[execution-model.md L197-L213](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/execution-model.md?plain=1#L197-L213)）。
- **TanStack 官方文档有没有写**：服务器启动钩子、后台任务、定时任务、长连接、SSE 推送，都没写。在 Start 文档、示例、e2e 目录里搜 startup、background、cron、setInterval、text/event-stream、EventSource、websocket，没有相关内容。官方只写了「从服务器函数流式返回数据」：用 ReadableStream 或 async generator，类型安全（[streaming-data-from-server-functions.md L5-L9、L71-L86](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/streaming-data-from-server-functions.md?plain=1#L5-L86)）。这是一次请求、一条流，文档里没有事件 id、断线重连、补发这些内容。
- **靠 Nitro 做**（出处是 Nitro 官方文档，不是 TanStack 文档）：
  - Nitro 的运行时插件「在服务器启动时执行一次」，放在 `plugins/` 目录里会自动注册。另有 `shutdown`、`close` 等关闭钩子（[Nitro Plugins](https://nitro.build/docs/plugins)）。
  - Nitro 的 Tasks 文档写明「目前是实验性的」。要开 `experimental.tasks`，可以用 `scheduledTasks` 按 cron 表达式定时跑，Node 的 `node_server` 预设支持（[Nitro Tasks](https://nitro.build/docs/tasks)）。
  - 用 Vite 插件形式时，要在 `vite.config.ts` 旁边另放一个 `nitro.config.ts`，在里面设 `serverDir`（[Nitro Quick Start](https://nitro.build/docs/quick-start)）。
- **本次实测**：在脚手架项目里加了 `nitro.config.ts`（`serverDir: './server'`）和 `server/plugins/startup.ts`。构建后用 `node` 启动：插件在启动时跑了一次，里面的 `setInterval` 每秒持续触发，页面请求正常返回 200。插件里挂的 `close` 钩子，在进程收到 SIGTERM 退出时没有看到输出，原因没有深究。
- **SSE 实测**：写了一条服务器路由，返回 `new Response(ReadableStream, { headers: { 'content-type': 'text/event-stream' } })`，每 400 毫秒推一条 `id:` + `data:`。用 `curl -N` 带 `Last-Event-ID: 41` 请求：响应类型是 `text/event-stream`，事件从 42 开始逐条按时到达，没有攒到最后才一起发。说明能做，但 SSE 格式、序号、断线补发都要自己写，Start 没有现成的辅助函数。

#### 4. 是否强制服务器端渲染

不强制。
- **SPA 模式**：官方有「SPA mode」一页，在插件选项里设 `spa: { enabled: true }` 就行（[spa-mode.md L37-L55](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/spa-mode.md?plain=1#L37-L55)）。原文：「No SSR doesn't mean giving up server-side features! SPA modes actually pair very nicely with server-side features like server functions and/or server routes」（[L10-L12](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/spa-mode.md?plain=1#L10-L12)）。构建时只预渲染根路由，生成一个外壳页面 `/_shell.html`（[L25-L32](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/spa-mode.md?plain=1#L25-L32)）。
- **选择性服务器端渲染**：也可以在 `createStart` 里设 `defaultSsr: false`，或者对单条路由设 `ssr: false` / `'data-only'`（[selective-ssr.md L20-L34](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/selective-ssr.md?plain=1#L20-L34)）。

#### 5. 打包发布和安装（本次实测）

**实测方法**：
- 在新建空目录里用官方脚手架生成项目：`npx @tanstack/cli@0.72.16 create <名> --framework React --build-tool vite --blank --deployment nitro --no-install --no-git --no-toolchain --no-intent --package-manager pnpm --non-interactive`。
- 然后 `pnpm install`、`pnpm build`（pnpm 12.23.0，Node 26.13.1，Linux x64）。
- 大小用 `du -sb` / `du -sh` 量。

**结果**：
- **脚手架会把最新版钉死**：生成的 package.json 写的是 `@tanstack/react-router: 1.171.0`、`@tanstack/react-start: 1.170.1`、`nitro: 3.0.260610-beta`，没有 `start` 脚本。在 `--config.minimumReleaseAge=20160` 下直接安装失败，pnpm 列出 12 个发布不满 14 天的 TanStack 包。把版本改成 react-start 1.169.7、react-router 1.170.46 后，安装和构建都成功。
- **构建产物**：`.output/` 目录共 1,382,948 字节（约 1.4 MB），17 个文件。其中 `server/` 1,041,362 字节，`public/`（浏览器端的 JS 和 CSS）341,251 字节。Nitro 把服务端用到的库都打进了 `.output/server/_libs`。
- **能用 `node` 直接跑**：能。只把 `.output/` 复制到另一个空目录，没有 node_modules，执行 `PORT=… node .output/server/index.mjs`，首页返回 200。启动日志写的是 `Listening on: http://localhost:<端口>/ (all interfaces)`，也就是默认监听所有网卡。Nitro 文档说可以用 `NITRO_HOST` / `HOST` 改监听地址，`NITRO_PORT` / `PORT` 改端口，默认端口 3000（[Nitro Node 部署](https://nitro.build/deploy/runtimes/node)）。
- **不用 Nitro 时**：只用 Vite 构建，产物是 `dist/`（607,489 字节）。其中 `dist/server/server.js` 只导出一个 fetch 处理函数，还要从 node_modules 引用 react、@tanstack/react-router 等包。它自己不监听端口，需要自己套一层 Node 服务（官方文档在 Rsbuild 部分给的例子是 srvx，[hosting.md L312-L337](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/hosting.md?plain=1#L312-L337)）。
- **node_modules 大小**：带 Nitro 的最小项目 169 MB（`du -sh`，含 TypeScript、vite 等开发依赖），14 天合规版本 168 MB，不带 Nitro 136 MB。
- **能否打成单个文件**：没查到。TanStack 的 hosting 文档和 Nitro 的配置索引页都没写单文件打包；实测产物是一个 17 个文件的目录。

#### 6. 升级：近 12 个月的破坏性变化

依据是官方 CHANGELOG 和 GitHub Release 说明里写明「移除」「不再支持」的条目。CHANGELOG 文件从 1.166.8（2026-03）开始记，更早的部分查的是 2025-12 到 2026-03 的 GitHub Release。

- **2025-12-22**（router-core 1.142.11）：`json` 函数标为废弃，改用标准的 `Response.json`。
- **2026-03-20**（react-router 1.168.0 / react-start 1.167.0）：路由状态里移除 `pendingMatches`、`cachedMatches`。
- **2026-10-12**（react-start 1.169.0，Start 正式版），以下逐条都在官方迁移说明里（[Migrate from the Release Candidate](https://tanstack.com/start/latest/docs/framework/react/migrate-from-release-candidate)、[源码 L1-L39](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/migrate-from-release-candidate.md?plain=1#L1-L39)）：
  - 必须用 Vite 8，Vite 7 不再支持（[CHANGELOG L135](https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/react-start/CHANGELOG.md?plain=1#L135)）。
  - 移除 `@tanstack/nitro-v2-vite-plugin`，改用 `nitro/vite`。
  - 移除内建的 `useSession`。换成别的会话库后读不了旧 cookie，用户要重新登录。
  - 移除 `.inputValidator()`，改用 `.validator()`。
  - 移除 `transferResponseBodyOwnership`。
  - 错误处理和响应状态码的行为有变化。
- **2026-12-05**（react-router 1.171.0）：移除从未实现过的 `preloadIntentProximity` / `defaultPreloadIntentProximity` 选项。

### 取舍

以下只列事实上的此长彼短，不做推荐。

- **体积和许可证**：Query、Virtual 核心包都是零依赖，React 包各只多 1 个依赖，Router 运行时连带 9 个非 peer 包，全部 MIT。Start 连带 100 多个包，最小项目的 node_modules 约 170 MB。但它构建出的 `.output` 只有约 1.4 MB，不带 node_modules 也能用 `node` 跑起来。
- **发版频率和 14 天规定**：发版很密，近 12 个月 react-start 320 个版本、react-router 189 个、react-query 83 个、react-virtual 47 个，最新版几乎总在 14 天内。官方脚手架又把最新版精确钉死，所以按 14 天规定直接装会失败，要手动退到更早的版本。退回去以后实测能装、能构建。
- **聊天式长列表**：Virtual 有官方的聊天模式（贴底跟随、往上插入不跳、流式变长保持贴底），还有和 Query 无限翻页配合的官方示例。但这个模式 2026-05-25 才加入，之后修了大量 Safari、iOS 的滚动问题，到今天还有 6 个和 `anchorTo` 或 WebKit 有关的 issue 开着（不算只影响 Marko 的那个）。
- **流式数据进 Query**：`experimental_streamedQuery` 带「实验性」前缀，设计上针对会结束的流（流不结束，查询就一直处在「正在取数据」）。带序号、断线补发的长期 SSE，Query 没有现成做法，官方示例用的是 `setQueryData` 手写。oRPC、tRPC 各自有把流接进 Query 的官方做法。ts-rest 的 Query 包已停止维护，peer 依赖只到 React 18、Zod 3。Hono 没有官方配合包。
- **Start 当整个后台：有的**：正式版（1.169.0）已发。SPA 模式和服务器函数、服务器路由能一起用。能产出可以直接 `node` 运行的目录。服务器路由能手写 SSE（实测可行）。oRPC、tRPC 都有官方的 Start 接入文档。
- **Start 当整个后台：缺的或要靠别人的**：
  - 正式版发布不到两个月。
  - 在 Node 上常驻要靠 Nitro 3，而 Nitro 3 在 npm 上还只有 beta、rc。
  - 启动钩子和定时任务要靠 Nitro 的插件和实验性的 Tasks，TanStack 文档没写。
  - 服务器函数是给自己的页面用的，地址是哈希值，不是公开接口。
  - Start 自己不生成 OpenAPI，也不生成命令行工具（官方、第三方都没查到）。
  - 默认监听所有网卡。

### 第四部分出处

查询日期 2026-12-06。GitHub 源码链接都钉在具体 commit 上：
- TanStack/query `d03679b8f634106d013b7ebafcfaaa44116a8667`（tag `@tanstack/react-query@5.108.6`）
- TanStack/router `b8fbe03407df72f2c951a40b66255a47ff70635a`（tag `@tanstack/react-router@1.171.0` / `@tanstack/react-start@1.170.1`）
- TanStack/virtual `35112b84bb857917925c47486ecc294a43f185aa`（tag `@tanstack/react-virtual@3.14.32`）
- middleapi/orpc `329095373ef72b882d6f91b07cecaa920812d3e3`（tag `v1.17.3`）
- trpc/trpc `c2ea990c35360a12a4349f9793c90f05f9eb97f2`（tag `v11.36.6`）
- ts-rest/ts-rest `3d572e3336bd998b0c33a9d65b12292b158d0aec`（main，已归档）
- honojs/website `702ff521208f3a15377d5d39d8bc007ecf4a413e`

npm（版本、日期、依赖、许可证）：
- https://www.npmjs.com/package/@tanstack/react-query
- https://www.npmjs.com/package/@tanstack/query-core
- https://www.npmjs.com/package/@tanstack/react-router
- https://www.npmjs.com/package/@tanstack/router-core
- https://www.npmjs.com/package/@tanstack/router-plugin
- https://www.npmjs.com/package/@tanstack/zod-adapter
- https://www.npmjs.com/package/@tanstack/react-virtual
- https://www.npmjs.com/package/@tanstack/virtual-core
- https://www.npmjs.com/package/@tanstack/react-start
- https://www.npmjs.com/package/@tanstack/cli
- https://www.npmjs.com/package/nitro
- https://www.npmjs.com/package/@orpc/tanstack-query
- https://www.npmjs.com/package/@ts-rest/react-query
- https://www.npmjs.com/package/@trpc/tanstack-react-query
- https://www.npmjs.com/package/hono-rpc-query
- https://www.npmjs.com/package/hono-tanstack-query

TanStack Query：
- https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/packages/react-query/package.json#L81-L84
- https://github.com/TanStack/query/tree/d03679b8f634106d013b7ebafcfaaa44116a8667/packages
- https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/docs/framework/lit/overview.md?plain=1#L6
- https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/docs/framework/react/guides/infinite-queries.md?plain=1#L122-L134
- https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/docs/framework/react/guides/infinite-queries.md?plain=1#L214-L227
- https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/packages/query-core/src/index.ts#L51
- https://github.com/TanStack/query/blob/d03679b8f634106d013b7ebafcfaaa44116a8667/packages/query-core/src/streamedQuery.ts#L53-L73
- https://tanstack.com/query/latest/docs/framework/react/reference/functions/experimental_streamedQuery
- https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries
- https://tanstack.com/query/latest/docs/framework/lit/overview

TanStack Router：
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/react-router/package.json#L124-L127
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/router/config.json
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/router/guide/ssr.md
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/router/guide/search-params.md?plain=1#L218-L233
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/router-core/src/validators.ts#L1-L10
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/zod-adapter/package.json#L84
- https://tanstack.com/router/latest/docs/framework/react/installation/with-vite
- https://tanstack.com/router/latest/docs/framework/react/guide/search-params

TanStack Virtual：
- https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/packages/react-virtual/package.json#L70-L73
- https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/docs/chat.md
- https://github.com/TanStack/virtual/tree/35112b84bb857917925c47486ecc294a43f185aa/examples/react/chat
- https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/examples/react/chat/src/main.tsx#L224-L250
- https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/examples/react/chat/src/queries.ts#L33-L48
- https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/packages/virtual-core/CHANGELOG.md?plain=1#L287-L303
- https://github.com/TanStack/virtual/blob/35112b84bb857917925c47486ecc294a43f185aa/packages/virtual-core/CHANGELOG.md?plain=1#L33
- https://tanstack.com/virtual/latest/docs/chat
- https://tanstack.com/virtual/latest/docs/framework/react/examples/chat
- https://tanstack.com/virtual/latest/docs/api/virtualizer
- https://github.com/TanStack/virtual/issues/1415
- https://github.com/TanStack/virtual/issues/1398
- https://github.com/TanStack/virtual/issues/1297
- https://github.com/TanStack/virtual/issues/1366
- https://github.com/TanStack/virtual/issues/1406
- https://github.com/TanStack/virtual/issues/1410
- https://github.com/TanStack/virtual/issues/1267

TanStack Start：
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/react-start/CHANGELOG.md?plain=1#L117-L135
- https://github.com/TanStack/router/releases/tag/%40tanstack%2Freact-start%401.169.0
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/migrate-from-release-candidate.md?plain=1#L1-L39
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/react-start/package.json#L159-L178
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-entry-point.md?plain=1#L5-L22
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/hosting.md?plain=1#L244-L337
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-functions.md?plain=1#L25
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-functions.md?plain=1#L178-L197
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-functions.md?plain=1#L419-L432
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/server-routes.md?plain=1#L14-L22
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/execution-model.md?plain=1#L197-L213
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/streaming-data-from-server-functions.md?plain=1#L5-L86
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/spa-mode.md?plain=1#L6-L55
- https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/docs/start/framework/react/guide/selective-ssr.md?plain=1#L20-L34
- https://tanstack.com/start/latest/docs/framework/react/guide/spa-mode
- https://tanstack.com/start/latest/docs/framework/react/guide/selective-ssr
- https://tanstack.com/start/latest/docs/framework/react/guide/hosting
- https://tanstack.com/start/latest/docs/framework/react/guide/server-functions
- https://tanstack.com/start/latest/docs/framework/react/guide/server-routes
- https://tanstack.com/start/latest/docs/framework/react/guide/server-entry-point
- https://tanstack.com/start/latest/docs/framework/react/guide/streaming-data-from-server-functions
- https://tanstack.com/start/latest/docs/framework/react/migrate-from-release-candidate

Nitro（Start 的 Node 部署层，Nitro 官方文档）：
- https://nitro.build/docs/plugins
- https://nitro.build/docs/tasks
- https://nitro.build/docs/quick-start
- https://nitro.build/deploy/runtimes/node
- https://nitro.build/config

接口层：
- https://github.com/middleapi/orpc/blob/329095373ef72b882d6f91b07cecaa920812d3e3/apps/content/docs/integrations/tanstack-query.md?plain=1#L98-L131
- https://github.com/middleapi/orpc/blob/329095373ef72b882d6f91b07cecaa920812d3e3/apps/content/docs/event-iterator.md?plain=1#L8
- https://github.com/middleapi/orpc/blob/329095373ef72b882d6f91b07cecaa920812d3e3/packages/tanstack-query/src/stream-query.ts
- https://github.com/middleapi/orpc/blob/329095373ef72b882d6f91b07cecaa920812d3e3/apps/content/docs/adapters/tanstack-start.md?plain=1#L12-L48
- https://orpc.dev/docs/integrations/tanstack-query
- https://orpc.dev/docs/adapters/tanstack-start
- https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/README.md?plain=1#L1-L11
- https://github.com/ts-rest/ts-rest/blob/3d572e3336bd998b0c33a9d65b12292b158d0aec/docs/content/docs/client/react-query-v5.mdx
- https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/www/v11/docs/client/tanstack-react-query.md
- https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/www/v11/docs/client/tanstack-react-query/usage.md?plain=1#L234-L241
- https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/www/v11/docs/client/tanstack-react-query/usage.md?plain=1#L738-L742
- https://github.com/trpc/trpc/blob/c2ea990c35360a12a4349f9793c90f05f9eb97f2/www/v11/docs/client/tanstack-react-query/tanstack-start.md?plain=1#L10-L18
- https://trpc.io/docs/client/tanstack-react-query/tanstack-start
- https://github.com/honojs/website/blob/702ff521208f3a15377d5d39d8bc007ecf4a413e/docs/concepts/stacks.md?plain=1#L127

实测（第 5 条和第 3 条）：在新建的空目录里用官方脚手架 `@tanstack/cli` 0.72.16 生成项目。命令和量法见正文，没有用到克隆仓库里的任何脚本。
