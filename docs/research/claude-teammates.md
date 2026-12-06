# Claude Code 的子代理、agent teams 和 Codex 多代理：能做什么、怎么设、要花多少

整理日期：2026-12-06。来源：Claude Code 官方文档（[code.claude.com/docs/en](https://code.claude.com/docs/llms.txt)）、Claude API 价格页；OpenAI Codex 官方文档（developers.openai.com/codex 现在会跳转到 [learn.chatgpt.com/docs](https://learn.chatgpt.com/llms.txt)）和开源仓库 openai/codex 的 main 分支（提交 `57a86aa`，2026-12-06）。本机 Claude Code 2.1.332、codex-cli 0.172.0 的 `--help` 和 `codex features list` 只用来对照。对应工单第 21 号。

## 一句话结论

1. **每个角色单独设模型、推理强度、工具：Claude Code 能。** 写在子代理定义文件的 `model`、`effort`、`tools`/`disallowedTools`、`permissionMode` 里；单独起的对话用 `--agent`、`--model`、`--effort`、`--permission-mode`。设不了的：单个子代理的 thinking 开关（只能跟主对话）、teammate 生成时的权限模式；另外全局的 `CLAUDE_CODE_EFFORT_LEVEL`、`CLAUDE_CODE_SUBAGENT_MODEL_FORCE` 一设，就会盖掉各角色自己的值。
2. **传话方式：** 子代理默认只把结果交回叫它的那个对话；起了名的子代理可以用 `SendMessage` 互相发消息。agent teams 给每个成员一个信箱（本机上的 JSON 文件），另有一份共享任务清单，成员之间按名字发消息。同一台机器上互相独立的对话，也能通过「跨对话传话」互发，每个对话在本机有一个信箱 socket。
3. **常驻和退出：** 子代理干完就结束，但对话记录留在磁盘上，可以按 ID 或名字接着用。teammate 干完会转为空闲，进程还在，要让它关它才退出。主对话用 `/resume` 恢复后，in-process teammate 不会跟着回来。相关的 hooks 有 `SubagentStart`、`SubagentStop`、`TeammateIdle`、`TaskCreated`、`TaskCompleted`。
4. **跨机器和云：** agent teams 只能在本机、一个对话里用。云上的做法有这几种：Claude Code 云对话（里面也能用子代理，设环境变量后能开 teams）、自托管 runner、可以用 API 或 GitHub 事件触发的云上定时任务，以及用 Agent SDK 自己部署。跨机器传话要靠 Remote Control，而且必须用 claude.ai 账号登录。
5. **限制和费用：** agent teams 是实验功能，默认关，用 `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` 打开。限制有：一个对话只能有一个团队、不能嵌套、lead 不能换人、只能在交互式对话里起（`-p` 和 SDK 都不行），分屏显示要 tmux 或 iTerm2。费用方面，token 大致随 teammate 人数线性增长，官方说 plan mode 下约是单个对话的 7 倍。按 API 价，Opus 5.5 每百万 token 输入 $4、输出 $20，Sonnet 5.5 是 $2 / $10，Haiku 5.5 是 $0.10 / $0.50。
6. **Codex：** 有子代理，默认开，可以写自定义角色文件，每个角色单独设 `model` 和 `model_reasoning_effort`。但沙箱、审批、MCP、模型提供方都跟父对话走，角色文件改不了。旧版工具（v1，默认）只能父代理给子代理发消息；新版（v2，开关 `features.multi_agent_v2` 默认关）按路径找人，整棵树都能互发。Codex 没有 agent teams 那种共享任务清单。云上有 Codex Cloud 任务。

## Claude Code 子代理

- **是什么：** 在一个对话里分出去的帮手。它有自己的一份上下文，干完只把摘要交回。它发的请求和主对话算同一份额度。（[子代理](https://code.claude.com/docs/en/sub-agents)）
- **定义放在哪：** 项目放 `.claude/agents/`，个人放用户级的 Claude 配置目录下的 `agents/`，只对这一次有效的用启动参数 `--agents '<JSON>'`，此外还有组织统一下发的和插件带的。同名时按优先级取一个。插件带的子代理不认 `hooks`、`mcpServers`、`permissionMode`。（[选范围](https://code.claude.com/docs/en/sub-agents#choose-the-subagent-scope)）
- **怎么起：** Claude 按 `description` 自动派活、对话里点名、用 @ 提到它，或者用 `claude --agent <名字>` 让整个对话就以这个角色来跑（这时角色的提示词会整个替换掉默认的系统提示）。（[显式调用](https://code.claude.com/docs/en/sub-agents#invoke-subagents-explicitly)）
- **开局能看到什么：** 自己的提示词、派活消息、CLAUDE.md（`omitClaudeMd: true` 可以去掉，要 v2.1.271 以上）、git 状态快照、预载的技能。主对话的历史它看不到。例外是 fork：fork 继承全部历史，和主对话共用缓存。（[开局加载](https://code.claude.com/docs/en/sub-agents#what-loads-at-startup)、[fork](https://code.claude.com/docs/en/sub-agents#fork-the-current-conversation)）
- **前台还是后台：** 主对话起的子代理默认在后台跑，结果在后面某一轮以「完成通知」的形式送回。在 `claude -p` 和 SDK 里，Claude 可以选择等它。（[前台/后台](https://code.claude.com/docs/en/sub-agents#run-subagents-in-foreground-or-background)）
- **嵌套和数量：** 默认最多往下套三层（`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`，设成 1 就不让套）。同时在跑的默认至少能有 20 个（`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`，要 v2.1.217 以上）。一个对话里总共起多少个不限。（[嵌套](https://code.claude.com/docs/en/sub-agents#let-subagents-spawn-their-own-subagents)、[并发上限](https://code.claude.com/docs/en/sub-agents#concurrent-subagent-limit)）
- **限定能派哪几种：** 在 `tools` 里写 `Agent(worker, researcher)`，就只能派这两种子代理，但这只对用 `claude --agent` 跑成主对话的角色有效。写在子代理自己的定义里时，括号里的名单会被忽略。（[限定可起的子代理](https://code.claude.com/docs/en/sub-agents#restrict-which-subagents-can-be-spawned)）
- **长期记忆：** 设了 `memory: user|project|local`，它就有一个跨对话保留的记忆目录。代价是会自动多出 Read、Write、Edit 三个工具。（[持久记忆](https://code.claude.com/docs/en/sub-agents#enable-persistent-memory)）

## Claude Code agent teams（teammate）

- **开关：** 实验功能，默认关。在环境变量或 settings 的 `env` 里设 `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` 打开。只有交互式对话能起 teammate；`-p` 和 Agent SDK 里不会起，起了名的子代理照旧当普通子代理跑。（[打开](https://code.claude.com/docs/en/agent-teams#enable-agent-teams)）
- **打开后的副作用：** 在交互式对话里，Claude 给子代理起名（`name` 参数）时，起出来的就是 teammate（fork 或带了 `isolation` 的调用除外），而且不会先问你。所以你没要求，也可能组成团队。（[Claude 怎么组队](https://code.claude.com/docs/en/agent-teams#how-claude-starts-agent-teams)）
- **组成：** lead 是主对话，固定不变；teammate 是各自独立的 Claude Code 实例；另有共享任务清单和信箱。（[架构](https://code.claude.com/docs/en/agent-teams#architecture)）
- **显示：** in-process 模式所有成员都在主终端里，任何终端都能用；分屏模式要 tmux，或者 iTerm2 加 `it2`。用设置项 `teammateMode`（`in-process` / `auto` / `tmux` / `iterm2`）或启动参数 `--teammate-mode` 切换。文档说明 `--teammate-mode` 不会出现在 `claude --help` 里，本机 2.1.332 核对确实没有。（[显示模式](https://code.claude.com/docs/en/agent-teams#choose-a-display-mode)）
- **复用子代理定义当角色：** `tools` 和 `model` 两种模式都生效；`disallowedTools`、`effort`、`autoCompactWindow` 只对 in-process 生效；定义的正文在 in-process 下是追加到默认提示后面，在分屏下是替换默认提示；`skills` 两种模式都不用；`mcpServers` 只对分屏生效。in-process teammate 会被自动加上 `SendMessage` 和任务工具。（[用子代理定义](https://code.claude.com/docs/en/agent-teams#use-subagent-definitions-for-teammates)）
- **权限：** 生成时不能给某个 teammate 单独设权限模式，它跟着 lead 的模式，包括 `bypassPermissions`。lead 处在 `acceptEdits`、`auto`、`bypassPermissions` 时，in-process teammate 就跟 lead 的模式走，把它切成 Manual 也不管用。teammate 的权限请求都会冒到 lead 那边由你批，别的 agent 发来的消息不能替你批。（[权限](https://code.claude.com/docs/en/agent-teams#permissions)）
- **任务清单：** 三种状态（待办、进行中、完成），可以设依赖。领任务时用文件锁防止两人抢同一个；可以由 lead 分派，也可以自己领下一个。（[分派与认领](https://code.claude.com/docs/en/agent-teams#assign-and-claim-tasks)）

## 每个角色的模型、推理强度、工具权限在哪设

| 项目 | 子代理 | teammate | 单独起的对话 |
| :- | :- | :- | :- |
| 模型 | 取第一个有值的：Agent 调用时传的 `model`（只收别名）→ 定义里的 `model` → `CLAUDE_CODE_SUBAGENT_MODEL` → 父对话的模型 | 取第一个有值的：起它的提示里点名的模型 → 定义里的 `model` → `CLAUDE_CODE_SUBAGENT_MODEL` → lead 的模型；起好以后就固定了 | `--model`；后台对话用 `claude --bg --model`，或 `claude agents --model` 统一给默认值 |
| 推理强度 | 定义里的 `effort`；Agent 调用时传的 `effort`（v2.1.292 以上）会覆盖它；`CLAUDE_CODE_EFFORT_LEVEL` 又压过这两者 | 跟 lead 同一个模型时，用 lead 的强度；in-process 会用定义里的 `effort`；分屏模式文档没说 | `--effort`、`/effort`，或 settings 里按模型存的值 |
| thinking | 没有单个子代理的设置，跟主对话 | 同左 | Opus 5.5、Sonnet 5.5、Haiku 5.5、Fable 关不掉 thinking，只能靠调 effort |
| 工具 | `tools` 白名单、`disallowedTools` 黑名单；后台跑时大部分内置工具会被拿掉 | `tools` 两种模式都管用，`disallowedTools` 只对 in-process | `--tools`、`--allowedTools`、`--disallowedTools` |
| 权限模式 | `permissionMode`；主对话在 `bypassPermissions`、`acceptEdits`、`auto` 时这个字段被忽略 | 不能单独设 | `--permission-mode` |

出处：[选模型](https://code.claude.com/docs/en/sub-agents#choose-a-model)、[teammate 的模型](https://code.claude.com/docs/en/agent-teams#specify-teammates-and-models)、[子代理的推理强度](https://code.claude.com/docs/en/sub-agents#choose-an-effort-level)、[子代理与 teammate 的强度](https://code.claude.com/docs/en/model-config#effort-level-of-subagents-and-teammates)、[子代理的 thinking](https://code.claude.com/docs/en/sub-agents#extended-thinking-in-subagents)、[关不掉 thinking 的模型](https://code.claude.com/docs/en/model-config#where-you-cant-turn-thinking-off)、[可用工具](https://code.claude.com/docs/en/sub-agents#available-tools)、[权限模式](https://code.claude.com/docs/en/sub-agents#permission-modes)、[后台对话的模型与强度](https://code.claude.com/docs/en/agent-view#set-the-model-effort-and-fast-mode)。

补充几点：

- **没单独设强度时：** 子代理依次取 `CLAUDE_CODE_EFFORT_LEVEL`、起它的那个子代理的强度、`CLAUDE_CODE_SUBAGENT_EFFORT`（要 v2.1.315 以上，对 teammate 不管用）。都没有时，和主对话同一个模型就用主对话的强度；换了模型，主对话的强度就不套用了，文档没说这时用什么，我推测是那个模型自己的默认值。（[没设 effort 时](https://code.claude.com/docs/en/sub-agents#when-a-subagent-has-no-effort-field-or-parameter)）
- **各级别和默认值：** 强度分 `low`/`medium`/`high`/`xhigh`/`max`，具体能用哪几档看模型。Opus 5.5、Sonnet 5.5、Haiku 5.5、Fable 5.2 默认都是 `medium`。（[调强度](https://code.claude.com/docs/en/model-config#adjust-effort-level)）
- **统一强制一个模型：** `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`（v2.1.257 以上）会让所有子代理、teammate 都用同一个模型，定义里的 `model` 就不起作用了。（[统一模型](https://code.claude.com/docs/en/sub-agents#run-every-subagent-on-one-model)）
- **用 SDK 时：** Agent SDK 的 `AgentDefinition` 也有 `model`、`effort`、`tools`、`disallowedTools`、`permissionMode` 这些字段。（[SDK 字段](https://code.claude.com/docs/en/agent-sdk/subagents#agentdefinition-configuration)）

## 传话和互相找到

- **子代理：** 结果交回叫它的对话。用 `SendMessage` 按 ID 或名字给它发消息，就能让它接着干。`SendMessage` 不需要开 teams，只有 `shutdown_request` 这类团队专用的结构化消息才需要。子代理如果有 `SendMessage` 工具，开局会收到一份「同伴名单」，列出 `main` 和其他起了名的 agent。这份名单只是开局时的快照，后来起的看不到。（[续上子代理](https://code.claude.com/docs/en/sub-agents#resume-subagents)、[开局加载](https://code.claude.com/docs/en/sub-agents#what-loads-at-startup)）
- **teams 的信箱：** 每个成员一个信箱文件，在 Claude 配置目录下的 `teams/<团队名>/inboxes/<名字>.json`。消息写进文件成功了才算发出，并且会自动送到。teammate 干完会自动通知 lead，通知里带着它的最终答复。消息只能一对一按名字发，要发给所有人就得每人发一条。成员名单在团队配置的 `members` 里，teammate 可以读它来找人。团队配置是运行时生成的，不能手写或事先准备；项目里放一个 `.claude/teams/teams.json` 也不会被认。（[架构](https://code.claude.com/docs/en/agent-teams#architecture)、[上下文与通信](https://code.claude.com/docs/en/agent-teams#context-and-communication)）
- **跨对话传话（同一台机器上互相独立的对话）：** 要 v2.1.224 以上，满足条件就自动开着。用 `ListAgents` 找人，用 `SendMessage` 发。同一台机器上走每个对话自己的 socket，不经过 Anthropic；发到别的机器要经 Anthropic 服务器加 Remote Control；发到云对话也经服务器。容器里外互相发不了。
  - 收件的对话如果正空闲，就会开新一轮，把它的全部上下文发一遍，按正常用量计费。收件方可以用 `crossSessionInbound` 设成 `accept` / `hold` / `refuse`。
  - 消息不能替你批权限，里面的命令也不会执行。只能发纯文本；同一台机器上单条约一百万字符封顶；收件方最多排队 50 条；有防来回刷屏的限速。
  - 「它空闲了告诉我」（`notify_when_idle`）只能由主对话订阅、只能订同一台机器上的对话，12 小时没回音就作废。
  - 出处：[跨对话传话](https://code.claude.com/docs/en/cross-session-messaging)、[送达](https://code.claude.com/docs/en/cross-session-messaging#message-delivery)、[跨机器](https://code.claude.com/docs/en/cross-session-messaging#message-sessions-on-other-machines)、[限制](https://code.claude.com/docs/en/cross-session-messaging#limitations)
- **外部程序往对话里递话：** socket 的路径和鉴权 token 通过 `CLAUDE_CODE_MESSAGING_SOCKET`、`CLAUDE_CODE_MESSAGING_TOKEN` 交给 hooks 和 Bash。文档写了鉴权首行的格式，消息本身的格式官方文档没提。另有 channels（研究预览）：用 MCP 服务器把外部事件推进一个开着的对话，前提是对话得开着。（[信箱 socket](https://code.claude.com/docs/en/cross-session-messaging#the-sessions-inbox-socket)、[channels](https://code.claude.com/docs/en/channels)）
- **程序读状态：** 官方支持的方式是 `claude agents --json --all`，能读到后台对话的状态：`working`、`blocked`、`done`、`failed`、`stopped`。底下的状态文件不算稳定接口。（[脚本读状态](https://code.claude.com/docs/en/agent-view#read-session-state-from-a-script)）

## 常驻、退出和相关 hooks

- **子代理：** 每次调用都是一个新实例。要接着上次的干，用 `SendMessage` 发给原来那个，它的历史全在。到了 `maxTurns` 上限会交回「部分结果」，之后还能续。你手动停掉的不会自动续上。子代理的对话记录单独存放，重启后只要恢复同一个主对话就还能续上，默认 30 天后清理（`cleanupPeriodDays`）。（[续上子代理](https://code.claude.com/docs/en/sub-agents#resume-subagents)）
- **teammate：**
  - 干完就转为空闲并通知 lead。空闲时进程还在，随时可以接着叫它。
  - 要关它：让 lead 发关闭请求，teammate 可以同意，也可以说明理由拒绝。关得会慢一些，因为要等它手上的请求或工具调用做完。
  - lead 正常退出时，团队配置会被删掉，任务清单还留在磁盘上。
  - 同一个对话里，给已经停了的 in-process teammate 发消息，它会被拉回来并恢复它原来的对话。但 `/resume` 和 `/rewind` 不会恢复 in-process teammate。
  - 分屏模式下，lead 退出后可能残留一个叫 `claude-swarm` 的 tmux 会话，要手动清理。
  - 出处：[关 teammate](https://code.claude.com/docs/en/agent-teams#shut-down-teammates)、[限制](https://code.claude.com/docs/en/agent-teams#limitations)、[残留 tmux](https://code.claude.com/docs/en/agent-teams#orphaned-tmux-sessions)
- **后台对话（agent view，研究预览）：** 用 `claude --bg "<任务>"` 起，可以加 `--agent`、`--name`，交给本机的一个监督进程托管。对话做完了、或在等你下一句、而且约一小时没人接上时，监督进程会把它的进程停掉；你回复或接上时再接着跑。用 `Ctrl+T` 钉住就不会被停。本机关机就全停了。管理命令有 `claude stop`、`claude respawn`、`claude rm`。（[托管方式](https://code.claude.com/docs/en/agent-view#the-supervisor-process)、[限制](https://code.claude.com/docs/en/agent-view#limitations)）
- **hooks：** 处理方式有五种：跑命令、HTTP（把事件的 JSON 用 POST 发到一个网址）、调 MCP 工具、单轮提示、子代理。跟本题相关的事件：
  - `SubagentStart`：起子代理、续子代理、in-process teammate 每处理一条新消息时都会触发。拦不住，但可以往子代理的上下文里加内容。
  - `SubagentStop`：子代理答完时触发。返回 `block` 可以让它接着干。
  - `TeammateIdle`：teammate 将要空闲时触发。用退出码 2 可以让它接着干。
  - `TaskCreated`、`TaskCompleted`：建任务、标完成时触发。用退出码 2 可以拦下。
  - Stop 和 SubagentStop 连续拦截有上限，默认 8 次（`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`）。
  - 出处：[hooks 总表](https://code.claude.com/docs/en/hooks#hook-lifecycle)、[处理方式](https://code.claude.com/docs/en/hooks#hook-handler-fields)、[TeammateIdle](https://code.claude.com/docs/en/hooks#teammateidle)、[SubagentStop](https://code.claude.com/docs/en/hooks#subagentstop)

## 跨机器和云

- **agent teams：** 团队和任务都存在本机。一个对话只有一个团队，不能跨对话共享。teammate 能不能跨机器，官方文档没提。在云对话里加环境变量 `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` 就能开。（[限制](https://code.claude.com/docs/en/agent-teams#limitations)、[云上用子代理和团队](https://code.claude.com/docs/en/claude-code-on-the-web#use-subagents-and-agent-teams)）
- **Claude Code 云对话：**
  - 用 `claude --cloud "<任务>"` 新开一个，Pro、Max、Ultra、Team 和部分 Enterprise 能用。算在订阅额度里，云机器不另收钱。
  - 只要在某台机器上登录了，就能用 `claude -p "<消息>" --cloud <id>` 往一个云对话里塞一条消息，塞完就退出。
  - 用 `--teleport` 可以把云对话拉回本地，但不能把本地对话推上云。
  - 要用 Anthropic 账号，Bedrock 这类第三方服务商不行。拉代码要 GitHub。
  - 长时间不动，云机器会被回收；重新打开后，原来在跑的子代理得重新续上。
  - 出处：[云对话](https://code.claude.com/docs/en/claude-code-on-the-web)、[从命令行追加消息](https://code.claude.com/docs/en/claude-code-on-the-web#send-follow-ups-from-the-cli)、[环境过期](https://code.claude.com/docs/en/claude-code-on-the-web#environment-expired)
- **自托管环境：** 让云对话跑在自己的机器上。公测中，只有 Team / Enterprise 能用，默认关。（[自托管](https://code.claude.com/docs/en/self-hosted-environments)）
- **云上定时任务（原名 routines，研究预览）：** 触发方式有三种：定时、API（用 HTTP POST 加 bearer token）、GitHub 事件。可以只挂 API 触发，不设定时。每个任务单独选模型和强度。有每小时次数上限，比如每个任务的立即运行加 API 触发合计 30 次/小时。（[云上定时任务](https://code.claude.com/docs/en/routines)、[用量与上限](https://code.claude.com/docs/en/routines#usage-and-limits)）
- **Projects（公测）：** 一个负责协调的对话，加若干个云上线程。线程和协调者的模型可以分开设，线程还能设强度。「最多同时开几个线程」这类话只是嘱咐，不是硬限制。（[Projects](https://code.claude.com/docs/en/claude-projects#choose-models-and-let-claude-manage-context)）
- **Agent SDK：** 把 Claude Code 当成库，部署在自己的容器里。官方列了四种做法：一次性容器、长开、空闲时休眠再从 `SessionStore` 恢复、一个容器里跑多个代理。（[部署模式](https://code.claude.com/docs/en/agent-sdk/hosting#choose-a-session-pattern)）

## 限制汇总

- **agent teams：**
  - 实验功能，默认关。
  - 一个对话只有一个团队；不能嵌套，teammate 不能再起 teammate；lead 不能换人。
  - `/resume` 和 `/rewind` 不恢复 in-process teammate。
  - 任务状态可能滞后，有人忘了标完成，会把依赖它的任务卡住。
  - in-process teammate 自己起的子代理只能在前台跑。
  - 分屏要 tmux 或 iTerm2，官方说 tmux 在部分系统上有已知问题。
  - 出处：[限制](https://code.claude.com/docs/en/agent-teams#limitations)
- **teammate 多出的工具：** teammate 会额外保留 `CronCreate`、`CronDelete`、`CronList` 三个定时工具。（[可用工具](https://code.claude.com/docs/en/sub-agents#available-tools)）
- **子代理的工具：** 子代理拿不到 `AskUserQuestion`、`ScheduleWakeup` 等工具。后台子代理的内置工具会被砍到一个固定名单，即使写进了 `tools` 也会被拿掉，而且不报错。（[可用工具](https://code.claude.com/docs/en/sub-agents#available-tools)）

## 费用

- **子代理：** 每个子代理自己发请求，和主对话算同一份额度。（[子代理](https://code.claude.com/docs/en/sub-agents)）
- **agent teams：** token 大致随活跃 teammate 的人数线性增长，plan mode 下约是普通对话的 7 倍。官方原话是「每个活跃的 teammate 会一直消耗 token，直到它退出或对话结束」。官方给的建议：teammate 用 Sonnet；团队要小，3–5 人起步；起它的提示写短；干完就关。（[teams 的 token](https://code.claude.com/docs/en/costs#agent-team-token-costs)、[管理 teams 费用](https://code.claude.com/docs/en/costs#manage-agent-team-costs)、[团队大小](https://code.claude.com/docs/en/agent-teams#choose-an-appropriate-team-size)）
- **缓存：** 子代理和 in-process teammate 不归主对话那一类缓存。即使用订阅，它们的缓存也默认只保留 5 分钟；可以用 `subagentPromptCacheTtl` 或 `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` 改成 1 小时，但 1 小时缓存的写入更贵。主对话在订阅额度内默认保留 1 小时，用 API key 时是 5 分钟。每个模型的缓存各管各的，换模型后下一次请求要把全部历史按没缓存重读一遍。（[缓存时长](https://code.claude.com/docs/en/prompt-caching#which-ttl-each-request-gets)、[子代理与缓存](https://code.claude.com/docs/en/prompt-caching#subagents-and-the-cache)、[换模型](https://code.claude.com/docs/en/prompt-caching#switching-models)）
- **被叫醒一次要花多少：** 别的对话发来的消息、对话内的定时任务（`/loop`）、后台命令的定期查看，每次都会开一轮新的，把完整上下文发一遍。（[长对话为何越来越费](https://code.claude.com/docs/en/costs#why-usage-climbs-in-a-long-session)）
- **API 价格**（每百万 token，输入 / 输出 / 读缓存）：
  - Fable 5.2：$8 / $40 / $0.20
  - Opus 5.5：$4 / $20 / $0.20
  - Sonnet 5.5：$2 / $10 / $0.10
  - Haiku 5.5（提示在 10 万 token 以内）：$0.10 / $0.50 / $0.01
  - 4.7 及更新的模型用的新分词器，同样的文字大约多出 30% 的 token。
  - 出处：[价格](https://platform.claude.com/docs/en/about-claude/pricing#model-pricing)
- **企业平均：** 官方给的企业部署平均数是每人每个活跃日约 $13，90% 的人低于 $30。（[费用](https://code.claude.com/docs/en/costs)）

## Codex 对照

- **开关和两套工具：**
  - 子代理在当前版本默认开（`agents.enabled` 默认是 true）。（[Codex 子代理](https://learn.chatgpt.com/docs/agent-configuration/subagents)）
  - 源码里有两套多代理工具：v1（开关 `multi_agent`，默认开）和 v2（开关 `multi_agent_v2`，默认关）。（[开关表](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/features/src/lib.rs#L1835-L1846)）
  - 实际用哪套，还要看模型目录里给这个模型的设定：开了 v2 就用 v2；否则用模型自带的设定；模型没有设定才回到 v1。（[选版本](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/config/mod.rs#L1865-L1902)）
- **角色：**
  - 内置三个：`default`、`worker`、`explorer`。
  - 自定义角色是一个个 TOML 文件，项目的放 `.codex/agents/`，个人的放 Codex 配置目录下的 `agents/`。每个文件必填 `name`、`description`、`developer_instructions`，选填 `model`、`model_reasoning_effort`、`model_reasoning_summary`、`model_verbosity`。
  - 也可以在 `config.toml` 里用 `[agents.<名字>]` 声明，再指向一个 `config_file`。
  - 出处：[自定义角色](https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agents)、[配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)、[源码 AgentsToml](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/config/src/config_toml.rs#L806-L854)
- **模型和推理强度：**
  - 角色文件里写了就以文件为准。没写时依次看：调用时明确传的值 → `[agents]` 里的 `default_subagent_model` / `default_subagent_reasoning_effort` → 父对话的值。
  - 选了模型却没给强度，就用这个模型的默认强度。
  - 强度可选值看模型，有 `low`/`medium`/`high`/`xhigh`/`max`/`ultra`。
  - 出处：[选模型和强度](https://learn.chatgpt.com/docs/agent-configuration/subagents#choosing-models-and-reasoning)、[`model_reasoning_effort`](https://learn.chatgpt.com/docs/config-file/config-reference)
- **工具权限：**
  - 沙箱、审批、MCP 服务器、模型提供方全都继承父对话，角色文件改不了。源码注释原话是：角色「可以缩减能力，但永远不能替换父对话的权限」。
  - 角色文件只能关掉几样能力：`shell_tool`、`apps`、`plugins`、`memories`、`request_permissions_tool`，以及单个技能。
  - 文档明说：在指令里让它别改文件，并不会变成只读沙箱。
  - 出处：[审批和沙箱](https://learn.chatgpt.com/docs/agent-configuration/subagents#approvals-and-sandbox-controls)、[源码 role.rs](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/agent/role.rs#L1-L4)、[能关的几项](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/agent/role.rs#L88-L101)
- **传话：**
  - **v1：** 工具是 `spawn_agent`、`send_input`、`resume_agent`、`wait_agent`、`close_agent`，只能父代理给子代理发。子代理默认不能再起子代理：`agents.max_depth` 默认是 1，这个设置项官方文档没写。（[工具定义](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/tools/handlers/multi_agents_spec.rs#L172-L205)、[默认深度](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/config/mod.rs#L285-L295)）
  - **v2：** 按任务路径找人，主代理是 `/root`，下面是 `/root/...`。每个 agent 都能再起子代理，也都能互发：`send_message` 发消息但不触发新一轮；`followup_task` 在对方空闲时让它开一轮；`list_agents` 列出整棵树的成员；`wait_agent` 等信箱有更新。子代理的最终答复会自动交回父代理。（[v2 工具](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/tools/handlers/multi_agents_spec.rs#L210-L340)、[v2 角色说明](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/prompts/src/model_messages/multi_agent.rs#L9-L47)）
  - **还在开发、默认关的：** `agent_message_board`（整棵树共享的讨论板）、`wake_on_agent_messages`（让 agent 发来的消息叫醒空闲的主对话）。（[开关表](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/features/src/lib.rs#L1877-L1888)）
- **常驻和退出：**
  - v1 的子代理做完后仍然「开着」，占着并发名额，要用 `close_agent` 关掉；关了还能用 `resume_agent` 叫回来。
  - v2 停下后，仍能接收消息和新任务。
  - 并发上限：文档只说「不设时由 Codex 决定」。源码默认 v1 是 6 个；v2 是 4 个线程，含主线程。
  - 主对话冷启动恢复后，子代理的身份和角色还在：源码里有测试专门验证这一点，文档没写。
  - 出处：[close/stop 定义](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/tools/handlers/multi_agents_spec.rs#L342-L400)、[v2 并发](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/config/mod.rs#L2993-L3004)、[恢复测试](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/tests/suite/multi_agent_resume.rs#L180)
- **hooks：**
  - `SubagentStart`：输出的文字会作为子代理的额外上下文，拦不住它启动。
  - `SubagentStop`：可以用 `block` 让子代理再跑一轮。
  - `SessionEnd`、`Interrupt` 对子代理不触发。
  - 没有「成员空闲」「任务完成」这类事件。
  - 出处：[Codex hooks](https://learn.chatgpt.com/docs/hooks#subagentstop)
- **从外部叫醒、跨机器、云：**
  - 叫醒已有对话：`codex exec resume <SESSION_ID>` 接着跑一个已有对话；`codex queue --thread <id> --message ... --resume` 往已有对话里塞一条，要本机后台服务或用 `--remote` 指定服务端。（[恢复非交互对话](https://learn.chatgpt.com/docs/non-interactive-mode#resume-a-non-interactive-session)、[命令行参考](https://learn.chatgpt.com/docs/cli/reference)）
  - 跨机器：`--remote ws://...` 可以连到别的机器上的 app-server。
  - Codex Cloud：每个任务一个独立工作区，电脑睡了也继续跑。`codex cloud exec` 提交任务，命令行里标的是实验功能。（[Codex Cloud](https://learn.chatgpt.com/docs/cloud)）
  - 子代理在网页版：文档说 ChatGPT Work 网页版在托管环境里跑子代理，但只能看，不能单独停或引导某一个。自定义角色文件只给本地客户端用。（[Codex 子代理](https://learn.chatgpt.com/docs/agent-configuration/subagents#managing-subagents)）
- **费用：**
  - 文档只说子代理比单个代理更费 token，没给倍数。
  - 积分价（每百万 token，输入 / 读缓存 / 输出）：GPT-6.2 Astra 200 / 10 / 1000，GPT-6.2 Sol 50 / 2.5 / 250，GPT-6 Luna 2.5 / 0.25 / 12.5。
  - 缓存写入不另收费。
  - 出处：[价格](https://learn.chatgpt.com/docs/pricing#token-rates)

| | Claude Code 子代理 | Claude Code agent teams | Codex 子代理 |
| :- | :- | :- | :- |
| 状态 | 正式 | 实验，默认关 | 正式，默认开（v2 默认关） |
| 按角色设模型和强度 | 能（`model`、`effort`） | 能，但强度只确定对 in-process 管用 | 能（`model`、`model_reasoning_effort`） |
| 按角色设工具和权限 | 工具能；权限模式有条件 | 工具能；权限模式不能 | 只能关几样能力；沙箱和审批不能 |
| 传话 | 交回父对话；起了名的可以互发 | 信箱和共享任务清单，按名字发 | v1 父发子；v2 全树按路径互发 |
| 嵌套 | 默认三层 | 不能 | v1 默认不能；v2 能 |
| 常驻 | 做完结束，可以续 | 空闲时还在，要关才退 | 做完仍开着，要关才退 |
| 起它需要 | 任何模式 | 只能交互式对话 | 交互式和 `codex exec` 都行 |

## 对 orca-board 分工的参考

只写事实和取舍，不替交办人选方案。

- **如果每个角色用不同的模型和推理强度：** Claude Code 用子代理定义或单独对话的启动参数就能做到；Codex 用角色文件也能。代价有三点：
  - 环境里不能设全局的 `CLAUDE_CODE_EFFORT_LEVEL` 或 `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`，否则各角色的设置失效。
  - 每个模型的缓存各管各的。
  - Codex 的权限做不到按角色分开。
- **如果规划、跟进、验收、审计都是「事件叫起、读档、干完就关」：** 官方现成能对上的是每次事件单独起一个对话：`claude -p --agent <角色> --model … --effort …`，或者 SDK 的一次性调用，干完进程就退出。要接着同一个角色上次的内容，就用 `--resume <对话ID>`（[接着对话](https://code.claude.com/docs/en/headless#continue-conversations)）。代价是：接着上次的，每次都要把上下文重发一遍，过了缓存时间（非主对话 5 分钟）就按全价重算；不接着、只读档，开销就是档案大小加上 CLAUDE.md 这类固定开销。
- **如果把这些角色做成「对接」的子代理：** 它们的结果会回到对接的上下文里，变成对接的 token。子代理跟着对接的进程走，进程没了它也就停了，但记录还在，可以续。
- **如果用 agent teams，让对接当 lead：** 这是实验功能，只能在交互式对话里起。teammate 不能再起 teammate，所以工人只能是 teammate 自己的前台子代理。`/resume` 后 in-process teammate 不回来；权限模式不能按角色设；按官方原话，活跃的 teammate 会一直消耗 token。
- **如果跟进要「功能做完前一直开着」：** 官方能用的三种开法和代价：
  - 当 teammate：跟着 lead 一起活、一起没。
  - 当后台对话：没人接上、空闲约一小时后进程会被停，你回复时再接着跑，本机关机就全停。
  - 不常驻：每次事件用 `--resume` 接着跑，代价同上一条。
- **如果「传话一律写下来，再由事件叫醒收件人」：** Claude Code 自带的传话（`SendMessage`、信箱、跨对话消息），都是消息直接进对方的上下文，对方空闲时直接开新一轮，本身就是叫醒。如果改由看板这一侧来决定叫不叫，官方提供的接入点有：
  - hooks：`SubagentStop`、`TeammateIdle`、`TaskCompleted`、`Stop`、`SessionEnd` 可以用 HTTP 方式把事件发给看板。
  - `claude agents --json`：程序自己读状态。
  - 往对话的 socket 递话：只限同一台机器，消息格式官方没写全。
  - 云上定时任务的 API 触发。
  - Codex 这边有 `codex exec resume` 和 `codex queue`。
- **如果「任何定时的东西都不准直接叫醒 AI」：** 官方功能里会按时叫醒 AI 的有下面这些，每次都要把完整上下文发一遍：
  - `/loop` 和 cron 工具：teammate 默认就带 cron 工具。
  - 云上定时任务的定时触发。
  - goal 的空闲检查：每个 goal 最多 3 次，`CLAUDE_CODE_GOAL_CHECKIN_MINUTES=0` 可关。
  - 部分账号的后台命令定期查看。
  - `CLAUDE_CODE_WORKER_CHECKIN_SCHEDULE`：默认关。
  - Codex v2 的 `wait_agent`：默认 30 秒超时，超时后把「没动静」的结果交回父代理（[源码默认值](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/config/mod.rs#L285-L289)）。

  出处：[长对话为何越来越费](https://code.claude.com/docs/en/costs#why-usage-climbs-in-a-long-session)、[环境变量](https://code.claude.com/docs/en/env-vars)。
- **如果某个角色（比如审计）必须只读：** Claude 子代理用 `tools` 白名单，不给 Edit、Write、Bash，就是真只读。但 `permissionMode` 在主对话处于 bypass、auto、acceptEdits 时会失效；teammate 不能按角色设权限模式。Codex 做不到按角色只读，只能关掉 `shell_tool` 这几样。
- **如果要跨机器或上云：** Claude 有云对话、自托管 runner、Agent SDK 自己部署这几条路。跨机器传话要 Remote Control 并用 claude.ai 账号登录，用 API key 或第三方服务商不行。agent teams 跨不跨机器，官方没提。

## 官方没说清、或文档和命令行对不上的地方

- **子代理起名：** 子代理文档说「在开了 agent teams 的对话里」Claude 才能给子代理起名；teams 文档的排错一节又说关掉 teams 后 Claude 仍可能起名，名字照样能当 `SendMessage` 的地址。两处说法没完全对上。
- **分屏 teammate 的推理强度：** 定义里的 `effort` 只写了 in-process 会用，分屏没说。teammate 换了模型以后用什么强度，文档也没说。
- **往信箱 socket 递话的格式：** 只写了鉴权首行，消息本身的格式没写。
- **Codex 的 `features.multi_agent`：** 配置参考写的是「stable，默认开」；本机 `codex features list`（0.172.0）和源码都标为 `deprecated`，默认开。
- **Codex 文档漏写的项：** 配置参考没写 `features.multi_agent_v2`，也没写 `agents.max_depth`，两者源码里都有；文档给的 v1 工具清单也不含 v2 的那一套。
- **Codex 的并发默认值：** 文档只说「不设由 Codex 决定」，具体数是从源码里读出来的。
- **Codex 文档地址：** developers.openai.com/codex 现在会跳转到 learn.chatgpt.com/docs，引用时用的是跳转后的地址。

## 出处清单

- Claude Code：[子代理](https://code.claude.com/docs/en/sub-agents)、[agent teams](https://code.claude.com/docs/en/agent-teams)、[几种并行方式对比](https://code.claude.com/docs/en/agents)、[跨对话传话](https://code.claude.com/docs/en/cross-session-messaging)、[agent view](https://code.claude.com/docs/en/agent-view)、[模型配置](https://code.claude.com/docs/en/model-config)、[设置项](https://code.claude.com/docs/en/settings-reference)、[环境变量](https://code.claude.com/docs/en/env-vars)、[hooks](https://code.claude.com/docs/en/hooks)、[费用](https://code.claude.com/docs/en/costs)、[缓存](https://code.claude.com/docs/en/prompt-caching)、[非交互](https://code.claude.com/docs/en/headless)、[云对话](https://code.claude.com/docs/en/claude-code-on-the-web)、[Remote Control](https://code.claude.com/docs/en/remote-control)、[自托管](https://code.claude.com/docs/en/self-hosted-environments)、[云上定时任务](https://code.claude.com/docs/en/routines)、[Projects](https://code.claude.com/docs/en/claude-projects)、[channels](https://code.claude.com/docs/en/channels)、[SDK 子代理](https://code.claude.com/docs/en/agent-sdk/subagents)、[SDK 部署](https://code.claude.com/docs/en/agent-sdk/hosting)、[API 价格](https://platform.claude.com/docs/en/about-claude/pricing)。
- Codex 文档：[子代理](https://learn.chatgpt.com/docs/agent-configuration/subagents)、[配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)、[hooks](https://learn.chatgpt.com/docs/hooks)、[非交互](https://learn.chatgpt.com/docs/non-interactive-mode)、[命令行参考](https://learn.chatgpt.com/docs/cli/reference)、[Codex Cloud](https://learn.chatgpt.com/docs/cloud)、[价格](https://learn.chatgpt.com/docs/pricing)。
- Codex 源码（提交 `57a86aa4a619b4df16421777106c529f88d16776`）：`codex-rs/features/src/lib.rs`、`codex-rs/config/src/config_toml.rs`、`codex-rs/core/src/config/mod.rs`、`codex-rs/core/src/agent/role.rs`、`codex-rs/core/src/tools/handlers/multi_agents_spec.rs`、`codex-rs/prompts/src/model_messages/multi_agent.rs`、`codex-rs/core/tests/suite/multi_agent_resume.rs`（链接见上文各条）。
