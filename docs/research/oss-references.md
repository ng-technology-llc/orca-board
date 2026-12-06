# 有哪些开源项目值得借鉴

> 第 33 号工单「有哪些开源项目值得借鉴」的调研结论。整理日期 2026-12-06，每个项目的维护状态、许可证都是当天现查的。
>
> 这里只写事实和取舍：别人怎么做、好处、代价、吃过什么亏。借鉴的是做法和教训，不替交办人加功能，也不推荐方案（[ADR 0002](../adr/0002-new-project-orcboard-as-reference.md)）。

**怎么查的**：以官方仓库源码、官方文档、规范、官方 issue 为准。外部仓库浅克隆下来只读，没有安装、没有运行。维护状态用 GitHub 接口查最近提交、最近发布、是否归档；许可证看仓库里的 LICENSE 文件和它的修改历史。

**出处怎么看**：源码出处写成「仓库 路径:行号 @ 提交短哈希」，在 GitHub 上对应 `https://github.com/仓库/blob/短哈希/路径#L行号`。同一节里第一次写全仓库和哈希，后面只写路径。写着「我推测」的是推断，不是查到的事实。

**对照的七条**（工单原文）：

1. 一个看板指挥好几个编程 AI，按项目归组，看状态。
2. 手机上看和管：远程访问、登录、推送提醒、在手机上回答 AI 的问题。
3. 把各家 AI 的对话记录解析成聊天界面，实时追加。
4. 用程序驱动终端里的 AI（发话、读状态、等它停下）。
5. AI 按角色分工、工作组、事件叫醒（对照 ADR 0007、0009），包括规则堆得太重的反面例子。
6. 往外发东西前的防泄露检查。
7. 别人怎么装、怎么升级。

## 总表

起点名单里的 12 个都核实了：改名的有 3 个（Crystal 被 Nimbalyst 接替、Claudia 改名 opcode、claudecodeui 改名 CloudCLI），停更或停运的有 5 个（Vibe Kanban 宣布停运、Crystal、opcode、Omnara 旧版、coder 的 agentapi 已归档），MetaGPT 基本停更。另找了 19 个起点里没有、但更贴近的（第 1–5 条 12 个，防泄露 7 个），加上三家 AI 官方的程序接口、GitHub 自带的检查和各家的钩子作为一手对照。

| 项目 | 维护状态（2026-12-06） | 许可证 | 对应 | 一句话值得学什么 |
| :- | :- | :- | :- | :- |
| **看板类** | | | | |
| [Vibe Kanban](#vibe-kanban正在停运) | 宣布停运，只剩一人修安全问题 | Apache-2.0 | 1 3 4 7 | 只存原始输出、显示时再解析；每张批准单一个只响一次的超时 |
| [Claude Squad](#claude-squad) | 放慢，最近发布 2026-08 | AGPL-3.0 | 1 4 7 | 多是反面：读屏比哈希、后台定时替 AI 按回车、提交跳过钩子 |
| [Nimbalyst](#nimbalyst前身-crystal)（前身 Crystal） | 活跃；Crystal 2026-02 停更 | MIT（一年换过三次；手机中继不开源） | 1 2 3 4 5 7 | 原始事件是唯一真相，只有统一格式变了才升版本；重启时「等人」原样保留 |
| [opcode](#opcode原名-claudia基本停更)（原 Claudia） | 基本停更，最后发版 2025-08 | AGPL-3.0 | 1 3 4 7 | 多是反面：全局只留一个进程、永远跳过权限、网页模式无登录 |
| [CloudCLI](#cloudcli原名-claude-code-ui)（原 Claude Code UI） | 活跃 | AGPL-3.0 + 附加条款（2026-03 从 GPL 改） | 1 2 3 4 7 | 统一消息格式；实时带序号、断线补发；手机批权限走 SDK 回调 |
| [Agent Deck](#agent-deck起点外新增) | 活跃 | MIT | 1 3 4 7 | 往终端发长文字的一整套防错；129 个真实画面做回归；反面：总指挥心跳一天 2.2 亿 token |
| [CCManager](#ccmanager起点外新增) | 活跃 | MIT | 1 4 7 | 每家一个读屏识别器；反面：读屏补丁几乎每月一条 |
| [Paradev](#paradev原名-superset起点外新增)（原 Superset） | 活跃 | MIT（换过两次） | 1 3 4 7 | 全靠 hooks：解析不出就不发、防串台；反面：状态等于最后一个事件、改用户全局配置 |
| **手机类** | | | | |
| [Happy](#happy) | 活跃 | MIT | 2 3 6 7 | 扫码配对、端到端加密；推送如实报结果；后台发现自己被升级就重启 |
| [Paseo](#paseo起点外新增) | 活跃 | Apache-2.0（换过两次） | 1 2 3 4 6 7 | 对话「实时一路、权威历史一路」带序号补；协议兼容的规矩；推不推看人在哪 |
| [Omnara](#omnara产品已整个换掉) | 旧版 2025-11 停；仓库已换成别的产品 | Apache-2.0 | 2 3 4 | 反面：读屏判状态，最后自己承认跟不上、整个放弃 |
| [VibeTunnel](#vibetunnel起点外新增基本停更) | 基本停更 | MIT | 2 4 7 | 整屏终端搬进网页；远程连法交给 Tailscale 等通道 |
| **驱动和对话类** | | | | |
| [AgentAPI](#agentapi已归档)（coder） | 2026-09 归档 | MIT | 1 3 4 | 读屏切消息、发话两步确认；它的 issue 是「读屏跟不上 AI 升级」的一手证据 |
| [ACP](#agent-client-protocolacp) | 活跃，v1 正式、v2 预发布 | Apache-2.0 | 1 3 4 5 | 停止原因、权限选项、「等人」都是协议字段；v2 让工具走 MCP |
| [三家官方程序接口](#三家-ai-官方的程序接口不算借鉴对象是绕不开的一手资料) | 都活跃 | Claude 本体闭源；Codex、Gemini Apache-2.0 | 1 3 4 | 结构化驱动、「在等什么」、权限回传都有现成的；Claude 明说记录格式每版会变 |
| [ccusage](#ccusage起点外新增) | 活跃 | MIT | 3 6 | 分清「还在写」和「真坏了」；三家记录的坑写成文档；报错不带原文 |
| [claude-code-log](#claude-code-log起点外新增) | 活跃 | MIT | 3 | 实时追加「攒一下、最多 2 秒必出」；反面：严格校验丢了三分之一消息 |
| **分工类** | | | | |
| [BMAD-METHOD](#bmad-method) | 活跃 | MIT | 5 7 | 快车道分流；只看计划文件、不信聊天；反面：一路在砍规则 |
| [BMad Loop](#bmad-loopbmad-官方模块) | 活跃，早期测试 | MIT | 4 5 | 控制循环里没有 AI；hooks 写事件文件、放项目外；反面：唤醒提示引发无限循环 |
| [MetaGPT](#metagpt基本停更) | 基本停更 | MIT | 5 | 角色极短、预算硬上限；反面：新版改成 AI 组长派活 |
| [ChatDev](#chatdev) | 活跃 | Apache-2.0 | 5 | 流程由配置表写死、代码推；反面：靠 AI 说「Finished」才停 |
| [Ruflo](#ruflo原名-claude-flow反面例子为主)（原 claude-flow） | 极活跃 | MIT | 5 | 反面为主：定时叫 AI 烧光配额、约 30 万 token 的代理定义；事后补的全局预算和熔断 |
| [Gas Town](#gas-town起点外新增) | 维护中，正被继任项目接替 | MIT | 1 4 5 | 角色整份注入、心跳只管恢复；反面：AI 巡逻、模板 153–597 行 |
| [OpenAI Symphony](#openai-symphony起点外新增) | 工程预览，最近 2026-09 | Apache-2.0 | 4 5 | 代码轮询工单派活、代码判卡死；反面：工单没结束就一直续叫 AI |
| [Agent Orchestrator](#agent-orchestrator起点外新增) | 极活跃 | Apache-2.0 | 1 2 5 7 | 按签名去重、AI 忙时排队合并、送之前再看一眼 |
| **防泄露类** | | | | |
| [Gitleaks](#gitleaksorca-board-正在用) | 只修安全问题（2026-05 宣布） | MIT | 6 7 | 正在用；一行标记就放行、跟标点的密钥会漏 |
| [Betterleaks](#betterleaksgitleaks-的继任) | 活跃，v2 候选版 | MIT | 6 7 | 能直接抹掉密钥；放行标记可关；v2 的 `-v` 会联网验证 |
| [TruffleHog](#trufflehog) | 活跃 | AGPL-3.0 | 6 7 | 反面：默认联网验证密钥、默认自动升级不验签名 |
| [detect-secrets](#detect-secrets基本停更) | 基本停更 | Apache-2.0 | 6 | 基线只存哈希；反面：标准输入只读第一行 |
| [secretlint](#secretlint起点外新增) | 活跃 | MIT | 6 7 | Node 生态；运行时取本机的值现场生成规则 |
| [Presidio](#presidio找人名地名这类个人信息) | 活跃 | MIT | 6 | 词表找私人词；反面：人名误报多、中文容易漏、依赖重 |
| [ggshield](#ggshield给-ai-编程助手装调用前拦一道的现成例子) | 活跃 | MIT | 6 7 | 一条命令给多家 AI 装钩子、出错时拦不拦可配；反面：内容要发到厂商 |
| [GitHub 推送拦截](#github-自带的密钥扫描和推送拦截托管服务) | 托管服务 | 闭源 | 6 | 工单、留言只事后提醒；能事前拦的只有走 MCP 那条路 |
| [三家 AI 的调用前钩子](#三家-ai-的调用工具前钩子各家官方机制) | 各家自带 | 各家 | 1 6 | 都能否决调用；默认出了问题就放行 |

## 跟已定的事直接碰上的几条

这几条是查别人时顺带碰到、跟 orca-board 已经定了或正在做的事直接相关的。只摆事实，怎么处理由交办人定。

1. **咱们的密钥和私人词检查能被一行里的放行标记绕过。** gitleaks 认 `gitleaks:allow`：命中的那一行只要含这串字就不报，加 `--ignore-gitleaks-allow` 才关得掉（gitleaks/gitleaks detect/detect.go:510、cmd/root.go:85 @ 5f6ec56）。咱们往 GitHub 发文字前那道（`tools/check-outbound-github.ts`）、提交前和推送前的钩子、GitHub 上那道，都没加这个参数。2026-12-06 用本机 gitleaks 8.30.1 试过：不加参数时带标记的一行放行，加了就拦下。已记成第 37 号工单（https://github.com/ng-technology-llc/orca-board/issues/37 ），本次没改代码。
2. **gitleaks 已经不加新功能。** 2026-05 起只修安全问题，原作者转做 Betterleaks（[见第五节](#gitleaksorca-board-正在用)）。它已知的漏报（密钥后面紧跟标点、`gitleaks git` 没扫也报干净）大概率不会有人修（我推测）。咱们的推送前钩子和 CI 用的正是 `gitleaks git`。
3. **Codex 默认设置下，hook 拿到的终端环境变量可能是别的终端的。** Codex 0.157 起终端界面默认连一个共享的常驻服务，hook 和 AI 跑的命令拿到的是第一个启动这个服务的终端的环境变量，tmux、herdr 这类按环境变量认终端的工具都认错了（https://github.com/openai/codex/issues/48500 ，开着，临时办法 `codex --no-daemon`）。ADR 0007 定了「各家 hooks 报状态」，如果 hook 靠 hc 注入的环境变量认终端，Codex 会报到错的终端上。
4. **Claude Code 官方明说对话记录的格式是内部的、每个版本都会变。** 要用就用 `/export`、`-p --resume` 或 hook 给的记录路径（https://code.claude.com/docs/en/sessions ）。第③段「看对话」要面对这一点；别人怎么扛格式变化见[第三节](#三驱动终端里的-ai读对话记录主要对应第-34-条顺带第-1-条)。
5. **hc 只给原文和程序自报的状态，没有「在等什么」和结构化的权限请求。** 「等人批准」和「等人回答」分开、权限请求带选项、一轮结束带停止原因，这些在 Codex app-server、ACP、Claude 的控制协议、`claude agents --json` 里都有现成的（[对照表](#和-herdr-corehc的事实对照)）；代价是结构化协议一般要编排程序自己握着 AI 的输入输出，AI 就不在终端里给人看。第⑤段「问题集中答」会碰到。

## 按七条归总

### 1. 一个看板管好几个 AI、看状态

- **判断 AI 在干活、等人还是干完了，分三派**：读屏（Claude Squad、CCManager、AgentAPI、Omnara 旧版）、各家 hooks（Paradev 全靠 hooks；Agent Deck hooks 优先、读屏兜底）、SDK 或协议事件（Vibe Kanban、Nimbalyst、CloudCLI）。
- **读屏派的代价有一手证据**：CCManager 几乎每月为某家改一句界面文字补规则（#227、#113）；AgentAPI 的 Claude Code 一升级就坏（#207、#209），后来归档；Omnara 旧版在停更公告里自己承认「Claude Code 一直更新，维护不下去」。Agent Deck 是唯一把读屏误判当回归来管的：存了 129 个真实画面做测试。
- **只信 hooks、没有兜底也会错**：Paradev 的状态等于最后一个事件，15 个闲着的会话全显示在干活（#9679）。
- **往用户的全局 AI 配置里写 hooks，普遍出事**：盖掉项目自己的 hooks（Vibe Kanban #3327）、用户另设配置目录就漏装（Paradev #9724）、把配置文件权限改宽（Paradev #10296）、把软链接换成普通文件（Agent Deck #1313）、同步执行拖慢 Claude（Paradev #8245）。Nimbalyst 改用 `--settings` 只给自己起的进程注入。Paradev 还要处理「串台」：别家 AI 回放 Claude 的配置、Claude 里跑 Codex 也会触发 Codex 的 hook。
- **几个值得对照的小设计**：「等人」被看过以后变成「已读」（Agent Deck）；重启时「在跑」改成「空闲」、「等人」原样保留，问题隔几天还能答（Nimbalyst）；按组限并发，起因是 9 个并行任务打爆内存（Agent Deck）。
- **「等人批准」和「等人回答」分开**：Codex 有现成字段，`claude agents --json` 写明在等什么（预览功能），ACP v2 有「等人」状态。

### 2. 手机上看和管

- **远程怎么连**：自家中转、能自己架（Happy、Paseo）；Tailscale 一类通道（Paseo、VibeTunnel、Agent Deck）；收费托管（Paradev、CloudCLI 云版）；不开源、地址写死的中继（Nimbalyst）。自己架的中转常跟不上官方客户端（Happy #246、#606）。
- **加密和配对**：Happy、Paseo 都是扫码交换公钥、中转看不到内容；Paseo 连本机命令工具也要凭证文件，后台换了密钥会让手机确认指纹。
- **丢手机**：Happy、Paseo、CloudCLI、VibeTunnel 都没有按设备吊销，只能换密钥让所有设备一起掉线，没有现成的好例子可抄。
- **推送**：Happy「拿不准就推」，只在界面明确报了「有人正看着」时才不推；Paseo 按 180 秒内有没有人操作来猜，手机一被系统挂起就漏推（#2622）。Happy 记下的教训：推送接口要如实返回「推出去了 / 被压下 / 没设备 / 失败」，不然推送断了两个月没人发现。
- **推送正文是隐私漏洞**：Happy 的会话摘要、Paseo 的回复片段和工具参数、Nimbalyst 的推送标题，都明文经过 Expo、Apple、Google；Happy 的隐私说明还和代码对不上（#1833）。
- **在手机上批权限**：做得可靠的三家（Happy、Paseo、CloudCLI）都不往终端里打字，走 AI 自己的接口（Claude 的 SDK 回调、Codex 的 app-server），代价是 AI 得由它们自己起；Happy 在手机接手时停掉终端里的 Claude、换一个进程接着跑。往终端里打编号的 Omnara 旧版，回答对不上选项时默认选最后一个，等于替人做了决定。
- **本地网页服务的安全**：Vibe Kanban 一周修了 7 个打本地接口的安全公告（DNS rebinding、XSS 等）；opcode、CloudCLI 默认对整个局域网开放。

### 3. 对话记录做成聊天界面

- **只存原始行、显示时再解析**（Vibe Kanban、Nimbalyst），解析器修好后旧记录自动变对；认不出的原样保留、不丢（Vibe Kanban、Agent Deck）。Nimbalyst 规定只有统一格式本身变了才升版本号。
- **每行严格校验会丢消息**：claude-code-log 因为新版少一个字段，一个会话丢了三分之一（#431）。
- **增量读文件**：游标是「字节偏移 + 一段内容指纹」（Agent Deck、Nimbalyst），文件被改写就整段重拉；用「打开后文件还在变」分清写到一半和真坏了（ccusage）；攒一下再画、但最多 2 秒必出（claude-code-log）。
- **三家记录各有各的坑**：Claude 是一棵树、官方说每版会变、大的工具结果另存文件；Codex 7 天后压缩、分叉会复制历史；Gemini 2026-04 才改成一行一条，还有改前文、回退的指令行（[对照表](#三家对话记录对照)）。
- **推送带序号、断线补**：Happy、Paseo、CloudCLI、Paradev、Omnara 新版都是这样做的，和 ADR 0010 一致。Paseo 的「实时一路只求快、权威历史一路按游标拉」写得最清楚。
- **想要聊天界面、又想留住原生终端的，都另开一条通道**：Paradev 走 ACP、Nimbalyst 用本机代理截 API 流量、CloudCLI 用 SDK 加一个终端页；同一个会话两边来回用会分家，提示缓存烧两份（CloudCLI #1144）。

### 4. 用程序驱动终端里的 AI

- **往终端里发长文字，几家踩坑后做法已经趋同**：括号粘贴包住正文；回车单独发、中间等一下；先剥掉控制字符；每个终端一个队列；按回车前核对 Claude 折叠后的行数；输入框里有草稿或开着菜单就不发；AI 起好了再发（Agent Deck、Paradev、Nimbalyst、AgentAPI）。每一条都对应一张出过事的单。
- **三家都有结构化的驱动方式**：Claude 的 `-p` 加双向 stream-json（Agent SDK 就是包它）、Codex 的 app-server、Gemini 的 ACP 模式。代价是编排程序要握着 AI 的输入输出，AI 不在终端里给人看；Codex 终端界面 + 共享常驻服务是唯一看到的两全形态（没实测）。
- **一次性模式不能等人批**：`codex exec`、`gemini -p`、`claude -p`（默认）遇到要批准的调用直接拒。
- **AI 程序自己的版本两头吃亏**：钉死会被新模型拒绝、跟最新撞上证书吊销（Vibe Kanban #3509、#3499）；打包进应用被 Claude 自更新挪走（Nimbalyst #1476）；AgentAPI 的用户为躲坏版本专门关掉 Claude 的自动升级（#207）。

### 5. 角色分工、工作组、事件叫醒

- **定时叫醒 AI 的，都出了事、事后补救**：Ruflo 后台定时调 Claude 把用户配额烧光（#2661，P0），改成默认关、全用户每小时 2 次、出错熔断 60 分钟；Gas Town 心跳每次拉起一个 AI 分诊（#2084），加冷却；BMad Loop 的唤醒提示被 AI 当成用户输入、无限循环（#149），加总上限；Agent Deck 总指挥每 15 分钟心跳，一天 2.2 亿 token（#2348）。
- **和 ADR 0007、0009 最像的现成实现**：BMad Loop（代码推接力、hooks 只写事件文件、硬上限全是配置、从不认模型说的话）和 Agent Orchestrator（代码观察 GitHub、按签名去重、AI 忙时排队合并、送之前再看一眼）。
- **规则太重的反面例子**：Ruflo 默认装 106 个代理定义、约 30 万 token，维护者承认但计划没执行（#1504），而且 hooks 塞的提示 Claude 经常不理（#1497）；BMAD 一步就用 8–10 万 token（#1235），维护者一路在砍；Gas Town 每个角色模板 153–597 行。**没有一家对角色正文长度做程序检查。**
- **没有一家在起角色时由程序强制「查人的和被查的不同家」**；BMAD 反而规定同一档模型。
- **派活由 AI 决定的**：MetaGPT 新版、Ruflo、Gas Town；Symphony 派活是代码，但工单状态由 AI 改，工单没结束就一直续叫 AI。
- **两个具体的坑**：送信变成对方的新一轮，打断了对方正在跑的命令（Gas Town #4607）；工人被用量上限挡住时和真卡死一模一样，按时长判卡死会误杀（Gas Town #4887）。

### 6. 往外发东西前的防泄露

- **前四类工具没有一家在 AI 往外发东西前做检查。**
- **gitleaks**：已不加新功能；密钥后面紧跟标点会漏；一行标记就放行（咱们中招，第 37 号工单）；`gitleaks git` 在某些情况下没扫也报干净。继任的 Betterleaks 能直接抹掉密钥、放行标记可关，但 v2 配置不兼容，`-v` 改成了联网验证。
- **「为了查泄露先往外发」的工具**：TruffleHog、detect-secrets 默认把疑似密钥发出去验证，TruffleHog 还默认自动升级、不验签名；ggshield 要把内容发到厂商服务器，还会上报主机名。
- **GitHub 自带的**：工单、留言只事后提醒；能事前拦的只有走官方 MCP 那条路；自定义规则要付费。
- **各家 AI 的调用前钩子**：都能否决，但默认出了问题就放行、只看得到命令行那串字。ggshield 把「出错时拦不拦」做成了明确的配置项。
- **私人词**：secretlint 运行时取本机的值现场生成规则，本机路径不用写进配置；Presidio 依赖重、人名误报多、紧挨汉字时会漏。
- **别忘了推送和日志也是出口**：推送正文明文经第三方（见第 2 条）；ccusage 报错时不打印原始行；CloudCLI 的 MCP 密钥出现在子进程命令行里（#1211）；Nimbalyst 起 AI 前删掉环境变量里的 API key；CCManager 关掉 Bun 自动读 `.env`。

### 7. 别人怎么装、怎么升级

- **安装方式**：npx 或 npm 只是个壳，按平台去下载预编译程序并校验 sha256（Vibe Kanban、CCManager、ccusage）；安装脚本（Agent Deck 校验 sha256，Claude Squad 不校验还会用 sudo 装依赖）；brew；桌面安装包。
- **自动升级**：Nimbalyst 每 60 分钟、Paradev 每 4 小时查，都关不掉，都被抱怨（公司电脑、用 brew 的人）；Agent Deck 默认每 90 秒查、自动装、自动重启；Vibe Kanban、CloudCLI 只提示不自动；TruffleHog 默认自动升级、不验签名。
- **升级后新旧混跑**：Happy 看自己主文件的修改时间，变了就重启（以前比版本号，无限重启过）；Paseo 版本不符就重启；CloudCLI 在运行中的包上直接覆盖，中途被杀就装坏了（#1772）；Paradev 把终端放进独立进程、升级时交接，即便这样升级后丢会话仍是高发问题（#7977、#5609）。
- **手机端**：热更新会出大事（Omnara 把老用户直接升到不兼容的新平台；Happy 从过时目录发了一次，撤回了已上线的修复）；应用商店要等审核，开发者会员过期会被下架（Happy #1474）；PWA 和服务端版本天然一致，但 iPhone 推送坑多（CloudCLI #1550）。
- **版本对不上的规矩**：Paseo 的「协议只加可选字段、后台声明自己支持什么、兼容代码标删除日期」；Happy 的手机启动时查最低版本。
- **只有其中一家 AI 的人**：Paradev 有一张能力表，列出每家的状态、恢复、用量支持到什么程度，还给 AI 厂商写了接入要求；Vibe Kanban 每家声明自己的能力；Paradev 每个写配置的动作单独兜错，一家坏了不拖垮整体，聊天模式给各家设最低版本并附升级命令；CCManager 把「配置」做成 AI 能用的技能。
- **许可证**：一年内换过许可证的有 Nimbalyst（三次）、Paseo（两次）、Paradev（两次）、CloudCLI；AGPL 的有 Claude Squad、opcode、CloudCLI、TruffleHog。借代码前要按当时的许可证核对；只借机制不受影响。

## 一、看板类：一个界面管好几个 AI（主要对应第 1、3、4、7 条）

八家的机制先横着比（详情和出处见各节）：

| 项目 | 状态怎么判断 | 对话从哪来 | 怎么发话 | 几家、有没有统一接口 | 升级 |
| :- | :- | :- | :- | :- | :- |
| Vibe Kanban | 结构化协议事件 + 进程退出 | 子进程输出；存原始行，打开时重跑解析 | 每句新起进程接着原会话 | 9 家 + ACP；有统一接口 | 只提示，不自动 |
| Claude Squad | 读屏比哈希 + 3 条写死的字 | 没有，原样终端画面 | 往终端写字，100ms 后回车 | 任意命令；没有接口 | 重跑安装脚本 |
| Nimbalyst（原 Crystal） | SDK / 协议事件；终端路径读 Claude 自己的状态文件 | 原始事件存库 + 每家一个解析器 | SDK；终端路径用括号粘贴 | 12 家；有统一接口 | 每 60 分钟查，关不掉 |
| opcode | 进程退出 | 历史读记录文件，实时读输出 | 每句起一个 `claude -p` | 只有 Claude | 不再发版 |
| CloudCLI | SDK 回调；终端里的 Claude 读它自己的状态文件 | 各家记录整读 + 缓存；实时带序号 | SDK 输入流；另有终端页 | 4 家；有统一接口 | 网页按钮跑 npm，要手动重启 |
| Agent Deck | hooks 优先，读屏兜底 | 原样终端；网页只读聊天读记录文件 | tmux 粘贴，核对折叠行数，忙时排队 | 十几家；没有统一接口 | 默认每 90 秒查、自动装、自动重启 |
| CCManager | 读屏正则，每家一个识别器 | 没有，原样终端 | 只在启动时传第一句 | 10 家；有识别器接口 | 手动 npm |
| Paradev（原 Superset） | 全靠各家 hooks | 原样终端；聊天走 ACP | 括号粘贴，500ms 后回车，串行队列 | 22 家；有统一接口 | 每 4 小时查，关不掉 |

### Vibe Kanban（正在停运）

- **是什么**：本机跑的 Rust 后台 + 网页（另有桌面版）。每件活开一个工作区（一个 git worktree 加一个分支），在里面用各家 AI 的无头模式或协议模式跑；把 AI 的结构化输出解析成统一的聊天记录，能看改动、发反馈、开 PR。
- **仓库**：BloopAI/vibe-kanban。
- **维护状态**：最近提交和最近发布都是 2026-12-05（v0.1.48），约 2.9 万星。**但已宣布停运**：README 顶部 2026-04-24 写上「Vibe Kanban is sunsetting」，之后到 2026-09 没有提交；维护方说只剩一名维护者，只保持现有功能能用（https://github.com/BloopAI/vibe-kanban/issues/2882 ）。官方云已关，看板、远程访问要自己架服务器。
- **许可证**：Apache-2.0，没换过。
- **对应**：1、3、4、7（顺带 2、5）。
- **值得学的做法**（源码在 BloopAI/vibe-kanban @ 09576b3）：
  - **不读屏，靠各家的结构化接口**：Claude 用 `-p` 加双向 stream-json 起，自己实现了 Agent SDK 的控制协议；要批准时 Claude 发来请求，后台建一张批准单推到网页和系统通知，阻塞等人点（crates/executors/src/executors/claude.rs:61-67、209-259；claude/client.rs:60-143）。Codex 走 app-server 的批准请求，ACP 那几家走 `request_permission`。
  - **每张批准单一个只响一次的超时**：默认 10 小时，超时按拒绝并中断（crates/utils/src/approvals.rs:6；crates/services/src/services/approvals.rs:86-127）。和 ADR 0007「每件活一个只响一次的闹钟」是同一个思路。
  - **只存原始行，显示时再解析**：每个进程的原始输出存一份 JSONL，打开旧记录时重新跑解析器，解析器修好后旧记录自动按新规则显示（crates/utils/src/execution_logs.rs:8-21；crates/services/src/services/container.rs:830-985）。认不出的类型显示成「Unrecognized JSON message」系统消息，不崩（claude.rs:857-869）。
  - **统一接口，加一家有测试兜着**：每家实现同一个接口（起进程、接着聊、解析记录、报告能力），加一家要改的几处由测试检查对得上（executors/mod.rs:106-120、188-202、518-536）。
  - **「干完」以进程退出为准**：不会自己退的几家，看到「这轮结束」事件后由后台杀掉进程组再记账（executors/mod.rs:401-413；crates/local-deployment/src/container.rs:479-525）。
  - **AI 在跑时再发话就排队**：每个会话只排一条，这轮结束后自动发（crates/services/src/services/queued_message.rs:32-34）。
  - **worktree 路径不能变**：72 小时没动的 worktree 删掉、留分支，下次按原路径重建；因为 Claude Code 按目录存会话，路径一变就接不上（https://github.com/BloopAI/vibe-kanban/issues/2993 ）。
- **踩过的坑**：
  - Claude 跑完不退出，状态一直显示在跑，残留几十个进程（https://github.com/BloopAI/vibe-kanban/issues/2495 ，开着）。
  - 等子代理时 Stop hook 提前触发，被误判成干完（https://github.com/BloopAI/vibe-kanban/issues/2783 ，开着）。
  - **AI 程序的版本钉死和跟最新都吃过亏**：钉死的 Claude Code 太旧被新模型拒绝（https://github.com/BloopAI/vibe-kanban/issues/3509 ）；钉死的 Codex 签名证书被吊销、macOS 拒绝运行（https://github.com/BloopAI/vibe-kanban/issues/3499 ）。
  - 启动时注入的 hooks 盖掉了项目自己的 hooks（https://github.com/BloopAI/vibe-kanban/issues/3327 ，没回应）。
  - 升级时数据库迁移失败、启动不了，没修（https://github.com/BloopAI/vibe-kanban/issues/2972 ）。
  - **2026-11-27 到 12-05 集中修了 7 个安全公告**：本地接口能被 DNS rebinding 利用来执行命令、中继有路由不验签、本地错误页 XSS 一路打到本地接口、通知里的 AppleScript 注入、恶意仓库的远程地址注入 git 参数等（例如 https://github.com/BloopAI/vibe-kanban/security/advisories/GHSA-6x2m-grfc-8m6f ）。orca-board 也是「本地后台 + 手机访问」，这组公告可以逐条对照。
- **不该学的**：项目在停运；绕开终端，用户看不到 AI 的原生界面，外面开的会话也看不到；默认给各家全权限（Claude 跳过权限、Gemini yolo、Codex 全权限，default_profiles.json:6、20、27）；AI 调看板走 MCP，和 ADR 0010 相反。
- **怎么装、怎么升级**：`npx vibe-kanban`。npm 包只是个壳，按写死的版本去 GitHub Releases 下载本平台程序，按清单里的 sha256 校验（npx-cli/src/download.ts:8-23、125-185）。没有自动升级，启动时查到新版只打印提示。桌面版每小时查一次，只下载不安装，等用户重启再装，原因是装新包会让 macOS 上正在跑的程序签名失效（crates/tauri-app/src/main.rs:441-500）。各家 AI 不用先装，运行时现拉。

### Claude Squad

- **是什么**：Go 写的终端界面。每件活起一个 tmux 会话加一个 git worktree，在里面跑任意命令行 AI；列表里能看实时画面和改动，回车进去直接打字。
- **仓库**：smtg-ai/claude-squad。
- **维护状态**：最近提交 2026-11-13；最近发布 v1.0.20（2026-08-20）；约 8900 星；40 个 PR 没处理。维护方说两人都有全职工作，只修 bug（https://github.com/smtg-ai/claude-squad/issues/250 ）。
- **许可证**：AGPL-3.0，没换过；贡献要签 CLA，允许维护方改许可证。
- **对应**：1、4、7（第 3 条没有，只显示原样画面）。
- **值得学的做法**（源码在 smtg-ai/claude-squad @ 070eb93）：
  - **抓屏放后台、一轮做完再排下一轮**：每 500ms 并行抓所有实例的画面算哈希，不在主循环里同步做，实例多了也不卡（app/app.go:945-976）。以前同步做，实例越多越卡（https://github.com/smtg-ai/claude-squad/issues/215 ）。
  - **机器重启后 tmux 没了，实例自动转成「暂停」，可恢复**。踩过的小坑：tmux 对不存在的会话也能「连上成功」，要先用精确匹配查一次在不在（session/tmux/tmux.go:186-193、469-473）。
- **踩过的坑**：抓不到画面是最常见的报错，原因五花八门（https://github.com/smtg-ai/claude-squad/issues/51 ）；首次运行时去读用户的 shell 配置找 `claude` 命令，把 shell 启动时打出的乱码写进了配置（https://github.com/smtg-ai/claude-squad/issues/132 ）；新建实例马上发提示，AI 还没起好就丢了，修复 PR 没合（https://github.com/smtg-ai/claude-squad/issues/266 ）；复用已有的 tmux 服务时拿不到当前 shell 的环境变量（https://github.com/smtg-ai/claude-squad/issues/277 ）。
- **不该学的**：
  - 状态全靠「画面变没变」加三条写死的提示文字（tmux.go:246-267、253-260），分不清「干完了」和「在等人」，AI 改一句提示就失效。
  - 「自动同意」开着时，后台进程每秒读屏、见到批准框就替 AI 按回车（daemon/daemon.go:17-127），是定时的东西直接操作 AI，和 ADR 0007 冲突。
  - 提交用 `git commit --no-verify` 跳过仓库的提交前钩子（worktree_git.go:84-90）；删除时直接删分支，只问一句「Kill session?」。是第 6 条的反面例子。
- **怎么装、怎么升级**：`brew install claude-squad`，或 `curl … | bash` 安装脚本（会顺手用 sudo 装 tmux 和 gh，下载时不校验 sha256，install.sh:179-250）。升级是再跑一遍脚本或 `brew upgrade`，程序自己不查新版。AI 本身版本太旧时会在 tmux 里一闪就退，表现成「等 tmux 超时」。

### Nimbalyst（前身 Crystal）

- **是什么**：Electron 桌面应用，把 Claude Code、Codex、OpenCode 等多家的会话放在一个界面里并行跑，每个会话可以开独立 worktree；有聊天式对话、会话看板、按项目的任务跟踪，另有手机端。
- **仓库**：nimbalyst/nimbalyst；前身 stravu/crystal 于 2026-02-26 停更，最后一版只加了一个「迁移到 Nimbalyst」的对话框。
- **维护状态**：天天发版。最近提交 2026-12-06；最近稳定版 v0.84.5（2026-11-27）；约 2100 星；1521 个 issue 里 730 个开着，大量没人回。
- **许可证**：现在桌面端、手机端、命令行都是 MIT，但**一年里换过三次**：2026-01 加了「版权所有、禁止复制」的私有许可证；2026-04 改成 MIT，同时把同步服务器单独定为 AGPL 加商业双许可；2026-05 把同步服务器整个挪出仓库，公开渠道找不到它的源码。手机同步、推送依赖的托管中继不开源，团队功能「正式上线后要付费」（CHANGELOG.md:2216 @ 8356823d）。
- **对应**：1、2、3、4、5、7。
- **值得学的做法**（源码在 nimbalyst/nimbalyst @ 8356823d）：
  - **状态四种**：空闲、在跑、等人、出错（packages/runtime/src/ai/server/types/SessionState.ts:10-14）。主路径靠 SDK 和协议事件：权限请求、AI 提问、计划确认一挂起就置成「等人」（MessageStreamingHandler.ts:1099-1108）。**重启时「在跑」改成「空闲」，「等人」原样保留**：问题隔几天还能答，答完自动续跑（SessionStateManager.ts:435-440）。
  - **原始事件是唯一的真相，统一格式只放内存**：各家原始事件逐条存进本地库，每家一个解析器按「上次处理到哪一行」增量转成统一事件（docs/TRANSCRIPT_ARCHITECTURE.md；TranscriptTransformer.ts:613-640）。**只有统一格式本身变了才升版本号、全量重转；明令禁止为修某个解析 bug 升版本号**，因为会重转用户机器上所有历史（同文件 :136-152）。
  - **读终端外起的会话**：监视 Claude 和 Codex 的记录目录，5 秒扫一次兜底；增量游标是「字节偏移 + inode + 文件大小 + 最后一条的 id + 偏移处前后各 4KB 的指纹」，用来发现文件被整个换掉（externalSessions/types.ts:20-29、jsonlReader.ts:38-50）。踩过的格式坑：Claude Code 2.1.x 把大的工具结果另存成单独文件，记录里只留一个标记（claudeCodeImportCodec.ts:4-10）。
  - **往终端里的 Claude 发长文字**：正文用括号粘贴包住，回车单独写，中间等一会儿（按字节数算，最多 1 秒）；注释写了原因：不包的话 2 万字被系统切成 8 段粘贴，回车和正文一起写 Claude 可能不吃，等待按字符数算的话中日韩文字的回车会落进粘贴中间（packages/electron/src/main/services/ai/claudeCliSubmit.ts:25-62）。
  - **只给自己起的进程注入 hook**：交互式 Claude 不认 `--permission-prompt-tool`，改用 `--settings` 注入一个 PreToolUse hook，不改用户的全局配置（claudeCliPermissionHookConfig.ts:1-21）。
  - **子会话事件进父会话的收件箱**：子会话干完、出错、等人时，往父会话的待发队列塞一条更新；子会话还有没发的消息先不报、同一轮内容一样的去重、旧的未读被新的顶替，全靠事件、没有定时器（MetaAgentService.ts:303-313、1271-1318）。
  - **起 AI 前删掉环境变量里的 API key**：起因是用户 `.env` 里残留的 key 被悄悄用上、扣了 100 多美元（packages/runtime/src/ai/server/providerApiKeyScrub.ts:1-25）。
- **踩过的坑**：会话无声卡死、分不出卡死还是在干活（https://github.com/nimbalyst/nimbalyst/issues/1345 ）；看板阶段靠 AI 自己报告，184 个会话没有阶段，做完的挂在「实现中」三周（https://github.com/nimbalyst/nimbalyst/issues/1849 ）；AI 等人回答时不发手机推送（https://github.com/nimbalyst/nimbalyst/issues/1006 ）；打包进应用的 Claude 自更新时把自己挪走了（https://github.com/nimbalyst/nimbalyst/issues/1476 ）；点「稍后」更新提示每小时又弹、用户要求能关自动检查（https://github.com/nimbalyst/nimbalyst/issues/415 、https://github.com/nimbalyst/nimbalyst/issues/1339 ）；本地库从不清理，每天涨约 175MB（https://github.com/nimbalyst/nimbalyst/issues/1925 ）。
- **不该学的**：
  - 为了拿到终端里 Claude 的数据，用了三个会随 Claude Code 版本变的东西：本机代理截 API 流量、轮询没有公开文档的进程状态文件 `~/.claude/sessions/<pid>.json`、按没公开的规则拼记录文件路径；注释里已记了三次版本变化（claudeCliPidState.ts:24-30、98-103）。
  - 给 AI 用的能力走内置 MCP，和 ADR 0010 相反；看板阶段靠 AI 自报，和 ADR 0007「中枢按事实判断」冲突。
  - 手机功能绑死在不开源、地址写死的托管中继上；文档说服务器看不到明文，内部文档又承认推送标题和锁屏内容是明文（docs/IDENTITY_AUTH_AND_ROOMS.md:124）。
  - 合并时在用户的主仓库里自动 stash、切分支；遥测默认开。
- **怎么装、怎么升级**：桌面安装包（macOS、Windows、Linux），手机另装，命令行 `npm install -g @nimbalyst/cli`。Claude 和 Codex 的程序随应用打包、钉版本。自动升级：启动 30 秒后查一次，之后每 60 分钟查一次，自动下载、退出时安装、禁止降级，没有关闭开关（packages/electron/src/main/services/autoUpdater.ts:96-127、704-716）。

### opcode（原名 Claudia，基本停更）

- **是什么**：给 Claude Code 套的桌面外壳。每发一句话起一个 `claude -p` 进程，把输出画成聊天界面；另有自定义 Agent、用量统计、检查点时间线。
- **仓库**：winfunc/opcode（原 getAsterisk/claudia，旧网址会跳转）。
- **维护状态**：最近发布 v0.2.0 是 2025-08-31，之后没发过版；2026-11-06 一天合并过两个外部 PR；问是否停更的 issue 没人回（https://github.com/winfunc/opcode/issues/468 ）。约 2.2 万星，335 个 issue 开着。
- **许可证**：AGPL-3.0，没换过。
- **对应**：1（只支持 Claude）、3、4、7。
- **值得学的一点**：还原项目路径时，先读记录文件里写的工作目录，不去反解编码后的目录名，因为路径里带 `-`、`_`、`.` 就会解错（src-tauri/src/commands/claude.rs:458、670 @ c24004d；https://github.com/winfunc/opcode/pull/487 ）。
- **不该学的**（都是事实）：起新进程前先杀掉当前进程，全局只留一个，和「同时管一群 AI」正相反（claude.rs:1531-1535）；永远带 `--dangerously-skip-permissions`；网页模式绑定所有网卡、允许任何来源、没有登录（web_server.rs:776-779、831-835），加上跳过权限，局域网里任何人都能让 AI 改文件；README 写「No Telemetry」，实际使用统计默认开（https://github.com/winfunc/opcode/issues/481 ）；自动升级插件声明了但没接上。
- **怎么装、怎么升级**：发布页有 macOS、Linux 安装包，没有 Windows；README 主推从源码编译。没有自动升级，问「怎么升级」只有用户回答「自己重编」（https://github.com/winfunc/opcode/issues/203 ）。

### CloudCLI（原名 Claude Code UI）

- **是什么**：本机跑一个 Node 后台加网页，用各家官方 SDK 驱动 Claude Code、Codex、Cursor、OpenCode，做成聊天界面，手机浏览器能用（可装成 PWA）。同一套代码也是收费托管服务的底子。
- **仓库**：siteboon/claudecodeui（npm 包从 `@siteboon/claude-code-ui` 改名为 `@cloudcli-ai/cloudcli`）。
- **维护状态**：很活跃。最近提交 2026-12-04，最近发布 v1.37.11（2026-11-27）；约 1.5 万星；457 个 issue 开着，维护者很少直接回复。
- **许可证**：现在 AGPL-3.0-or-later 加附加条款（保留署名、不得用其名字宣传）。2026-03-29 从 GPL-3.0 改过来（提交 27cd1243），外部贡献者的旧代码仍按 GPL 并入。
- **对应**：1、2、3、4、7。
- **值得学的做法**（源码在 siteboon/claudecodeui @ 747a8e2）：
  - **统一消息格式，规定各家的消息不准不经转换就出模块**（server/shared/types.ts:477-520）；每次运行恰好收到一个「结束」，崩溃或中止的由网关补一个，重复的丢掉（server/modules/websocket/README.md:145）。
  - **实时带序号，断线补发**：每条实时事件带递增序号，内存里留最多 5000 条；手机重连时带上「我收到第几条了」，服务端补发后面的，连同还没答的权限请求一起；补不上就退回拉全量历史，历史才是权威来源（chat-run-registry.service.ts:22-51；chat-websocket.service.ts:745-807）。
  - **手机上批权限**：Claude 由服务端用 Agent SDK 起，权限请求发给所有打开着的页面，同时推送；有人答了就广播「已解决」，让别的页面撤掉提示（claude-runtime.provider.ts:1437-1516）。
  - **让输入流一直挂着**：SDK 用字符串提示时每轮结束就关输入、杀进程，后台任务被一起杀掉；改成输入流不结束（claude-runtime.provider.ts:1035-1075；https://github.com/siteboon/claudecodeui/issues/1113 ）。
  - **终端里另起的 Claude 也能看出在不在跑**：读 Claude Code 自己写的 `~/.claude/sessions/<pid>.json`，并核对进程还活着、启动时间对得上（防进程号被复用）（claude-cli-liveness.service.ts:20、40-63、84）。这个文件没有公开文档，只对 Claude 做了。
- **踩过的坑**：iPhone 永远收不到推送，因为推送签名里填了一个 `.local` 结尾的占位邮箱，被 Apple 拒掉，失败又被静默吞掉（https://github.com/siteboon/claudecodeui/issues/1550 ，开着）；权限请求默认 55 秒不答就自动拒绝，手机上的人来不及看（https://github.com/siteboon/claudecodeui/issues/607 ）；同一会话在网页聊天和终端之间来回用，提示缓存分两份、多烧 token（https://github.com/siteboon/claudecodeui/issues/1144 ）；内置的 Codex SDK 太旧，新模型报错，界面上只是一轮空回复（https://github.com/siteboon/claudecodeui/issues/1011 ）；MCP 的密钥出现在子进程命令行里，`ps` 能看到（https://github.com/siteboon/claudecodeui/issues/1211 ）。
- **不该学的**：默认监听所有网卡、明文 HTTP，装好就对局域网开放，只靠一个密码（server/index.ts:310）；退出登录是空操作，不能按设备吊销；推送失败不记录不重发；有定时消息每 30 秒查一次、到点发给 AI（scheduled-message-dispatcher.service.ts:21），机制上和 ADR 0007 冲突；Codex 走一次性 exec，拿不到「等人」状态。
- **怎么装、怎么升级**：`npx @cloudcli-ai/cloudcli` 或 `npm install -g`，要 Node 22+。启动时静默查新版，网页上有更新按钮，服务端执行 `npm install -g …@latest`，然后提示「请重启」，不会自己重启（server/modules/system/system.service.ts:32-56）。在运行中的包上直接覆盖，安装中途被系统杀掉就装坏了（https://github.com/siteboon/claudecodeui/issues/1772 ）。旧包名留了一个「已搬家」的跳转包。

### Agent Deck（起点外新增）

- **为什么收**：用 tmux 给每个 AI 开一个会话、按组列出、标状态，支持十几家，和 orca-board 用 herdr-core 管终端的思路最像；读屏和发话的坑也踩得最多、记得最全。
- **仓库**：asheshgoplani/agent-deck。
- **维护状态**：很活跃，最近提交和发布都是 2026-12-06（v1.16.43），近 30 天 7 个版本；约 1400 星。代码量很大：非测试代码约 48 万行，测试约 65 万行。
- **许可证**：MIT，没换过。
- **对应**：1、3、4、7（顺带 2、5、6）。
- **值得学的做法**（源码在 asheshgoplani/agent-deck @ a594a49）：
  - **hooks 优先、读屏兜底，新鲜期按家定**：hook 报的状态新鲜就直接用，过期才回到读屏；Claude 新鲜期 2 分钟，Codex 报「在忙」20 秒、报「等人」5 秒（internal/session/instance.go:99-101、2750）。hook 命令靠一个环境变量认出是哪个会话，不是它起的会话就直接退出（cmd/agent-deck/hook_handler.go:491）。Stop 说「等人」但后台子任务还没回来，照样算在跑。
  - **「已读」**：用户进去看过以后，「等人」（黄）变成「空闲」（灰），把「要你看」和「你看过了」分开（internal/session/instance_status.go:1014）。
  - **用真实画面做回归测试**：存了 129 个真实抓下来的终端画面，有一条专门的测试保证不把空闲判成在干活；改读屏规则先对着这批画面跑（internal/tmux/testdata/status_corpus；internal/tmux/pane_corpus_test.go:136）。是看到的唯一把读屏误判当回归来管的。
  - **发长文字的一整套做法**：多行走 tmux 的粘贴缓冲，带「粘贴开始/结束」标记，不让换行变回车；发之前剥掉控制字符，防止正文里混进「粘贴结束」标记；正文和回车分两次发；**按回车前核对 Claude 折叠后的行数，对不上就不按、报「传输中被截断」**；输入框里有用户没发的草稿、或开着选择菜单，就不发（internal/tmux/tmux_sendkeys.go:197、320-357、440、553；internal/session/instance_start.go:238-262；internal/send/guard.go:84）。这些每条都对应一张出过事的单（#1855、#2079、#1981）。
  - **忙时排队**：可以「等它空了再发」，或先落盘排队、空闲时投递、最多投一次（internal/send/deferbusy.go；cmd/agent-deck/session_send_cmd.go:101-108）。
  - **增量读记录的游标**：文件路径 + 字节偏移 + 偏移前 256 字节的指纹 + 解析器状态；文件被改写、截短、替换就返回「要重新同步」，前端整段重拉（internal/recall/query/rows_source.go:112、144）。认不出的记录归到「其他」，原文留着不丢。
  - **按组归类、组可限并发**：新建组默认同组串行，起因是一次 9 个并行任务把机器内存打爆（internal/session/group_concurrency.go:3-16）。
  - **总指挥 AI 只用命令工具、不用 MCP**，和 ADR 0010 一致。
- **踩过的坑**：
  - **总指挥 AI 默认每 15 分钟心跳一次，每次重读整段长对话，实测一天 2.2 亿 token**（https://github.com/asheshgoplani/agent-deck/issues/2348 ），后来改成「有变化才发」。
  - 心跳自动发话按下的回车，把用户开着的选择菜单选成了默认项，还冲掉了用户没发的草稿（https://github.com/asheshgoplani/agent-deck/issues/1981 ）。
  - Claude 冷启动时大段提示只送进去后半截，其他信号看起来全正常（https://github.com/asheshgoplani/agent-deck/issues/2079 ）。
  - 别家首页的 logo 被当成转圈字符，空闲会话一直显示在干活，排队的消息永远发不出去（https://github.com/asheshgoplani/agent-deck/issues/2519 ）；Codex 回复里引用了「esc to interrupt」就被判成在忙（https://github.com/asheshgoplani/agent-deck/issues/2351 ）。
  - 装 hook 时把用户用软链接管的配置文件换成了普通文件（https://github.com/asheshgoplani/agent-deck/issues/1313 ）。
- **不该学的**：总指挥心跳默认开，修完后只要还有子会话在等人或出错，定时器照样叫醒 AI（cmd/agent-deck/conductor_cmd.go:354；internal/session/conductor.go:1281），和 ADR 0007 冲突；状态在终端界面、后台、网页、命令行四处各算各的，出过漏事件（https://github.com/asheshgoplani/agent-deck/issues/3268 ），和「中枢唯一判断」相反；读屏特例越堆越多，tmux 相关代码约 2.4 万行；从 Claude 二进制里逆向它的内部接口（默认关）；文档教用户给总指挥开危险模式；总指挥的说明模板约 220 行。
- **怎么装、怎么升级**：依赖 tmux，Windows 只能用 WSL。`curl … | bash` 安装脚本会按校验文件核对 sha256；也有 brew、`go install`。**默认自动升级**：每 90 秒查一次 GitHub，有新版就直接装、装完自己重启，SSH 远端也跟着推（internal/session/userconfig.go:1940、2000）；brew 装的拒绝自己升级，提示用 brew。出过的事：匿名访问 GitHub 超限、升级报 403；自动升级下载的文件当时没校验（已补）；macOS 上替换程序后系统服务崩溃循环（现在每次升级重新注册）。

### CCManager（起点外新增）

- **为什么收**：支持 10 家，用「每家一套读屏规则」判断状态，规则写法和吃过的亏可以直接对照。
- **仓库**：kbwo/ccmanager。
- **维护状态**：最近发布 v4.4.11（2026-10-27），主分支最近提交同日；约 1300 星；基本一人主导。
- **许可证**：MIT，没换过。
- **对应**：1、4、7。
- **值得学的做法**（源码在 kbwo/ccmanager @ b0948dd）：
  - **识别器接口**：每家一个识别器文件，统一接口判断「忙 / 等人 / 空闲」、后台任务数（src/services/stateDetector/types.ts:3-13）。加一家改的地方最少。
  - **空闲要屏幕连续 1.5 秒不变才认**，专治「忙的时候屏幕重绘看起来像空闲」（stateDetector/claude.ts:21、47）。
  - **同一句话在不同家意思不同**：「esc to cancel」在 Claude 里是等人，在 Gemini 里是在忙（claude.ts:149；gemini.ts:11-39）。
  - **状态变了跑一条用户配的命令**，环境变量带新旧状态、worktree、分支（src/utils/hookExecutor.ts:230-275）。
  - Bun 默认会自动读当前目录的 `.env`，把项目密钥带进 AI 子进程；改成关掉（https://github.com/kbwo/ccmanager/issues/177 ）。
- **踩过的坑**：读屏补丁几乎每月一条。用户开了自定义状态栏，「esc to interrupt」不显示了，忙被判成空闲（https://github.com/kbwo/ccmanager/issues/227 ）；Claude Code 2.0.27、2.0.28 改了权限菜单文字，识别失效（https://github.com/kbwo/ccmanager/issues/113 ）；Codex 新版识别失效（https://github.com/kbwo/ccmanager/issues/84 ）。
- **不该学的**：完全不用 hooks，每 100ms 读一次屏；界面进程本身就是终端的主人，关掉它就杀掉所有 AI，没有常驻后台、没法远程；「自动批准」让另一个 AI 读屏幕文字做决定再模拟回车，屏幕文字是不可信数据，终究是概率性的闸门（src/services/autoApprovalVerifier.ts:31-217）。
- **怎么装、怎么升级**：`npm install -g ccmanager`；npm 主包只是启动器，按平台去拉预编译的单文件程序，用户不用装 Bun（bin/cli.js:12-50）。没有自动升级。仓库本身是 Claude Code / Codex 的插件市场，装上它的配置技能就能让 AI 帮你改配置，算「给 AI 看的安装说明」的一个现成样子（README.md:123-137）。

### Paradev（原名 Superset，起点外新增）

- **为什么收**：自称开源的多 AI 并行桌面工具，这类里星数最高；**状态判断完全靠各家 hooks、不读屏**，正好和读屏派放在一起比。
- **仓库**：ParadevAI/Paradev（2026-10 从 superset-sh/superset 改名，旧网址会跳转；命令仍叫 `superset`）。
- **维护状态**：天天发版，最近提交和发布都是 2026-12-06；约 1.7 万星。
- **许可证**：现在 MIT，**换过两次**：Apache-2.0 → 2026-02 改 ELv2（限制商用托管）→ 2026-11 改 MIT（https://github.com/ParadevAI/Paradev/pull/1181 、https://github.com/ParadevAI/Paradev/pull/9356 ）。贡献要签 CLA。收费的是托管服务：远程访问、手机 app、自动化要 Pro。
- **对应**：1、3、4、7（顺带 2、5、6）。
- **值得学的做法**（源码在 ParadevAI/Paradev @ 32d02be5）：
  - **一个脚本统一各家 hook 的字段，解析不出就不发，绝不默认当成「完成」**；发给本机后台时连接超时 2 秒、总超时 5 秒；后台换了端口就从清单文件里重新找（packages/agent-setup/templates/notify-hook.template.sh:97-135、159-209）。
  - **防串台**：全局 hook 只在自家终端里生效，外面起的 AI 直接退出；还要比对「这是哪家、哪个 AI」，丢掉串台的事件（有的 AI 会回放 Claude 的配置，Claude 里跑 `codex exec` 也会触发 Codex 的 hook）（notify-hook.template.sh:25-54）。
  - **子代理单独处理**：带子代理 id 的事件不改终端状态、不响铃（notifications.ts:131-169）。
  - **Codex 的兜底**：让 Codex 另写一份只属于本进程的日志，用它补报「开始」和「要批准」；自动加上信任 hook 的参数，不加的话没受信的 hook 会被 Codex 静默跳过，丢掉唯一的完成信号（templates/codex-wrapper-exec.template.sh:87-165）。
  - **发长文字**：括号粘贴，等 500ms 再回车，同一个终端的发送串成一个队列，防止别的发送插进文字和回车之间；先剥控制字符（packages/host-service/src/terminal/terminal.ts:525、1305-1364）。启动命令超过 512 字节就写成临时脚本，因为 macOS 终端的行缓冲只有 1024 字节（https://github.com/ParadevAI/Paradev/issues/5092 ）。
  - **聊天模式的记录带「编号 + 序号」游标，客户端按游标补读**（packages/chat-runtime/src/journal/journal/journal.ts:102-145），和 ADR 0010 同一个思路。
  - **给 AI 厂商写了接入要求**：hook 格式像 Claude、有稳定的会话 id、能按 id 恢复，就容易接（apps/docs/content/docs/add-agent-support.mdx:29-38）。
  - **删工作区分阶段、能撤销**：先归档 → 查未提交改动 → 跑清理脚本 → 删 worktree → 按用户选择删分支；中途失败就撤销归档，崩溃后下次启动补做（workspace-cleanup.ts:208-249）。
  - **升级不杀终端**：终端放在独立进程里，它自己升级时把终端交给新进程，shell 不变（packages/pty-daemon/src/main.ts:1-16）。
- **踩过的坑**：
  - **状态等于最后一个事件，没有兜底**：15 个闲着的 Claude 会话全显示在干活（https://github.com/ParadevAI/Paradev/issues/9679 ）。
  - Claude 的 hook 同步执行，每个事件起几十个子进程、十几秒，并发时会超时（https://github.com/ParadevAI/Paradev/issues/8245 ）。
  - 用户另设了 Claude 配置目录，hook 写不进去，状态永远停在「启动中」（https://github.com/ParadevAI/Paradev/issues/9724 ，分诊建议改用 `--settings`）。
  - **每次启动把用户 Claude、Codex 配置文件的权限从 0600 改回 0644**，里面的 token 可能被同机别的用户读到（https://github.com/ParadevAI/Paradev/issues/10296 ，开着）。
  - 升级后所有会话变成空白终端（https://github.com/ParadevAI/Paradev/issues/7977 ）；8 个「升级后工作区丢了」的单子并在 https://github.com/ParadevAI/Paradev/issues/5609 。
- **不该学的**：改用户的全局 AI 配置，还往 Claude 全局配置里塞了一个 hook，拦下 Claude 自带的某个工具、引导用户改用他们自家的产品（templates/artifact-guard.template.sh:19-36）；默认全权限启动；接收 hook 的接口故意不验身份；同一张对照表手抄两份；编排靠 AI 读屏幕上的文字信封加轮询；桌面端必须登录他们的云账号。
- **怎么装、怎么升级**：桌面安装包（macOS、Linux，没有 Windows）；命令行 `curl … | sh` 或 brew。桌面每 4 小时查一次更新，自动下载、退出时安装，**没有关闭开关**，用 brew、公司电脑的用户在 https://github.com/ParadevAI/Paradev/issues/3487 抱怨。聊天模式给各家 AI 设了最低版本并附升级命令。

## 二、手机上看和管（主要对应第 2、3、7 条）

四家的做法先横着比一下（CloudCLI 见第一节）：

| | 远程怎么连 | 手机和电脑之间加密 | 推送走哪 | 手机上的回答怎么回到 AI | 断线怎么补 | 手机端 |
| :- | :- | :- | :- | :- | :- | :- |
| Happy | 官方中转，能自己架；新桌面版可直连 | 有，端到端 | 先过自家服务器再交 Expo；正换成直连 APNs/FCM | Claude 走 SDK 回调，Codex 走 app-server | 每条消息带序号，断号就按序号补拉 | 原生 Swift / Kotlin |
| Paseo | 官方中转（默认关、能自己架）、Tailscale、SSH | 有，Noise NK，扫码换公钥 | 电脑上的后台直接发 Expo | SDK 回调、app-server、ACP | 编号加序号，分页补 | Expo / React Native |
| Omnara 旧版 | 官方云 | 没有 | Expo、邮件、短信 | 读终端屏幕，往终端里打数字 | 中转留 1 MiB 终端输出重放 | Expo，带热更新 |
| VibeTunnel | 直连，外加 Tailscale、ngrok 等 | 自己不加密，靠通道 | 浏览器推送 + macOS 通知 | 往终端里打字 | 发一整屏终端快照 | 网页（iOS app 没做完） |

### Happy

- **是什么**：手机 app + 电脑端命令工具 `happy` + 加密中转服务器。在电脑上起 Claude Code、Codex，手机上看对话、发话、批准权限。2026 下半年又出了桌面 app，定位从「Claude Code 手机客户端」扩成「多模型桌面加手机」。
- **仓库**：slopus/happy（原来的 slopus/happy-cli、slopus/happy-server 已于 2026-02-14 并进主仓库并归档；npm 包原名 `happy-coder`，现名 `happy`）。
- **维护状态**：很活跃。最近提交 2026-12-06；最近正式发布 Happy CLI v1.2.5（2026-09-22），npm 上 `happy` 已到 1.2.7（2026-11-25）。约 2.5 万星。
- **许可证**：MIT，没换过（只改过文件名和位置）。
- **对应**：2、3、6、7。
- **值得学的做法**（源码都在 slopus/happy @ ecbe32f）：
  - **扫码配对，电脑端拿不到主密钥**：电脑端每次登录生成一对临时密钥，公钥做成二维码；手机扫码批准后，把账号的公钥加密交给电脑端。每个会话一把随机数据密钥，用账号公钥封好再存服务器，所以电脑端只能写、读不了别的会话（packages/happy-cli/src/ui/auth.ts:27-29、102、190-205；src/api/api.ts:37-52）。账号就是一把公钥，没有邮箱和密码（packages/happy-server/sources/app/api/routes/authRoutes.ts:9-39）。
  - **电脑只报事件，服务器决定推不推，并如实报告结果**：只推三种事：干完、要权限、AI 提问（packages/happy-cli/src/api/pushNotifications.ts:14、45-56）。服务器只在界面明确报了「有人正看着」时才不推，报不出就照推（packages/happy-server/sources/app/push/pushDispatch.ts:13-17、98-130）。注释里记了两个教训：以前每条消息都推，一轮对话每 10 秒震一次；以前推没推出去都回「成功」，推送全断了两个月没人发现，现在分别返回「推出去了 / 被压下 / 没设备 / 失败」（pushDispatch.ts:7-11、19-22）。同一次提问按工具调用 id 只推一次（claudeRemoteLauncher.ts:158-172）。
  - **手机上批权限不往终端里打字**：Claude 走 Agent SDK 的 `canCallTool` 回调，把请求挂起、推送、等手机经加密通道作答再放行（packages/happy-cli/src/claude/utils/permissionHandler.ts:156-287、377-400）；`AskUserQuestion` 和 `ExitPlanMode` 永远要问人。Codex 起 `codex app-server`，接它发来的批准请求（src/codex/codexAppServerClient.ts:1395-1460）。
  - **对话同步：每条带序号，断号就补拉**：新消息序号必须正好是上一条加一，不是就按 `after_seq` 分页拉（packages/happy-cli/src/api/apiSession.ts:334-350、604-666）。踩过的坑写在注释里：自己发出的回执也挪了「读到哪」的游标，结果手机发的第一句被跳过（:233-244）。线上格式用一个共用的 Zod 包定义（packages/happy-wire），思路和 ADR 0010 一样。
  - **后台发现自己被升级了就重启**：看自己主文件的修改时间，变了就重启；以前比版本号，新旧包名转发时版本号对不上，后台无限重启（packages/happy-cli/src/daemon/run.ts:987-1094；https://github.com/slopus/happy/issues/1107 ）。手机 app 启动时查服务器要求的最低版本，太旧就给商店链接（packages/happy-server/sources/app/api/routes/versionRoutes.ts:7-50）。
- **踩过的坑**（维护者很少在 issue 下回复）：
  - 自己架服务器常跟不上官方客户端：设了地址不生效（https://github.com/slopus/happy/issues/246 ，开着），官方网页升级后自架的旧服务器回 404，回应是「更新你的后台」（https://github.com/slopus/happy/issues/606 ）。
  - 电脑端换了消息格式，商店里的旧手机 app 大部分消息显示不出来（https://github.com/slopus/happy/issues/827 ）。
  - 在终端里自己用时手机收不到提醒，这是有意设计：只有手机接手后才推（https://github.com/slopus/happy/issues/78 ，开着）。
  - 隐私说明写「推送内容我们看不到」，实际推送正文是会话摘要或文件夹名，明文经自家服务器交给 Expo（https://github.com/slopus/happy/issues/1833 ，开着；PRIVACY.md:74-75 对照 pushNotifications.ts:16-29）。
  - 仓库里放着三个公开的开发用服务器主密钥，部署时误用就能伪造任意账号的令牌（https://github.com/slopus/happy/issues/1764 ，开着）。
  - 开发者会员过期，app 从商店消失过（https://github.com/slopus/happy/issues/1474 ）；从过时目录发了一次热更新，四个已上线的修复被悄悄撤回几小时（仓库 AGENTS.md:21-23）。
- **不该学的**：
  - 手机一接手，就停掉终端里的交互式 Claude、换成 SDK 进程接着跑，终端里设的权限模式会丢（claudeLocalLauncher.ts:114-121；https://github.com/slopus/happy/issues/1940 ）。orca-board 的 AI 跑在 herdr-core 的终端里，这种换进程的接管方式对不上。
  - 令牌由服务器主密钥派生、长期有效，没查到按设备吊销；丢了手机官方文档只写「是一次恢复对话」。
- **怎么装、怎么升级**：电脑端 `npm install -g happy`，没有自动升级，升级后后台自己重启；手机端走应用商店（2026-11 起是原生 app，不能再热更新）；桌面端从官网或 Releases 下载。本体免费，只有语音收费；默认开着使用统计，可关。

### Paseo（起点外新增）

- **为什么收**：起点名单里没有，但和 orca-board 最像：一个本机后台同时管 Claude Code、Codex、Copilot、OpenCode 等几家；桌面、手机 app、网页、命令工具都只是连这个后台的客户端；远程连接、配对、推送、手机上批权限、断线补对话都有成文的设计文档。
- **仓库**：getpaseo/paseo。
- **维护状态**：很活跃，几乎天天发版。最近提交和最近发布都是 2026-12-06（v0.19.3）。约 2.7 万星。
- **许可证**：现在是 Apache-2.0（GitHub 显示 NOASSERTION，因为文件开头多了一段第三方说明）。**换过两次**：2026-02 先是 MIT；2026-02-25 改 AGPL-3.0，混在一个「提交所有本地改动」的提交里，没公告；2026-08-27 改 Apache-2.0，之前在 https://github.com/getpaseo/paseo/issues/2982 逐个征得贡献者同意。
- **对应**：1、2、3、4、6、7。
- **值得学的做法**（源码在 getpaseo/paseo @ 39fffe8）：
  - **三条连法，中转默认关**：官方中转、Tailscale 直连、SSH；新装默认关中转，第一次配对才问（public-docs/connectivity.md:11、52-83；public-docs/security.md:28）。早期默认是开的，有人指出后才改（https://github.com/getpaseo/paseo/issues/2571 ）。中转自己也开源，能换地址自己架。
  - **扫码就是配对，中转看不到内容**：后台第一次启动生成一对固定密钥；二维码里装后台公钥，放在网址 `#` 后面，浏览器不会发给服务器；握手用 Noise NK，每帧带递增计数防重放；后台换了密钥，手机会并排显示新旧指纹让人确认（SECURITY.md:22-53）。
  - **本机客户端也要凭证**：本机命令工具和桌面端读一个每次启动重新生成、权限 0600 的凭证文件；后台的文件接口一律不让读这些密钥文件（SECURITY.md:61、65）。
  - **推不推看人在哪**：180 秒内有人在任何设备上操作、而且正看着这个 AI，就不提醒；有人在但没看它，只在最近用的那台设备上弹应用内提示；都没人才发手机推送（packages/server/src/server/agent-attention-policy.ts:42-76）。同一个 AI「干完了还没被看」期间反复干完，只提醒一次。Android 推送特意设高优先级，不然休眠时晚几分钟（push/push-service.ts:52-61）。
  - **终端里的 AI 用 hooks 报状态**：Claude 的 `UserPromptSubmit` 记为在干活、`Stop` 记为空闲、`Notification` 的等输入记为要人；hook 往后台本机接口发，带令牌；后台不在、出错都静默跳过，不打断终端（docs/terminal-activity.md:9、41-64）。和 ADR 0007「hooks 只报状态」是同一个思路。
  - **对话同步分两路**：实时推送只求快，要准就按游标拉权威历史；每个 AI 的历史存 SQLite 只追加，带编号和序号，后台重启编号不变；重连时先问「我到这了，你那最新吗」，落后才分页补；「人在不在」只决定提不提醒，不准影响消息送不送到（docs/timeline-sync.md:3-6、31-105、157-167、82）。和 ADR 0010「推送带序号能补发」几乎一样。
  - **新旧版本对不上的规矩**：协议永远两边兼容，新字段一律可选，不删字段；认不出的列表项只丢那一项；新功能由后台声明「我支持什么」，app 只在一处检查，后台太旧就提示升级，不做降级版；兼容旧版的代码标上删除日期（docs/protocol-compatibility.md:3-55）。
- **踩过的坑**：
  - iPhone 刚切后台就被系统挂起，但还被算作「180 秒内在场」，结果不发推送，提醒丢了；好几个版本都有人报，定为低优先级，没修（https://github.com/getpaseo/paseo/issues/2622 ）。
  - AI 一要权限马上推送，用户自己的自动批准 hook 20 秒后批了，人白被叫一次（https://github.com/getpaseo/paseo/issues/11417 ，开着）。
  - 同一台后台登记了来自不同 Expo 项目的推送令牌，Expo 整批拒收，谁都收不到（https://github.com/getpaseo/paseo/issues/9269 ）。
  - 官方中转约每 51 秒断一次，长对话加载不完（https://github.com/getpaseo/paseo/issues/10814 ，开着）。
  - 桌面端自动升级后后台还跑旧版，后来加了「版本不符就重启」（https://github.com/getpaseo/paseo/issues/6385 ）。
- **不该学的**：
  - 推送正文明文带 AI 最后一条回复的前 220 个字、要权限时带工具参数，经 Expo、Apple、Google（packages/protocol/src/agent-attention-notification.ts:104-140、183-191）；「完全不连外网」的请求被转去讨论区关掉（https://github.com/getpaseo/paseo/issues/11427 ）。
  - 有定时规则给在跑的 AI 发话、把它叫醒（public-docs/schedules.md:11-18），正是 ADR 0007 禁止的；后台自带 MCP 服务，ADR 0010 定了不做 MCP。
  - 配对链接长期有效，没有按设备吊销；「每台设备一把钥匙、邀请只用一次」的改造挂着没做完（https://github.com/getpaseo/paseo/issues/416 ）。
- **怎么装、怎么升级**：桌面安装包；服务器上 `npm install -g @getpaseo/cli`；Docker；手机走应用商店。升级分正式和测试两个渠道，桌面正式版 18 小时内分批推，升完 24 小时内不再升普通版（public-docs/updates.md:43-45）。本体开源靠赞助，另有收费的托管服务（代码也开源）。

### Omnara（产品已整个换掉）

- **是什么**：2025 年的旧版是 Python 写的 `omnara` 命令，包住 Claude Code / Codex，手机上看对话、回答问题、收推送。2025-11 旧版停止维护；2026-08-05 起仓库变成一个 Go 写的「托管 agent 平台」，没有手机端，和「手机上管终端里的 AI」已无关。
- **仓库**：omnara-ai/omnara。
- **维护状态**：新产品活跃，最近提交 2026-12-05；旧版停在提交 500a82a。约 3500 星。
- **许可证**：现在 Apache-2.0；2025-07-09 建仓时是 MIT，五天后改成 Apache-2.0（提交 184f9e02）。
- **对应**：2、3、4（旧版，主要是反面教材）。
- **值得学的**：
  - **停更公告说了实话**：「旧版包着 Claude Code 命令行，Claude Code 一直在更新，维护不下去了」，新平台改用 Claude Agent SDK（README.md:3-13 @ 500a82a）。这是「包终端、读屏幕」走不通的一手证据。
  - **旧版推送按「要不要人回答」分级**：不用回答的默认不推；要回答的按用户设置推 Expo、邮件、短信；发送失败指数退避重试（src/servers/shared/notifications.py:96-160、187-246）。
  - **新版的事件流**：每个事件带序号，实时流用 SSE，断线带上次的序号重连就能补齐；「要权限」和「AI 提问」统一成一种「交互」，有「待答 / 已答 / 已取消」三态，能列出所有待答的（https://docs.omnara.com/events/streaming 、https://docs.omnara.com/events/interactions ）。可对照第⑤段「问题集中答」。
- **旧版怎么包 Claude Code**（反面教材，src/integrations/cli_wrappers/claude_code/claude_wrapper_v3.py @ 500a82a）：用 PTY 起 Claude，另开线程读它的对话记录文件；连续 3.5 秒屏幕上没看到「esc to interrupt」就算停了；在屏幕里找「Do you want」再一条条解析编号选项；手机的回答换成编号往终端里打；**回答对不上任何选项时，默认选编号最大的那个，通常是「No」**（:197、631-635、708-830、1236-1273）。
- **踩过的坑**：开了自动批准，一会儿推了 80 多条，因为命令行一卡「停下等输入」就判错（https://github.com/omnara-ai/omnara/issues/145 ）；换个终端模拟器就狂推（https://github.com/omnara-ai/omnara/issues/81 ）；接着旧会话跑时历史上每次提问都重推一遍，长会话能推上千条（https://github.com/omnara-ai/omnara/issues/215 ）；权限提示有两个选项时手机上只显示一个，读屏解析错了（https://github.com/omnara-ai/omnara/issues/83 ）。
- **不该学的**：读屏判状态和选项；回答对不上就替人选；旧版没有端到端加密，对话明文存在他们服务器；**手机 app 开着自动热更新的用户，被直接升到了和电脑端不兼容的新平台**（README 公告）。
- **怎么装、怎么升级**：旧版 `pip install omnara`；新版自架用 docker compose，机器上的小后台 `curl … | sh` 装、自己升级，可用环境变量关掉。

### VibeTunnel（起点外新增，基本停更）

- **为什么收**：它不解析对话，而是把终端本身搬进浏览器：服务端起终端，把输出流推给网页，和 orca-board 用 herdr-core 管终端的路线最接近；自带多种远程接入、浏览器推送、一台机器汇总多台的模式。
- **仓库**：amantus-ai/vibetunnel。
- **维护状态**：主干最近一次提交 2026-08-05（只是杂项），之前 4 个月没有实质提交；最近发布 1.0.0-beta.18（2026-07-11，预发布），从没出过正式版。约 4700 星。我推测基本停更。
- **许可证**：MIT，没换过。
- **对应**：2、4、7。
- **值得学的**（源码在 amantus-ai/vibetunnel @ f78324f）：
  - 自己不做中转，列出六种通道让用户选（Tailscale、ngrok、局域网、Cloudflare 临时隧道等），推荐 Tailscale Serve 拿自动证书的 HTTPS（README.md:182-311）。通道凭证存钥匙串，用临时配置文件传给子进程，不走命令行参数和环境变量（README.md:304-311），可借鉴到第 6 条。
  - 登录可以用系统账号、SSH 公钥，或在 Tailscale Serve 后面信任它注入的用户头（web/src/server/middleware/auth.ts:107-126）。
  - 断线补的是「一整屏终端」：服务端在内存里模拟一块屏幕，生成快照（docs/websocket.md:53-65）。
  - 一台总机汇总多台机器，每台只保持一条上行连接（docs/hq.md:1-40）。
- **踩过的坑**：iOS 上打不开键盘、开不了推送，评论里多人说改用 Omnara 或 Happy（https://github.com/amantus-ai/vibetunnel/issues/530 ）；iOS app 一直没做完（https://github.com/amantus-ai/vibetunnel/issues/53 ）；日志路由免登录、没合（https://github.com/amantus-ai/vibetunnel/pull/773 ）。
- **不该学的**：「AI 停下了」靠终端前台进程变回 shell 或者响铃字符来猜，Claude 中途等输入不会触发，要另外让 Claude 响铃（web/src/server/pty/pty-manager.ts:2309-2328；docs/push-notification.md:151-153）；推送订阅接口免登录（middleware/auth.ts:130-137）；仓库里留着一段改写 Claude 可执行文件、去掉其反调试检查的死代码（web/src/server/utils/claude-patcher.ts:59-120）。
- **怎么装、怎么升级**：macOS 用安装包或 `brew install --cask vibetunnel`，自带自动升级（Sparkle，分正式和预发布两个频道）；Linux 用 `npm install -g vibetunnel`，没有自动升级。手机端的网页和服务同源，版本天然一致。

## 三、驱动终端里的 AI、读对话记录（主要对应第 3、4 条，顺带第 1 条）

几种驱动方式先比一下：

| 驱动方式 | 谁这样做 | 发话 | 读状态 | 等它停下 | 权限请求 |
| :- | :- | :- | :- | :- | :- |
| 模拟终端 + 读屏 | AgentAPI、Claude Squad、CCManager | 往终端里粘贴再按回车 | 屏幕多久不变、认几句提示文字 | 同上 | 没有结构化表示，只能按键 |
| 结构化协议（JSON-RPC） | ACP、Codex app-server | 发一条请求 | 有现成的状态通知 | 有「这轮结束」和停止原因 | AI 发请求，客户端回选项 |
| 结构化流（一行一条 JSON） | Claude Code `-p`、Agent SDK、Gemini `-p`、Codex `exec --json` | 启动参数或输入流 | Claude 流里有状态变化 | 有结束消息、进程退出 | Claude 能回传；Codex exec、Gemini `-p` 直接拒 |
| 程序自己报状态 | herdr-core（`hc`） | `hc send` 粘贴 + 回车 | 只认程序自己报的状态，不读屏 | `hc wait` | 没有结构化表示 |

### AgentAPI（已归档）

- **是什么**：一个 Go 写的小服务，在内存里跑一个终端模拟器，把 Claude Code、Codex、Gemini 等十来家命令行 AI 包成 HTTP 接口（发消息、读消息、读状态、推事件），自带网页聊天界面。是「读屏驱动终端 AI」最完整的开源实现。
- **仓库**：coder/agentapi。
- **维护状态**：**2026-09-13 归档停更**，最后一次提交就是在 README 写上「deprecated and no longer maintained」；最后一版 v0.12.2（2026-05-27）。约 1500 星。
- **许可证**：MIT，没换过。
- **对应**：4、3、1。
- **值得学的做法**（源码在 coder/agentapi @ 7c468d5）：
  - **把屏幕切成一条条消息**：发话前拍一张屏幕快照，之后屏幕每变一次就和快照逐行比，快照里没有的新行算这一轮的回复（lib/screentracker/diff.go:10-56；pty_conversation.go:322-367）。代价是同样的内容出现两次会被当成旧行吞掉（https://github.com/coder/agentapi/issues/126 ）。
  - **发话两步确认**：用括号粘贴把整段一次贴进去，等回显和屏幕稳定，再按回车；没动静每 3 秒补一次回车，最多等 15 秒，屏幕没变就报错（pty_conversation.go:20-38、448-526）。
  - **读屏防撕裂**：读之前等终端 16 毫秒没有新输出、最多等 48 毫秒，避免读到画到一半的屏幕（lib/termexec/termexec.go:112-120）。
  - 作者自己在往结构化协议迁：仓库里已经有一个「同一套接口、底下换成 ACP」的实验实现（x/acpio/acpio.go:133-232）。
- **踩过的坑（几乎都是 Claude Code 一升级就坏）**：Claude Code 2.1.83 一升级就抓不到屏，用户只能钉回旧版并关自动升级（https://github.com/coder/agentapi/issues/207 ）；新旧消息串进同一条（https://github.com/coder/agentapi/issues/205 ）；新版引导页把横线字符换了，输入框认不出，发消息永远卡住（https://github.com/coder/agentapi/issues/209 ）；Claude 的选择菜单光标一直在动，屏幕永远不「稳定」，发话就超时，而括号粘贴的 ESC 又会被菜单当成「取消」（https://github.com/coder/agentapi/issues/171 ）；为绕一个旧 bug 加的「先打个 x 再退格」临时补丁，说好几天后删，一年后还在（https://github.com/coder/agentapi/issues/223 ）。这些都没修就归档了。
- **不该学的**：「屏幕 2 秒不变算停了」（lib/httpapi/server.go:281）对任何会动的界面都会永远判「在干活」；输入框靠每家一条字符规则认（lib/msgfmt/message_box.go:7-108），AI 一升级就判错；把「做成 MCP 服务让一个 AI 控制另一个 AI」当卖点，和 ADR 0010 冲突；实验的 ACP 通道对所有权限请求一律自动批准（x/acpio/acpio.go:89-96）。
- **怎么装、怎么升级**：从 Releases 下载单个程序；没有自动升级；已停更。

### Agent Client Protocol（ACP）

- **是什么**：一份「编辑器或客户端 ↔ 编程 AI」之间的开放协议，JSON-RPC，默认客户端把 AI 当子进程起、一行一条消息。规范、各语言 SDK、AI 注册表都在一个组织下。
- **仓库**：agentclientprotocol/agent-client-protocol（原 zed-industries/agent-client-protocol，旧网址会跳转）。
- **维护状态**：活跃。最近提交 2026-12-04；正式版 Schema v1.35.0（2026-11-23），v2 还是预发布（v2.0.0-beta.4）；约 4800 星。
- **许可证**：Apache-2.0，没换过。
- **对应**：4、3、1、5。
- **谁支持**（docs/get-started/agents.mdx @ 69b215b）：Gemini CLI 自带（`gemini --acp`）；Claude Code 没有原生支持，要装第三方适配器 agentclientprotocol/claude-agent-acp（底下调 Anthropic 的 TypeScript Agent SDK，那个 SDK 是商业条款、不是开源许可证）；Codex 要装 agentclientprotocol/codex-acp（底下起 Codex 的 app-server）；另有 Copilot、Cursor、OpenCode 等几十家。
- **值得学的做法**：
  - **一轮对话的形状**：协商版本 → 新建或恢复会话 → 发话 → AI 一段段推进度（消息片段、工具调用、计划）→ 需要时反过来问客户端要权限 → 客户端可取消 → 这轮结束时带「停止原因」（docs/protocol/v1/overview.mdx:10-45）。**停止原因是固定几种**：正常说完、超长、超轮数、拒绝、被取消；取消时挂着的权限请求必须都回成「已取消」（prompt-turn.mdx:616-659）。「等它停下」不用猜。
  - **权限请求**：AI 发请求，带一组选项，每个选项是「允许一次 / 总是允许 / 拒绝一次 / 总是拒绝」之一；客户端回选中的选项 id；AI 不认识的回答不能当批准（tool-calls.mdx:137-250）。
  - **v2 的状态只有四种**：在跑、等人、空闲（带停止原因）、不知道；规范要求卡在等人时必须报「等人」，恢复后必须报「在跑」（docs/protocol/v2/prompt-lifecycle.mdx:162-215、893-918）。
  - **恢复会话 = 把历史按直播的格式重放一遍**（session-setup.mdx:87-191），聊天界面「打开旧对话」和「实时追加」可以走同一条路。
  - **v1、v2 长期并存，按连接协商**（docs/protocol/v2/migration.mdx:8、30）。
- **踩过的坑**：Claude 适配器曾写死禁用 AI 提问，2026-03 到 06 期间 Claude 没法通过 ACP 问人（https://github.com/agentclientprotocol/claude-agent-acp/issues/490 ）；模型流异常结束时这轮不收尾，会话一直显示在跑，说明结构化协议下状态也靠适配器写对（https://github.com/agentclientprotocol/claude-agent-acp/issues/825 ）；Bash 权限弹窗显示的是模型写的描述而不是真实命令，32 个赞（https://github.com/agentclientprotocol/claude-agent-acp/issues/1068 ，已修）；没办法告诉客户端「后台任务还在跑、跑完 AI 会自己接着干」（https://github.com/agentclientprotocol/claude-agent-acp/issues/1285 ，开着）。
- **不该学的**：
  - v2 规定「客户端提供给 AI 的工具请用 MCP」，并删了 v1 的客户端文件和终端接口（migration.mdx:14）。想通过 ACP 把 orca-board 的能力交给 AI，协议给的路是 MCP，和 ADR 0010 冲突。只拿 ACP 来驱动 AI 不要求 MCP。
  - 客户端必须把 AI 当子进程起、自己握着它的输入输出（docs/protocol/v1/transports.mdx:8-26），AI 就不在终端里、人没法连上去看。这和 orca-board「AI 跑在 hc 的终端里」是两条路。
  - Claude 和 Codex 都要再装一层第三方适配器，适配器自带一份 AI 程序，可能和用户自己装的版本不一样。

### 三家 AI 官方的程序接口（不算借鉴对象，是绕不开的一手资料）

**Claude Code**（本体不开源；Python Agent SDK 是 MIT，仓库 anthropics/claude-agent-sdk-python；TypeScript SDK 是商业条款）。2026-12-04 发了 v2.1.337。

- **怎么驱动**：`claude -p … --output-format stream-json`，输出一行一个事件，每轮以结果消息结束（官方文档 https://code.claude.com/docs/en/headless ）。Agent SDK 实际就是起一个 `claude` 子进程，两边在同一对输入输出上互发控制消息（claude-agent-sdk-python src/claude_agent_sdk/_internal/transport/subprocess_cli.py:576、837；_internal/query.py:431-471 @ 6a1d71e）。
- **权限请求能回传、不经过 MCP**：设了回调时，CLI 把权限请求作为控制消息发过来，带工具名、参数、原因；回「允许（可改参数）」或「拒绝（附原因）」（types.py:2383-2406；query.py:631-700）。AI 提问也走同一个回调，回答按「问题原文 → 选中的选项」给（https://code.claude.com/docs/en/agent-sdk/user-input ）。
- **状态**：流里有「状态变了」的消息：空闲、在跑、等人（query.py:270-279、490-535）。另外 **`claude agents --json` 能列出本机每个活着的会话（包括终端里的交互会话）和状态：忙、等人、空闲，等人时还写明在等什么（权限、输入、对话框等）**；这个功能标着 research preview（https://code.claude.com/docs/en/agent-view ）。
- **对话记录**：放在 `~/.claude/projects/<目录名改写>/<会话ID>.jsonl`，默认保留 30 天。**官方原话：格式是 Claude Code 内部的，每个版本都会变，直接解析的脚本任何一次发布都可能坏**；要用就用 `/export`、`-p --resume` 或钩子给的记录路径（https://code.claude.com/docs/en/sessions ）。记录是一棵树不是一条直线，官方 SDK 读的时候先找叶子再往回走、跳过旁支（_internal/sessions.py:931-1020）；坏行直接跳过（:897-929）。两个终端同时恢复同一个会话会写进同一个文件，之后可能丢消息（同一文档）。
- **要注意的**：`-p` 默认没人批的调用直接拒；`-p` 和 SDK 会话默认不进 `/resume` 列表；订阅账号能不能用 SDK 和 `-p` 变过、又暂停过，帮助页现在写「仍算进订阅额度」（https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan ）。

**Codex**（仓库 openai/codex，Apache-2.0）。2026-12-04 发了 0.174.0。

- **怎么驱动**：`codex app-server`，JSON-RPC，一行一条；流程是建会话或恢复 → 发话 → 一串进度通知 → 这轮结束；能打断（codex-rs/app-server-protocol/src/protocol/common.rs:583-625、1145-1164 @ 57a86aa；官方文档 https://learn.chatgpt.com/docs/app-server ）。能按当前版本生成 TypeScript 类型（`codex app-server generate-ts`）。
- **状态是现成字段**：没加载、空闲、系统错误、在跑；在跑时还分「等人批准」和「等人回答」（v2/thread.rs:1825-1842）。
- **权限和提问**：服务端反过来向客户端要批准（执行命令、改文件、权限），回答有「接受 / 本会话都接受 / 拒绝但这轮继续 / 拒绝并中断」（common.rs:1952-1985；v2/item.rs:71-90）。一次跑完的 `codex exec` 遇到要批准的会直接拒（codex-rs/exec/src/approval_warning.rs:6-18）。
- **终端给人看、程序另拿事件**：Codex 的终端界面启动时如果发现本机有常驻服务就连上去（codex-rs/tui/src/lib.rs:1101-1120），外部程序也能连同一个服务、重新加入正在跑的对话；Codex 团队成员说「很多客户端可以同时连一个服务，甚至同时操作同一个对话」（https://github.com/openai/codex/issues/48500 ）。是三家里唯一看到的两全形态；没实测。
- **对话记录**：`~/.codex/sessions/…/rollout-<时间>-<id>.jsonl`，追加写、每行刷盘，续写前补换行防半行（codex-rs/rollout/src/recorder.rs:2047-2100）；**超过 7 天的会被压成 `.zst`**（compression.rs，2026-06 加入）；分叉的对话会复制父对话的历史；没有格式承诺，官方让外部程序用 app-server 的读历史接口。
- **要注意的**：**0.157 起终端界面默认连共享的常驻服务，hook 和 AI 跑的命令拿到的是「第一个启动服务的那个终端」的环境变量，tmux、herdr 这类按环境变量认终端的工具全部认错**；Codex 团队成员回应「你们依赖的是从没承诺过的副作用」，临时办法是 `codex --no-daemon`（https://github.com/openai/codex/issues/48500 ，开着）。

**Gemini CLI**（仓库 google-gemini/gemini-cli，Apache-2.0）。2026-12-02 发了 v0.72.0。

- **怎么驱动**：`gemini -p … --output-format stream-json`，有固定的事件类型和退出码（docs/cli/headless.md:15-45 @ 8ba1fdb）；或 `gemini --acp` 走 ACP。`-p` 模式下要问人的调用一律当拒绝。
- **对话记录**：`~/.gemini/tmp/<项目短名>/chats/session-….jsonl`。**2026-04 才从「整个文件一个 JSON」改成一行一条**（https://github.com/google-gemini/gemini-cli/pull/23749 ）；文件里除了消息行，还有「改前面某条、回退到某条、改元数据」三种指令行，同一 id 再出现就覆盖前一条（packages/core/src/services/chatRecordingTypes.ts:123-160）；目录名从哈希改成短名，文档没跟上（docs/cli/session-management.md:18 对照 storage.ts:277-323）。
- **hook**：有「一轮开始」「一轮结束」「通知」等事件，可以拿来报状态（docs/hooks/index.md:42-50）。

### ccusage（起点外新增）

- **为什么收**：一个工具里解析 Claude、Codex、Gemini 三家的本地记录，对每家文件的坑写了很细的文档。
- **仓库**：ccusage/ccusage（原来放在个人账号下，旧网址会跳转）。
- **维护状态**：活跃，最近提交 2026-12-06，最近发布 v20.1.2（2026-11-25）；约 2 万星。
- **许可证**：MIT，没换过。
- **对应**：3（顺带 6）。
- **值得学的做法**（源码在 ccusage/ccusage @ 6ba68ce）：
  - **每家一个适配器**，公共部分只放扫描和汇总（rust/adapters/README.md）。
  - **分清「还在写」和「真坏了」**：打开文件时记下大小和修改时间；读到最后一行不完整时再看一次，变了就当还在写、安静跳过，没变才报截断。注释写明：写的人暂停和崩溃看起来一样，只有「打开后又变了」才能证明还在写（rust/adapters/common/src/units.rs:44-60；common/src/jsonl.rs:559-577）。
  - **每家记录的坑写成文档**：Claude 一条回复拆成多行、同一条可能复制进多个文件、旁支文件会把父对话整段重放；Codex 要同时扫 `.jsonl` 和 `.zst`、分叉会复制历史；Gemini 两种文件都要扫（rust/adapters/claude/src/README.md、codex/src/README.md、gemini/README.md）。
  - **报错不带原文**：解析失败只报类别和位置，不打印原始行，因为里面可能有提示词（common/src/jsonl.rs:548）。和第 6 条有关。
- **踩过的坑**：Codex 一次更新把记录压成 `.zst`，ccusage 只认 `.jsonl`，约三分之一用量消失（https://github.com/ccusage/ccusage/issues/1888 ）；Claude 旁支文件重放整段对话，用量重复计算（https://github.com/ccusage/ccusage/issues/913 ）；别的 AI 把记录整个换成数据库，读不到了（https://github.com/ccusage/ccusage/issues/1700 ）。
- **不该学的**：它是事后整批读的统计工具，不做实时追加。
- **怎么装、怎么升级**：`npx ccusage@latest`，npm 包按平台带预编译程序；没有自动升级。

### claude-code-log（起点外新增）

- **为什么收**：正好是「把对话记录做成聊天界面、边写边更新」的开源实现，处理了 Claude 记录的树状结构和子代理。
- **仓库**：daaain/claude-code-log。
- **维护状态**：活跃，最近提交 2026-12-06，最近发布 1.8.0（2026-11-15）；约 1300 星。
- **许可证**：MIT，没换过。
- **对应**：3。
- **值得学的做法**（源码在 daaain/claude-code-log @ 669c29d）：
  - **按树排序，不按时间**：用「父条目 → 子条目」的关系排消息（claude_code_log/dag.py:1-7）。
  - **实时追加**：每 0.25 秒看一次文件大小和修改时间；有变化后等 0.3 秒安静期再转换，**但最多攒 2 秒必须出一次**（Claude 一轮会连续追加好几行，不攒的话每行都重画）；特意不用系统的文件通知，理由是没依赖、网络盘也能用（claude_code_log/watch.py:1-62）。网页侧内容变了才重取，保住滚动位置（server.py:182-226）。
- **踩过的坑**：手机遥控驱动的会话，记录里少一个版本字段，严格校验不过就整行丢掉，一个会话约三分之一消息不见（https://github.com/daaain/claude-code-log/issues/431 ，2026-11-23，开着）。说明每行严格校验，格式一变就会悄悄大面积丢消息。
- **怎么装、怎么升级**：`uv tool install claude-code-log` 或 pip；没有自动升级。

### 和 herdr-core（`hc`）的事实对照

hc 现有的（herdrdev/herdr-core docs/commands.md、README.md:151-157 @ 23bae62）：起终端、粘贴并回车（会等人没打完的草稿，可以按状态才发）、读屏和历史、等子终端停下、一行一条推状态变化、按停止键。**状态只认程序自己报的（OSC 7501），hc 明确规定不读屏猜状态、不认任何一家 AI**；不报的程序就没有状态。

| 能力 | hc 有没有 | 哪里有、怎么做 |
| :- | :- | :- |
| 把屏幕切成一条条聊天消息 | 没有，只给原文 | AgentAPI：发话前拍快照，逐行比新增 |
| 「等人批准」和「等人回答」分开 | 只有「卡住」，具体等什么没有 | Codex 状态字段；`claude agents --json` 的「在等什么」；ACP v2「等人」 |
| 权限请求是结构化数据、回答是选项 | 没有，只能往对话框里打字 | ACP、Codex app-server、Claude 控制协议 |
| 一轮结束带「为什么停」 | 没有 | ACP 停止原因；Codex 这轮结束；Claude 结果消息 |
| 不靠读屏查终端里交互会话的状态 | 要程序或钩子自己报 | `claude agents --json`（预览功能）；Claude 的 `~/.claude/sessions/<pid>.json`（无文档，Nimbalyst、CloudCLI 在用） |
| 终端给人看、程序另拿结构化事件 | 终端这一半有 | Codex 终端界面 + 共享常驻服务（没实测） |
| 读三家对话记录 | 没有 | 见下表 |

### 三家对话记录对照

| | Claude Code | Codex | Gemini CLI |
| :- | :- | :- | :- |
| 位置 | `~/.claude/projects/<目录名改写>/<id>.jsonl` | `~/.codex/sessions/…/rollout-….jsonl`，旧的在归档目录 | `~/.gemini/tmp/<项目短名>/chats/session-….jsonl` |
| 结构 | 一棵树（每条有父条目） | 一行一条，十几种类型 | 消息行 + 「改前文 / 回退 / 改元数据」指令行 |
| 写法 | 追加；元数据也追加 | 追加、每行刷盘；7 天后压缩 | 追加；出错时整份重写 |
| 半行 | 官方 SDK 跳过坏行 | 续写前补换行；读时跳过坏行 | 读时忽略坏行 |
| 官方态度 | 明说格式是内部的、每版会变 | 没承诺；让外部用 app-server | 文档已落后于代码 |
| 官方读取接口 | Python SDK 的读会话函数；钩子给的记录路径 | app-server 的读历史接口 | 没查到 |

## 四、角色分工、工作组、叫醒（主要对应第 5 条）

八家先横着比：

| 项目 | 角色怎么写、多长 | 谁决定下一步叫谁 | 有没有定时叫醒 AI | 查人的和被查的同模型吗 | 防死循环、防烧钱 |
| :- | :- | :- | :- | :- | :- |
| BMAD-METHOD | 技能文件夹：入口 17–64 行 + 配置 56–143 行，细节让 AI 按需读 | 人挑；无人值守时一个 AI 循环挑票 | 没有（不常驻） | 规定同一档模型 | 修改-评审超 5 次停，AI 自己数 |
| BMad Loop | 不写角色，驱动 BMAD 的技能 | Python 代码 | 卡住后往终端发「唤醒提示」，总数封顶 6 次 | 评审可换一家，不强制 | 开发 2 次、评审 3 轮、90 分钟、token 上限 |
| MetaGPT | 代码里几个一句话字段 | 老版代码按订阅；新版 AI 组长派 | 没有（一次性跑完） | 默认同一个，可按角色配 | 预算超了抛异常；默认 3 轮 |
| ChatDev | 1.0：一张 JSON，9 个角色共 64 行 | 代码按配置表走 | 没有（一次性跑完） | 1.0 同一个；2.0 可配 | 每段循环 3–10 次上限 |
| Ruflo（原 claude-flow） | 89 个代理文件，中位 258 行 | AI（提示词里写「做完发给谁」） | 有，出过烧光配额的事故，后改默认关 | 没写模型，我推测同一个 | 事后加：全用户每小时 2 次、出错熔断 60 分钟 |
| Gas Town | 每个角色一份模板 153–597 行，会话开始时整份注入 | AI（市长）派活 + 代码管合并队列 | 有：3 分钟心跳拉起 AI 分诊；巡逻 AI 自己循环 | 按角色分贵贱档，不查是否同家 | 冷却、空闲时压制、急停 |
| OpenAI Symphony | 一份工作流文件（示例 329 行） | 代码按工单状态派；状态由 AI 改 | 代码每 30 秒查工单；工单没结束就续叫 AI | 只接 Codex | 单次 20 轮、并发 10；没查到总上限 |
| Agent Orchestrator | 不分角色（工人、可选评审） | 代码（观察 GitHub 后送回对应 AI） | 代码定时查事实，有变化才叫 AI | 评审可选，不强制不同家 | 按签名去重；CI 修复不设上限 |

逐条对照已定的 ADR（只写一样还是不一样）：

- **ADR 0007「定时的东西不准叫醒 AI」**：Ruflo、Gas Town、BMad Loop 都定时叫过 AI，**三家都出了事、事后补了冷却、上限或默认关**；Agent Deck（见第一节）的总指挥心跳一天烧 2.2 亿 token。Symphony、Agent Orchestrator 的定时只跑代码，和我们一样。
- **ADR 0007「hooks 只报状态、中枢唯一判断」**：BMad Loop、Agent Orchestrator 一样；Ruflo（AI 之间直接传话）不一样。
- **ADR 0007「对方正忙就攒进收件箱、合并成一次叫醒」**：Agent Orchestrator 已这样做；Gas Town 的 https://github.com/gastownhall/gastown/issues/4607 是没这样做的后果：送的信变成对方的新一轮，把对方正在跑的命令打断，最贵的一次杀掉了跑到一半的数据库。
- **ADR 0007「卡死只认一种疑点、时长设宽」**：Gas Town 的 https://github.com/gastownhall/gastown/issues/4887 说明，工人被用量上限挡住时，看起来和真卡死一模一样，按时长判卡死会把健康的工人杀掉。
- **ADR 0008「整份带上、150 行上限」**：Gas Town 整份注入但每份 153–597 行；BMAD 入口短但让 AI 按需读；Ruflo 中位 258 行且带了大量用不上的。**八家都没有对角色正文长度做程序检查**；BMAD 有自动校验，只查格式。
- **ADR 0009「固定接力由代码推」**：BMad Loop、ChatDev 1.0、Symphony（派活部分）、Agent Orchestrator 一样；MetaGPT 新版、Ruflo、Gas Town 由 AI 派活。
- **ADR 0009「查人的和被查的不同家，程序检查」**：**没有一家在起角色时由程序强制**。BMad Loop、MetaGPT、ChatDev 2.0 只是能配；BMAD 反而规定评审和当前会话同一档模型。
- **ADR 0009「打回超次数就停、token 预算」**：BMad Loop、ChatDev、MetaGPT 有硬上限；Symphony 没查到总上限；Agent Orchestrator 的 CI 修复不设上限。

### BMAD-METHOD

- **是什么**：装进 Claude Code、Codex 等编程 AI 里的「技能 + 角色」包，按敏捷流程分出分析、产品、架构、UX、PO、开发几个角色，另有一个总入口角色。
- **仓库**：bmad-code-org/BMAD-METHOD。
- **维护状态**：活跃，最近发布 v7.2.0（2026-12-04）；约 5.6 万星。v6 冻结在一个分支只修 bug。
- **许可证**：MIT（GitHub 显示 NOASSERTION，我推测是因为文件末尾加了商标声明），类型没换过。
- **对应**：5（顺带 7）。
- **值得学的做法**（源码在 bmad-code-org/BMAD-METHOD @ c978bf8）：
  - **团队、个人两层覆盖，升级不冲掉**：自带的配置每次升级覆盖，团队改另一个文件、个人再改一个，合并规则写死（skills/method/bmad-agent-dev/customize.toml:1-5）。
  - **按大小分快车道和完整流程**：小改动直接 build，大活走需求 → 设计 → 拆票 → 开发（README.md:18、27），和我们的快车道一样。
  - **无人值守时只看计划文件里的状态，不信 AI 在聊天里说的**（customize.toml:31；references/unattended.md:13-24）。
  - **评审「再来一遍」的停止标准**：第三轮还有真问题，说明毛病在票、设计或规则文件，不在代码（references/review.md:27）；规则文件太长会拖慢每个评审（:43）。
- **踩过的坑**：写一个故事一步就用 8–10 万 token（需求文档 1400 行、架构文档 4800 行）（https://github.com/bmad-code-org/BMAD-METHOD/issues/1235 ）；每一步都要用户按继续，全文反复回传，token 一步步翻倍，维护者回应要去掉「不停的继续闸门」（https://github.com/bmad-code-org/BMAD-METHOD/issues/2373 ）。**维护者自己一直在砍**：核心技能从 14 个减到 8 个（CHANGELOG.md:157），有一版净删约 6.8 万行（CHANGELOG.md:1032）。
- **不该学的**：角色流程靠 AI「按菜单自己去读」，和 ADR 0008「整份带上」不一样；「超 5 次就停」是写在提示词里让 AI 自己数（skills/method/bmad-build-auto/step-04-review.md:107），不是程序卡的；规定评审子代理和当前会话同一档模型（step-04-review.md:13）；总量很大，v7 技能的 Markdown 合计约 1.7 万行、Python 约 3.5 万行。
- **怎么装、怎么升级**：`npx bmad-method install`；升级 `npx bmad-method update` 再跑一次设置；入口角色启动时并行查更新、结果缓存 24 小时。v6 到 v7 是大迁移，配置格式整个换了，专门写了一个 1235 行的迁移脚本，迁移前自动备份。

### BMad Loop（BMAD 官方模块）

- **是什么**：给 BMAD 开发阶段用的「确定性循环」：Python 代码挑故事 → 起一个新会话实现 → 另起会话评审 → 跑测试 → 提交，AI 只干有创造性的部分。
- **仓库**：bmad-code-org/bmad-loop。
- **维护状态**：最近提交 2026-12-06，最近发布 v0.13.2（2026-10-10）；约 200 星；README 写明早期测试、1.0 前随时有破坏性改动。
- **许可证**：MIT，没换过。
- **对应**：5、4。**和 ADR 0007、0009 最像的现成实现之一。**
- **值得学的做法**（源码在 bmad-code-org/bmad-loop @ cee0369）：
  - **控制循环里没有 AI**：挑故事、重试预算、闸门、完成判断都是普通代码；会话算完成只认「AI 程序发来的完成事件」或「进程死了」，**从不认模型说的话**；超时、卡住、超预算都按失败结束（README.md:7、35）。
  - **hooks 只写事件文件，代码来读**：每个事件原子写一个文件，编排器扫这个目录；**目录放在项目外面**，防止切分支、回滚把正在跑的控制通道弄丢（src/bmad_loop/signals.py:1-12、31-36）。
  - **硬上限全是配置项**：开发最多 2 次、评审最多 3 轮、单会话 90 分钟、静默 600 秒算疑似卡住、按会话的 token 上限（src/bmad_loop/policy.py:96-208）。
  - **评审可以换一家**：开发、评审、分诊、复盘各配一家，支持六家（policy.py:1739-1748）。
  - **只有它一个写看板文件**，写入排队，不让状态倒退（README.md:38）。
- **踩过的坑**：Claude 的 Stop hook 跑得慢时，空闲检测往终端里写「你好像空闲了」，**AI 把它当用户输入去回应，又触发 Stop hook，无限循环**；修法是给唤醒提示设一个只减不补的总上限，注释直接写「唤醒提示本身就是一次提交的回合，不设上限就一直烧到超时」（https://github.com/bmad-code-org/bmad-loop/issues/149 ；policy.py:151-168）。新旧版 hook 写事件的位置不一样时，完成事件全丢、每个会话都卡到超时，所以新版同时扫两个目录（signals.py:8-18）。
- **不该学的**：卡住到点后代码往 AI 终端里发唤醒提示，是「定时的东西直接叫醒 AI」，#149 就是这么出的循环；评审换模型是可选，不是程序强制。
- **怎么装、怎么升级**：`uv tool install` 从 git 装，再 `bmad-loop init`；升级跑它的设置命令，内部重装并刷新各项目里的技能副本。第一次要先手动开一次 Claude 接受信任提示，后台起的会话答不了首次对话框（README.md:65）。

### MetaGPT（基本停更）

- **是什么**：Python 多智能体框架，把产品经理、架构师、项目经理、工程师、QA 写成角色，模拟一家软件公司从一句需求产出代码。
- **仓库**：FoundationAgents/MetaGPT（原来放在个人账号下，旧网址会跳转）。
- **维护状态**：最近提交 2026-01-21，之后 10 个多月没动；最近发布 v0.8.2（2025-03-09）。约 7.2 万星。团队主推商业产品。
- **许可证**：MIT，没换过。
- **对应**：5。
- **值得学的做法**（源码在 FoundationAgents/MetaGPT @ 11cdf46）：
  - **角色极短**：架构师就是「身份、目标、约束」各一句，加「做什么动作、盯哪类产出」（metagpt/roles/architect.py:28-52）。
  - **老版由代码按「订阅」路由**：每个角色声明关心哪类产出，只有对上的才拿得到（metagpt/roles/role.py:411）。
  - **钱和轮数的硬上限**：设预算，每轮开跑前查，超了就停；默认只跑 3 轮，全员空闲就提前停（metagpt/team.py:92-134）。可以按角色配不同模型（config/config2.example.yaml:24-52）。
- **踩过的坑**：让模型按 JSON 回话再由代码解析，有的模型生成不了预期格式就反复重试，维护方回应「再跑一次」（https://github.com/FoundationAgents/MetaGPT/issues/562 ）。
- **不该学的**：**新版从「代码按订阅路由」改成一个 AI 组长读提示词派活**（metagpt/prompts/di/team_leader.py:3-30），组长提示词还写「代码评审派给工程师」，写代码的和评审的是同一个角色；每个通用角色一轮最多让 AI 自己决定 50 步（metagpt/roles/di/role_zero.py:71、98）。
- **怎么装、怎么升级**：`pip install --upgrade metagpt`；最新版装不上要钉一个依赖的版本（https://github.com/FoundationAgents/MetaGPT/issues/1910 ）。

### ChatDev

- **是什么**：「虚拟软件公司」。1.0 是 CEO、CTO、程序员、评审、测试几个 AI 按固定流水线两两对话写软件；2.0（改名 DevAll）变成零代码的多智能体流程平台，用 YAML 画图。
- **仓库**：OpenBMB/ChatDev（1.0 移到 `chatdev1.0` 分支）。
- **维护状态**：主分支最近提交 2026-10-30，最近发布 v2.2.0（2026-03-23）；约 3.5 万星。
- **许可证**：Apache-2.0，没换过。
- **对应**：5。
- **值得学的做法**：1.0 的流程由一张配置表写死、代码推：需求 → 选语言 → 写代码 → 补全（最多 10 轮）→ 评审（最多 3 轮）→ 测试（最多 3 轮）→ 文档（CompanyConfig/Default/ChatChainConfig.json @ 31fd994）；9 个角色的说明一共 64 行。2.0 每个节点可以各配模型，图里的环默认最多 100 次（workflow/cycle_manager.py:16、23 @ 464a681）。
- **不该学的**：循环提前结束靠 AI 回一句「Finished」、代码做字符串匹配（chatdev/composed_phase.py:213-217），AI 不说这句就一直跑到上限；1.0 全程只有一个模型；每段是两个 AI 来回对话，没有工单、没有事件，是一次性跑完的批处理。
- **怎么装、怎么升级**：从源码装或 docker compose；没有自动升级。

### Ruflo（原名 claude-flow，反面例子为主）

- **是什么**：给 Claude Code 加「蜂群」多代理编排的工具包：一个 npm 命令往项目里装几十个代理定义、规则文件、hooks、MCP 服务和后台守护进程。
- **仓库**：ruvnet/ruflo（原 ruvnet/claude-flow，会跳转）。
- **维护状态**：极活跃，最近发布 v3.83.0（2026-12-06），四周内发了 30 个版本；约 8.3 万星。
- **许可证**：MIT，没换过。
- **对应**：5。
- **吃亏后补上的做法**（源码在 ruvnet/ruflo @ 89c295b）：
  - **全用户一份「起 AI」预算和熔断**：所有后台自动起的 `claude --print` 起之前都要过一个账本：默认同时最多 1 个、每小时 2 次、每天 12 次，遇到配额报错熔断 60 分钟（v3/@claude-flow/cli/src/services/global-ai-budget.ts:1-28）。
  - **定时 AI 任务默认关，要用户明确同意**：注释原话「找到 claude 命令不等于授权定时调用模型」（worker-daemon.ts:137-144）。
  - **后台进程自带寿命**：默认 12 小时自动退出，起因是一个守护进程跑了 19 天、漏出几万次 `claude --print`（worker-daemon.ts:212-219）。
- **踩过的坑（一手证据）**：
  - **P0 事故**：每个 worktree 起一个守护进程，每个默认跑三个每 10–20 分钟调一次 Claude 的定时任务，worktree 一多就把用户每小时配额悄悄烧光，交互用的会话被限流；另一用户约 10 分钟烧完额度（https://github.com/ruvnet/ruflo/issues/2661 ）。
  - **规则太重**：默认装 106 个代理定义，约 30 万 token 的上下文负担，大多引用不存在的服务、根本用不了；仓库所有者回复「这是真问题，数字准确」并给了精简计划，2026-11-23 的自动分诊评论写「计划没执行，膨胀还在长」（https://github.com/ruvnet/ruflo/issues/1504 ，开着）。本次实数：装进项目的代理文件 89 个、3.3 万行，中位 258 行，71 个超过 150 行，最长 1233 行；仓库自己的根规则文件 1562 行。
  - **README 说「hooks 会自动把任务派给合适的代理」，实际 Claude 根本不调用那些工具**，hooks 塞进上下文的提示只是文字，Claude 经常忽略（https://github.com/ruvnet/ruflo/issues/1497 ）。
  - 外部评测说「起代理」只是往内存表里写一条记录、没起进程（https://github.com/ruvnet/ruflo/issues/1896 ）。
- **不该学的**：谁接下一棒由 AI 决定，提示词里写「等 X 做完用 SendMessage 发给 Y」，AI 之间直接传话（v3/@claude-flow/cli/src/init/claudemd-generator.ts:89-136），和 ADR 0007「传话写进工单、由中枢叫醒」相反；定时任务叫 AI；代理文件都没写模型；发版极频繁、文档和实际对不上。
- **怎么装、怎么升级**：`npx ruflo@latest init`、`curl … | bash`、全局 npm，或装成 Claude Code 插件；升级就是再跑 `@latest`，有的修复要求老用户带 `--force` 重跑初始化。

### Gas Town（起点外新增）

- **为什么收**：和 orca-board 形态最接近：在本机用 tmux 起一群 Claude Code、Codex，分角色（市长、工人、盯工人的、合并队列、巡逻、杂活、分诊），有常驻守护进程、信件、工单库。它有定时心跳和 AI 巡逻，正好和 ADR 0007 对照。
- **仓库**：gastownhall/gastown（旧网址会跳转）。官方文档写「正在被 Gas City 接替」（docs/agent-provider-integration.md:541），继任项目 gastownhall/gascity，本次没细看。
- **维护状态**：最近提交 2026-11-12，最近发布 v1.2.1（2026-06-06）；约 1.9 万星。
- **许可证**：MIT，没换过。
- **对应**：5、4、1。
- **值得学的做法**（源码在 gastownhall/gastown @ 94cc822）：
  - **角色说明由程序在会话开始时整份注入**，不靠 AI 自己去读（docs/HOOKS.md:224-241），和 ADR 0008 一样。
  - **平时靠事件叫醒，心跳只管恢复**：守护进程注释写「平时的叫醒走订阅，固定间隔心跳只管恢复」；心跳里先查事实：进程在不在、心跳文件新不新（internal/daemon/daemon.go:510-513、853 起）。
  - **按角色配贵贱模型**，巡逻类用便宜的（internal/config/cost_tier.go:62-110）；**有急停**：打开后守护进程不再重起任何 AI。
- **踩过的坑**：心跳每次都新起一个 AI 分诊会话、没有冷却，「增加 token 和进程开销」，后来加冷却和空闲压制（https://github.com/gastownhall/gastown/issues/2084 ）；送信打断对方正在跑的命令（#4607）；按时长判卡死误杀被用量上限挡住的工人（#4887）。
- **不该学的**：巡逻角色是一个 AI「持续跑巡逻循环」，一次 25 步，模板里专门要求 AI 别为了省 token 跳步（internal/templates/roles/deacon.md.tmpl:40-48、196-199）；心跳拉起 AI 做判断；**角色模板很长**：工人 597 行、Deacon 422 行、市长 357 行，最短的 153 行，全部超过 150 行；派活由市长这个 AI 决定。
- **怎么装、怎么升级**：`brew install gastown`（连带工单库和数据库一起装）；Linux 用 `go install`；也有 npm 包和 Docker。macOS 上 `go install` 出的未签名程序会被系统杀掉。

### OpenAI Symphony（起点外新增）

- **为什么收**：OpenAI 官方出的「按工单驱动多个编程 AI」规格书加参考实现，和 ADR 0009「固定接力由代码按工单推」最直接可比。
- **仓库**：openai/symphony。
- **维护状态**：最近提交和最近发布都是 2026-09-15（v0.0.3）；约 2.8 万星；关掉了 issue；README 写明「低调的工程预览，只在可信环境测试」。
- **许可证**：Apache-2.0，没换过。
- **对应**：5、4。
- **值得学的做法**（openai/symphony SPEC.md @ be10a1b）：
  - **代码轮询工单，AI 只干活**：先对账在跑的工单 → 校验配置 → 拉候选 → 排序 → 有空位就派（SPEC.md:735-752）。
  - **卡死由代码查，不叫 AI**：每轮算「离上次收到 AI 事件多久」，超时就杀掉重排；人把工单挪到终态，就停 AI、清工作区（SPEC.md:819-839）。
  - **并发和重试有数**：全局最多 10 个，可按工单状态分别限额；失败重试间隔翻倍、最长 5 分钟（SPEC.md:444-461、790-805）。
  - **工作流配置和提示词在仓库里同一份文件**，改了热加载。
- **不该学的**：改工单状态、留言、挂 PR 都由 AI 自己做，编排器只读（SPEC.md:1310-1321），所以「挪到下一步」是 AI 决定的；**一轮正常结束后，只要工单还活跃，代码就再发一段「继续」，单次最多 20 轮，结束 1 秒后又排一次续跑检查**（elixir/lib/symphony_elixir/agent_runner.ex:101-140；orchestrator.ex:208-221），规格书里没查到对同一张工单总续跑次数或总花费的上限；示例提示词让 AI 自己「等待并轮询评审结果」；只接 Codex，示例里批准策略是「从不问」。
- **怎么装、怎么升级**：让自己的编程 AI 照着规格书重写一个，或用 Elixir 参考实现从源码跑；没有安装包和自动升级。

### Agent Orchestrator（起点外新增）

- **为什么收**：把 CI 失败、评审意见、合并冲突这些 GitHub 上的事实由代码观察到，再送回负责那条分支的 AI；AI 正忙时消息排队、合并成一次送。正是 ADR 0007「事件叫醒、收件箱合并、去重」的现成实现。
- **仓库**：OrchestratorInc/agent-orchestrator（原 ComposioHQ/agent-orchestrator，会跳转）。
- **维护状态**：极活跃，最近发布 v0.15.10（2026-12-06）；约 1.6 万星。另有桌面和手机端。
- **许可证**：Apache-2.0（2026-06 加入），没换过。
- **对应**：5（另涉 1、2、7）。
- **值得学的做法**（源码在 OrchestratorInc/agent-orchestrator @ ea22ed3）：
  - **观察是代码，有新事实才叫 AI**：每 30 秒查一次 GitHub、和本地比，有变化才通知；每 5 秒探一次各 AI 进程，只报事实（docs/architecture.md:701-727）。
  - **同一件事只送一次**：每类反馈有一个「签名」，签名没变就不再送；评审意见每条最多送 3 次；去重状态存库，重启后接着用（backend/internal/lifecycle/reactions.go:20、244、1235-1255）。
  - **AI 正忙就排队，相邻的合并**：一轮进行中，新消息存库排队；轮到时把相邻的系统消息合成一次送出，人手打的各占一轮（docs/architecture.md:761-768）。
  - **送之前再看一眼**：往终端粘贴前重读会话状态，正卡在权限对话框就不送，等能干活了再送（reactions.go:1174-1189）。
  - 后台有一个仿 herdr 协议的本地接口，接收 AI 的状态上报（backend/internal/adapters/agent/fx/herdr/protocol.go:23-35）。
- **不该学的**：CI 失败的提醒不设次数上限，只要失败签名变了就再送，README 写「一直送回给工人，直到 PR 被批准」（reactions.go:244；README.md:54），没有「打回两次就停」的总上限；评审和工人不强制不同家。
- **怎么装、怎么升级**：桌面安装包（macOS、Windows、Linux），应用自己更新；原来的 npm 命令行正在废弃、改成桌面应用的启动器。

## 五、往外发东西前的防泄露（主要对应第 6 条）

orca-board 现在的做法（第 6、9、26 条）：gitleaks 加本机私人词配置，提交前、推送前各一道钩子，GitHub 上再一道；AI 往 GitHub 发工单、留言前经一个 `gh` 替身先过 gitleaks。前面四节的工具里，**没有一家在 AI 往外发东西前做检查**；下面看专门的工具。

| 工具 | 扫一段文字（标准输入） | 一行里写个标记就放行 | 默认会不会把内容发出去 | 维护 |
| :- | :- | :- | :- | :- |
| Gitleaks | 能 | `gitleaks:allow`，加参数可关 | 不会 | 只修安全问题 |
| Betterleaks | 能，还能直接抹掉 | 可换成自己的标记或全关 | v2 加 `-v` 才联网验证 | 活跃 |
| TruffleHog | 能 | `trufflehog:ignore` | **会**：默认联网验证密钥、默认自动升级 | 活跃 |
| detect-secrets | 只读第一行 | `pragma: allowlist secret` | 少数检测器默认联网验证 | 基本停更 |
| secretlint | 能 | 用配置放行 | 不会 | 活跃 |
| ggshield | 能 | 没细查 | **会**：内容发到厂商服务器 | 活跃 |

### Gitleaks（orca-board 正在用）

- **是什么**：用规则加信息熵门槛找密钥的命令行工具，能扫 git 历史、目录和标准输入。orca-board 钉在 v8.30.1。
- **仓库**：gitleaks/gitleaks。
- **维护状态**：最近发布 v8.30.1（2026-03-21），最近提交 2026-10-23（依赖升级）；约 3.2 万星。**README 2026-05-21 加了一段：「功能已完成，以后只发安全补丁，我转去做 Betterleaks」**（README.md:11-12 @ 5f6ec56）。v8.30.1 这个标签不在主分支上，维护者承认发布弄错了，导致用 pre-commit 框架自动升级时会退回 v8.30.0（https://github.com/gitleaks/gitleaks/issues/2086 ，开着）。
- **许可证**：MIT。2018 年建仓时是 GPL-3.0，2019 年改成 MIT。配套的 GitHub Action 从 v2 起要组织仓库填表领一个免费许可证才能用；orca-board 在 CI 里直接跑程序，没用这个 Action。
- **对应**：6、7。
- **值得学的做法**（源码在 gitleaks/gitleaks @ 5f6ec56）：
  - 扫一段文字用 `gitleaks stdin`（cmd/stdin.go:17-53）。
  - 「查到了」的退出码可以自己定，出错一律返回 1，两者能分开（cmd/root.go:493-499）；orca-board 已经这么做。
  - 可以把规则通过环境变量直接交给它，不落成文件（cmd/root.go:145-190）。
- **踩过的坑**：
  - **正文里密钥后面直接跟句号、逗号、右括号会漏**：221 条内置规则里有 151 条要求密钥后面紧跟引号、空白、分号或行尾（cmd/generate/config/utils/generate.go:31），工单、留言这类文字里很常见；有人报了，维护者没回（https://github.com/gitleaks/gitleaks/issues/2354 ）。
  - 以 `%` 结尾的密码查不出（https://github.com/gitleaks/gitleaks/issues/1833 ）；命令行里内联的凭据 10 种写法漏 9 种（https://github.com/gitleaks/gitleaks/issues/2388 ）。
  - **没扫也报「干净」**：`gitleaks git` 只要 git 往错误输出写了东西，就报没有泄露并返回 0（https://github.com/gitleaks/gitleaks/issues/2129 ，开着）。orca-board 的推送前钩子和 CI 用的都是 `gitleaks git`（.githooks/pre-push:16；.github/workflows/secrets.yml:22）。
  - 第一行特别长、又恰好某一块以二进制文件的开头标记开头时，后面整段跳过（https://github.com/gitleaks/gitleaks/issues/2328 ），`stdin` 也走这段代码。
- **不该学的**：
  - **一行里写个标记就放行**：命中的那一行只要含 `gitleaks:allow` 就不报（detect/detect.go:510），要加 `--ignore-gitleaks-allow` 才关得掉（cmd/root.go:85）。**orca-board 的三道检查都没加这个参数**，详见文首「跟已定的事直接碰上的几条」和第 37 号工单（https://github.com/ng-technology-llc/orca-board/issues/37 ）。
  - 不指定配置时会读当前目录的 `.gitleaks.toml`，并且总会读当前目录的 `.gitleaksignore`（cmd/stdin.go:28；cmd/root.go:90、300-320）。AI 在哪个仓库里发东西，那个仓库的文件就可能改变检查结果；orca-board 显式指定了配置，前一项不受影响，后一项对 `stdin` 的实际效果没核实。
- **怎么装、怎么升级**：brew、Docker、发布页程序；没有自动升级。

### Betterleaks（Gitleaks 的继任）

- **是什么**：Gitleaks 原作者那拨人另起的新扫描器（README.md:5 @ 6412114），由一家安全公司出资。
- **仓库**：betterleaks/betterleaks，2026-02-03 建。
- **维护状态**：活跃。稳定版 v1.10.1（2026-11-12），v2 在出候选版（v2.0.0-rc.17，2026-12-04）；约 3200 星。
- **许可证**：MIT，没换过。
- **对应**：6、7。
- **值得学的做法**：能直接把密钥换成 `[REDACTED]` 再输出，抹除模式下放行标记一律不起作用（README.md:156-167；docs/scanning.md:2195-2196）；放行标记可以换成自己的或全部关掉（docs/scanning.md:371-380）。
- **踩过的坑**：密钥后面跟标点照样漏（https://github.com/betterleaks/betterleaks/issues/380 ）；抹除模式漏掉 base64 编码的密钥（https://github.com/betterleaks/betterleaks/issues/570 ）。
- **不该学的**：**v2 里 `-v` 从「多打印信息」改成了「联网验证密钥」**，照 Gitleaks 的习惯写 `-v` 就会把查到的密钥发出去试（docs/v2_migration.md:105）；v2 不认旧的放行写法、不再自动读 `.gitleaks.toml`，换过去要重写规则（docs/v2_migration.md:183-208）。
- **怎么装、怎么升级**：brew、dnf、`go install`、Docker；v2 正式版发布前包管理器装到的仍是 v1。

### TruffleHog

- **是什么**：带 800 多个检测器的密钥扫描器，主打「把查到的密钥拿去对应服务试一下，确认还能不能用」。
- **仓库**：trufflesecurity/trufflehog。
- **维护状态**：活跃，几乎每周发版，最近 v3.100.1（2026-11-23）；约 3 万星。有收费企业版。
- **许可证**：AGPL-3.0，没换过。我推测作为独立程序调用不牵连 orca-board 的许可证，但打包分发它的程序要守 AGPL，需要懂法务的人确认。
- **对应**：6、7。
- **值得学的**：结果分三档：已验证、未验证、验证失败（README.md:422-430）。
- **不该学的**（源码在 trufflesecurity/trufflehog @ f0e8594）：
  - **默认把疑似密钥发出去验证**：AWS 密钥直接拿去调 AWS；私钥把指纹发到它自家的服务器，还拿私钥去登 GitHub 和 GitLab（pkg/detectors/privatekey/privatekey.go:225；ssh_integration.go:43-48）。要加 `--no-verification` 才关。
  - **默认自动升级，替换前不验签名**：每次运行把系统、架构、版本、时区发到它的服务器，然后自己替换程序，代码注释写着「以后再加签名检查」（pkg/updater/updater.go:39-74；main.go:434）。要加 `--no-update` 才关；想改成默认关的单子 2023 年开到现在（https://github.com/trufflesecurity/trufflehog/issues/1239 ）。
  - 通用检测器默认关，有用户拿 5 个已知密钥对比，Gitleaks 全中、它只中 3 个（https://github.com/trufflesecurity/trufflehog/issues/716 ）。
- **怎么装、怎么升级**：brew、Docker、发布页程序、安装脚本；发布包可以验签。

### detect-secrets（基本停更）

- **是什么**：Python 写的密钥扫描器，核心是「基线文件」：承认仓库里已有的旧密钥，只拦新加的；基线里只存哈希、不存明文（detect_secrets/core/potential_secret.py:70-72）。
- **仓库**：Yelp/detect-secrets。
- **维护状态**：最近一次功能提交 2025-01，最近发布 v1.5.0（2024-05）；一位仓库协作者 2026-10 回复「给它钉上棺材板，改用 Betterleaks」（https://github.com/Yelp/detect-secrets/issues/953 ），官方没表态。
- **许可证**：Apache-2.0。
- **对应**：6。
- **不该学的**：从标准输入扫时只读第一行，多行正文后面全扫不到（detect_secrets/main.py:48-52）；少数检测器默认联网验证；不加引号的值大多漏掉（https://github.com/Yelp/detect-secrets/issues/458 ）。

### secretlint（起点外新增）

- **为什么收**：和 orca-board 同属 Node 生态，规则可以写成 npm 包；还自带一条「不许出现本机家目录路径」的规则，正对私人词。
- **仓库**：secretlint/secretlint。
- **维护状态**：活跃，最近发布 v14.1.0（2026-11-22），v14 是 11 月的大版本；约 1500 星。
- **许可证**：MIT，没换过。
- **对应**：6、7。
- **值得学的做法**（源码在 secretlint/secretlint @ 1ef7689）：
  - 能扫标准输入，默认把密钥打码输出（README.md:122-149）。
  - **按本机实际值现场生成规则**：「不许出现家目录」这条规则运行时取本机的家目录、现场拼成规则（packages/@secretlint/secretlint-rule-no-homedir/src/index.ts:11-19、87），本机路径不用写进任何配置文件。
- **踩过的坑**：输出接管道时被截在 64KB（https://github.com/secretlint/secretlint/issues/1634 ，已修）；把包管理器版本号里的哈希当成私钥（https://github.com/secretlint/secretlint/issues/1560 ，已修）。
- **怎么装、怎么升级**：作为项目依赖装，随依赖升级；v13 到 v14 要看迁移指南。

### Presidio（找人名、地名这类个人信息）

- **是什么**：识别并抹除个人信息（人名、地名、电话、卡号等）的 Python 库，结合语言模型、正则和校验规则。给一张词表就能找私人词。
- **仓库**：data-privacy-stack/presidio（原 microsoft/presidio，2026 年移交社区，会跳转）。
- **维护状态**：活跃，最近发布 2.2.366（2026-10-27）；约 1.2 万星。
- **许可证**：MIT，只有版权方从微软改成了贡献者。
- **对应**：6。
- **踩过的坑**：人名识别误报多，纯数字、日志行都被认成人名，协作者回应「现成的模型就是会误报」（https://github.com/data-privacy-stack/presidio/issues/786 ）；**中文场景下，紧挨着汉字时规则的词边界不成立，全角和零宽字符会让规则漏掉**（https://github.com/data-privacy-stack/presidio/issues/2396 ）；我推测紧贴汉字写的私人词同样会漏。
- **不该学的**：要装 Python 和 spaCy，再下载语言模型；README 自己写「不保证找全」（README.MD:55）。

### ggshield（给 AI 编程助手装「调用前拦一道」的现成例子）

- **为什么收**：在「AI 往外发之前拦密钥」这件事上，查到的最像样的开源实现：一条命令给 Claude Code、Codex、Cursor 等装好钩子，在提交提示词、调用工具前、调用工具后三处扫（https://docs.gitguardian.com/ggshield-docs/integrations/ai-coding-tools/secret-scanning-for-ai-coding-tools ）。
- **仓库**：GitGuardian/ggshield。
- **维护状态**：活跃，最近发布 1.57.0（2026-11-24）；约 2000 星。
- **许可证**：MIT（命令行工具本身）。
- **对应**：6、7。
- **值得学的做法**（源码在 GitGuardian/ggshield @ 014f608）：同一个命令从标准输入读事件，自动认出是哪家 AI 发来的（ggshield/cmd/secret/scan/ai_hook.py:57-103）；**钩子自己出错时放行还是拦，是一个明确的配置项**（默认放行）（ggshield/core/config/user_config.py:57-63）。
- **不该学的**：要查的内容得先发到厂商服务器，还要有它的 API key（README.md:15）；钩子会上报本机主机名（README.md:201-208）；遇到 MCP 调用时会收集本机 AI 配置上报，其中包括 Claude 的登录邮箱（ggshield/verticals/ai/discovery.py:28-52）；Bash 只扫命令那一行，正文放在文件里就看不到（ggshield/verticals/ai/hooks.py:252-253）。

另有 SonarSource/sonarqube-cli（LGPL-3.0）方向相反：它拦的是「AI 读含密钥的文件、把密钥带给大模型」，缺依赖时直接拒绝（src/commands/hook/claude-pre-tool-use.ts:75-78 @ 10b3af2），但扫描出错照常放行（:93-95），真正干活的扫描程序单独下载、许可证没查到。社区里给 Claude Code 写拦密钥钩子的小项目不少，星数几个到几十、多数已停更，没收。

### GitHub 自带的密钥扫描和推送拦截（托管服务）

- 公开仓库免费有两样，默认开：事后提醒（secret scanning）和推送时拦（push protection）；**自定义规则要付费**，所以拦不了 orca-board 那份私人词（https://docs.github.com/en/get-started/learning-about-github/about-github-advanced-security ）。
- 推送拦截管：命令行推送、网页提交、上传文件、两个写文件的 REST 接口、GitHub 官方 MCP 服务（https://docs.github.com/en/code-security/concepts/secret-security/about-push-protection ）。**工单、留言、PR 说明只事后提醒，不拦**（https://docs.github.com/en/code-security/secret-scanning/introduction/about-secret-scanning ）。
- 唯一能在发工单前拦下的是走官方 MCP 服务那条路（https://docs.github.com/en/code-security/concepts/secret-security/push-protection-and-the-github-mcp-server ），和 ADR 0010「AI 不用 MCP」冲突；走 `gh` 或 REST 发工单，按文档看不会被拦。只认服务商的令牌格式，机器名、人名、路径完全不管。

### 三家 AI 的「调用工具前」钩子（各家官方机制）

- Claude Code、Codex、Gemini CLI 都能在 AI 调用工具前跑一个脚本否决这次调用（Claude 和 Codex 叫 PreToolUse，Gemini 叫 BeforeTool），同一套钩子也能用来报状态（https://code.claude.com/docs/en/hooks ；https://learn.chatgpt.com/docs/hooks ；gemini-cli docs/hooks/index.md:47、74-79）。
- **三家默认都是「钩子出了问题就放行」**：Claude 的钩子超时、退出码 1 都不拦，文档原话「别指望卡住的钩子当闸门，要拦就用退出码 2」；Codex 文档写「出错、超时、格式不对都可能让工具照跑，把它当护栏，不是完整的边界」，源码里有一个可选的「出错就拦」，默认是继续（codex-rs/protocol/src/hooks.rs:164-219 @ 57a86aa）；Gemini 除 0 和 2 以外的退出码只警告，输出里混进一行非 JSON 就按放行处理（docs/hooks/index.md:63-65、79），钩子的输入输出还可能进遥测。
- 钩子只看得到命令行那串字，`gh issue create --body-file x.md` 的正文要钩子自己去读文件；只在那一家 AI 里生效，三家写法各不相同。
- （我推测）`gh` 替身对所有 AI 都生效，但 AI 直接用绝对路径调真的 `gh`、或者用 `curl` 调接口，就绕过去了。ADR 0010 后果里已记下「系统权限锁死往外发」放到第 6 段定。

## 看过、没单独收的

- **Emdash**（generalaction/emdash，Apache-2.0，2026-12-05 还在发版）：桌面应用、每个 AI 一个 worktree，和 Paradev、Nimbalyst 同一类，没再单列。
- **cmux**（manaflow-ai/cmux）：基于 Ghostty 的 macOS 终端，给 AI 加竖排标签和提醒；主体 GPL-3.0，服务端目录是 BUSL-1.1（生产用要商业授权）；只有 macOS。
- **kandev**（kdlbs/kandev，AGPL-3.0，2026-01 建库、2026-12 仍在提交）：自称多家 AI 的看板、可自建、无遥测。线索来自 Vibe Kanban 用户的推荐，源码没细看，可作下一轮候选。
- **Gas City**（gastownhall/gascity，MIT）：Gas Town 的继任，本次没细看它的叫醒机制。
- **Telegram、飞书机器人一类**：靠聊天软件转发，和「自己的看板、自己的手机端」差得远。
- **只做推送的小 hook、给 Claude Code 写的拦密钥小钩子**：多是个人作品，星数几个到几十，2026 年内大多已停更。
