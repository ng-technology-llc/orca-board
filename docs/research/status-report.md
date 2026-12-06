# 三家 AI 怎么把状态报给 herdr-core

> 第 49 号工单的调研。只查事实、摆取舍，不定功能、不定方案（[ADR 0002](../adr/0002-new-project-orcboard-as-reference.md)）。

- 查询日期：2026-12-06。本机版本：`hc` 0.1.23、Claude Code 2.1.332、agy 1.5.25、Codex 0.172.0。
- 交办人当天定了：第一版只保证 Claude Code 和 agy 两家的状态报得准，Codex 放到第 8 段。所以 Codex 只写几条。
- 出处写法：链接都指向固定提交的具体行，或官方文档的页面加小节名。「本机实测」指在本机起临时终端 `rc-test` 做的试验，做完已结束并删除；「本机程序文件」指在已装程序里查到的字符串，不是公开源码。写着「我推测」的是推断。
- 下文把 OSC 7501 叫「状态信号」：程序往自己终端里写的一段看不见的字符，说「我在干活 / 干完了 / 卡住等人」。

---

## 要点（一页）

**1. 三家都是程序自己写状态信号，不靠钩子，也不靠谁的集成。**
- Claude Code 从 2.1.295 起自带，agy 从 1.4.0 起自带，Codex 从 0.163.0 起自带。本机三家的版本都够。
- 本机 Claude Code 的状态不是哪段配置报出来的。全局配置里唯一跟 herdr 有关的钩子是 Herdr app 装的，它只在会话开始时把会话编号报给 Herdr app，而且只在 Herdr app 的终端里才动，不写状态。
- 状态信号是一份公开的终端规范（「Program Status Protocol」，2026-09 起草，现在是 0.4 版），herdr-core 和三家照它实现，不是 herdr 专用的东西。

**2. 报不报，取决于开机时那一问。**
- Claude Code 和 agy 启动时先问终端「你认不认状态信号」，终端回了才报。hc 的终端会回答，所以在 hc 里起就自动报，orca-board 不用注入任何东西。
- Codex 不问，只要是终端就报。
- 坑在这一问上：Claude Code 只问一次、只等 2 秒，没等到这一场就再也不报，也没有「强制打开」的开关（使用者要求加开关的工单还开着）。agy 有环境变量能强制打开或关掉。

**3. 本机实测，两家在几种情况下都报对了。**两家官方都没写「哪种情况报哪个词」，下表全是实测。

| 情况 | Claude Code 报的 | agy 报的 |
| :- | :- | :- |
| 刚启动、等第一句话 | 闲着（idle） | 闲着 |
| 信任文件夹的对话框 | 卡住·要权限（blocked, permission） | 卡住·要权限 |
| 在干活 | 在干活（working），说明是当前工具在做什么 | 在干活，不带说明 |
| 等人批准命令 | 卡住·要权限，说明是命令原文 | 卡住·要权限，说明是命令原文 |
| 拒绝批准 | 闲着 | 闲着 |
| 问人问题 | 卡住·要回答（blocked, question），说明是问题和选项 | 卡住·要回答，说明是问题 |
| 一轮干完 | 干完（done） | 干完，说明是最后一句回复 |
| 程序结束 | 先自己清空 | 先报闲着；随后 herdr-core 清空 |

- 「出错」和「要登录」两家都没实测。Claude Code 程序里能看到：API 出错报「出错」，登录类问题报「卡住·要登录」。agy 有人在工单里贴过登录界面报「卡住·要登录」。

**4. 「说明」里有命令原文、问题原文，agy 还有最后一句回复。**这些字会原样进 herdr-core，看板和手机上显示前要过防泄露这一关。agy 能用环境变量设成只报状态不带说明，Claude Code 没有这个开关。

**5. 只给自己起的进程加东西、不改交办人全局配置：Claude Code 有路，agy 的钩子没有。**
- 状态本身靠原生信号就够了，用不着钩子。钩子能补的是别的事实：会话编号、对话文件在哪。
- Claude Code：`--settings` 或 `--plugin-dir` 只对这一次生效。它的钩子没有终端，写不出状态信号，只能另走一条路告诉后台。
- agy：钩子只能放全局或项目里的 `hooks.json`，官方明说 `--settings` 里的钩子不加载，也没有换配置目录的环境变量。`--settings` 本身只对这一次生效，本机实测过不会存盘。

**6. 不报状态的 AI，除了「不报状态」还有几样不靠看屏幕的事实。**
- herdr-core 自己给：当前进程名和命令行（每半秒）、终端标题、「报没报过」。
- Claude Code 另有官方的 `claude agents --json`，能列出所有会话是忙、等人还是闲。
- 对话文件的最后写入时间也能用，但官方说格式不稳定。

**7. herdr-core 跟规范有一处不一样。**规范说「干完」「出错」在程序退出后要留着，herdr-core 在程序一退出就全部清空。Claude Code 自己退出前也会先清掉。

---

## 一、状态信号是什么、谁定的

- **规范**：Superlogical 公司为自家 Rex 终端写的「Program Status Protocol (OSC 7501)」，原文写明「这是通用的终端协议，没有任何 Superlogical 专用的内容」。修订记录：0.1 版 2026-09-28，0.4 版 2026-10-10。出处：[规范页](https://www.superlogical.com/rex/docs/build/program-status)（开头的 Note、末尾 Revision history）
- **五种状态和它们活多久**（规范 States 一节）：
  - 闲着（idle）：等下一句话。
  - 在干活（working）、卡住（blocked）：程序退出或下一个 shell 提示符出现时，终端必须丢掉。
  - 干完（done）、出错（error）：程序退出、shell 提示符出现后都要留着，等人来看。
  - 规范还要求：被人打断或取消时报「闲着」。
- **卡住的三种原因**：要权限（permission）、要回答（question）、要登录（auth）。
- **开机那一问**：程序发 `OSC 7501 ; ?`，支持的终端回一个 `?`，可以顺带列出认得的状态和原因。问不问是程序自己的事，规范也允许不问就报。出处：规范 Feature detection 一节。
- **herdr-core 会回答**：它用的 Ghostty 解析代码回 `?:states=idle,working,done,blocked,error:kinds=permission,question,auth`。出处：[Ghostty program_status.zig#L86-L108](https://github.com/ghostty-org/ghostty/blob/1e5cdb865807abc990181efb8ebfa9122955cce2/src/terminal/osc/parsers/program_status.zig#L86-L108)（herdr-core 0.1.23 引用的提交）；herdr-core 自己的测试：[ghostty-vt/src/tests.rs#L218-L219](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/ghostty-vt/src/tests.rs#L218-L219)
- **herdr-core 的立场**：核心不做按品牌的集成和钩子，「某家 AI 的状态支持归那个程序自己或它的集成」。出处：[CONTRIBUTING.md#L5](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/CONTRIBUTING.md#L5)
- **herdr-core 和规范不一样的地方**：程序一结束，herdr-core 把这个终端的状态和子记录全部清空，「干完」「出错」也不留。出处：[status.rs#L129-L137](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/status.rs#L129-L137)。根 shell 回到前台时也是整条清空（Unix），见调研「herdr-core 能提供什么」第四节。
- **`hc ls` 里的 `agent` 列不是另一份事实**：报过状态就用报来的 `app`，没报过就用启动命令的程序名。出处：[cli/output.rs#L27-L30](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/cli/output.rs#L27-L30)

---

## 二、本机是谁在报

**查法**：只读查看 Claude Code 全局配置、在三家程序文件里找状态信号的字符串、看 `hc ls` 里每个终端报来的 `app`。没改任何配置。

- **Claude Code**：报来的 `app` 是 `claude-code`。程序文件里有拼状态信号的代码（固定写 `app=claude-code`，`kind` 只在卡住时带，`title`、`msg` 用 base64），也有开机那一问和「终端没回答就不报」的判断。
- **全局配置里的钩子**：和 herdr 有关的只有一个会话开始时跑的脚本，文件头写着由 Herdr app 安装、集成版本 11。它只在 Herdr app 设的环境变量都在时才动，做的事是把会话编号和对话文件路径发给 Herdr app 的 socket，不写状态信号。另外两个钩子和状态无关。
- **agy**：报来的 `app` 是 `antigravity`。本机的 `agy` 是一个包装脚本，先过一个换账号的工具再起真正的程序；状态照样能报到终端上，因为它们共用同一个终端输出。实测经过见第四节。
- **Codex**：本机没有正在跑的 Codex 终端，没实测。程序文件里有 `]7501;state=` 和「清除状态」的字符串，跟第五节的源码对得上。

### Claude Code 实测经过

在 `rc-test` 里用默认权限模式起 Claude Code（小模型），按顺序做了几件事，用 `hc events` 记下每次状态变化：

| 做了什么 | 报来的状态 | 轮次（turn） |
| :- | :- | :- |
| 刚起来，弹出「信任这个文件夹吗」 | 卡住·要权限，说明「trust this folder」 | 0 |
| 选「信任」 | 先清空，再报闲着 | 0 |
| 让它跑 `date`（只读命令，不用批） | 在干活（说明是工具描述）→ 干完 | 1 |
| 让它跑 `touch a.txt` | 在干活 → 卡住·要权限，说明「approve Bash: touch a.txt」 | 2 |
| 按 Esc 拒绝 | 闲着 | 2 |
| 让它用提问工具问一个二选一 | 在干活 → 卡住·要回答，说明是问题和两个选项 | 3 |
| 选了一个答案 | 在干活 → 干完 | 4 |
| 结束程序 | 清空 | 4 |

- 每一步从发生到事件送到，看不出延迟（同一毫秒级）。
- 轮次每离开一次「在干活」加 1，跟 herdr-core 文档说的一致。

---

## 三、Claude Code

### 原生上报

- **版本**：2.1.295 加入；2.1.326 修了三处：空闲压缩后误报「干完」、后台会话不报、信任对话框开着时没报「等你」；同版起，只在等后台命令时报「在干活」而不是「干完」。出处：[CHANGELOG#L4244](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L4244)、[#L2077-L2078](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L2077-L2078)、[#L2146](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L2146)
- **官方说法**：「Claude Code 里没有要打开的东西」；交互式会话报「在干活、等你、干完」。出处：[terminal-config](https://code.claude.com/docs/en/terminal-config) §See session status in your terminal
- **开关**：只有关，没有强制开。设 `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` 就既不问也不报。出处：同上；[env-vars](https://code.claude.com/docs/en/env-vars) §Variables。要求加「不问也报」开关的工单还开着：[anthropics/claude-code#103022](https://github.com/anthropics/claude-code/issues/103022)
- **tmux 里**：它问的是 tmux，不是外层终端，开 `allow-passthrough` 也没用。出处：terminal-config 同一节。
- **状态怎么对应**：官方文档没写。本机实测见第二节。程序文件里能看到：API 出错报「出错」、带失败原因；登录类错误在还没重新登录时报「卡住·要登录」；停下报「闲着」。这是从压缩过的程序代码里读的，以后版本可能变。

### 已知的坑（都是使用者在 GitHub 上报的，没有官方确认，都还开着）

- **开机那一问没等到，整场不报**：只问一次、等 2000 毫秒，机器忙时更容易错过。[#110826](https://github.com/anthropics/claude-code/issues/110826)（报的人用的就是 herdr-core）、[#111567](https://github.com/anthropics/claude-code/issues/111567)、[#105534](https://github.com/anthropics/claude-code/issues/105534)（hc 0.1.21 上也出现）。
- **在 tmux 里永远问不到**：[#114221](https://github.com/anthropics/claude-code/issues/114221)。
- **跟后台任务有关的错报**：「干完」和「在干活」来回报错。[#104195](https://github.com/anthropics/claude-code/issues/104195)、[#110902](https://github.com/anthropics/claude-code/issues/110902)、[#110589](https://github.com/anthropics/claude-code/issues/110589)、[#107347](https://github.com/anthropics/claude-code/issues/107347)、[#111967](https://github.com/anthropics/claude-code/issues/111967)；队友空闲了主状态还停在「在干活」：[#109722](https://github.com/anthropics/claude-code/issues/109722)。
- **`--add-dir` 的信任对话框不报卡住**：[#111941](https://github.com/anthropics/claude-code/issues/111941)。
- **交互式界面跑在后台服务的终端里，问不到真终端**（macOS，2.1.314）：设 `CLAUDE_CODE_DISABLE_AGENT_VIEW=1` 能避开。[#106247](https://github.com/anthropics/claude-code/issues/106247)。本机 Linux 上没碰到。
- **压缩上下文被 Herdr 当成一轮结束**：[#109743](https://github.com/anthropics/claude-code/issues/109743)。
- 提问时一直报「在干活」的单 [#104945](https://github.com/anthropics/claude-code/issues/104945)，Anthropic 的人在 2.1.337 上复现不了，2026-12-05 关了；本机 2.1.332 实测报的是「卡住·要回答」。

### 钩子：哪些事件能分清几种情况

所有事件都带会话编号、对话文件路径、当前目录、事件名。出处：[hooks](https://code.claude.com/docs/en/hooks) §Common input fields

| 想知道 | 事件 | 要注意的 | 最低版本 |
| :- | :- | :- | :- |
| 一轮开始 | `UserPromptSubmit` | 定时任务、别的会话发来的话也会触发；默认 30 秒超时，会挡住模型 | 1.0.54 |
| 一轮结束 | `Stop` | 被人打断时不触发；API 出错时改发 `StopFailure` | 1.0.41 |
| 出错 | `StopFailure` | 带错误类别（限流、登录失败、额度、服务器错误等）；输出被忽略 | 2.1.78 |
| 等人批准（马上） | `PermissionRequest` | 要权限前马上触发；沙箱网络请求不触发 | 2.0.45 |
| 等人批准 / 空闲 / 表单（延后） | `Notification` | 跟桌面提醒同一套计时：等批准时人约 6 秒没打字才发，每按一次键往后推；回完话约 60 秒没打字才发「空闲」 | 2.0.37 |
| 等人回答 | `PreToolUse`，只看提问工具 | 文档没说能当「等回答」用，是我推测的用法 | — |
| 退出 | `SessionEnd` | 所有退出钩子共用 1.5 秒 | 1.0.85 |

出处：hooks 页各事件小节；版本见 CHANGELOG [#L12515](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L12515)、[#L12579](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L12579)、[#L10579](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L10579)、[#L11992](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L11992)、[#L12028](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L12028)、[#L12366](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L12366)

- **钩子写不出状态信号**：钩子进程没有终端，打不开 `/dev/tty`；钩子能回给终端的字符只允许标题、提醒类几种，不含 7501。出处：hooks §Hook input and output、§Emit terminal notifications。所以钩子想报状态，只能走终端以外的路（比如调 `hc` 或别的接口）。
- **钩子拿得到启动它的终端的环境变量**，所以能知道自己在 hc 的哪个终端里（hc 给每个终端设了终端编号的环境变量）。出处：hooks §Common input fields。例外：用 `--bg` 起的后台会话，环境来自后台服务，第一个启动服务的终端的变量会串给所有后台会话：[#112399](https://github.com/anthropics/claude-code/issues/112399)（开着）。

### 只给自己起的进程注入、不改全局配置

| 办法 | 怎么起作用 | 坑 |
| :- | :- | :- |
| `--settings <文件或 JSON>` | 只管这一次，不写任何文件；优先级高于个人和项目设置，低于公司统一下发的设置 | 钩子是合并的，会跟交办人自己的钩子一起跑；个人设置里关掉了所有钩子时，能不能用它再打开，文档没直说 |
| `--plugin-dir` 或环境变量 `CLAUDE_CODE_PLUGIN_DIRS` | 当成只在这次有效的插件加载，可带钩子 | 公司设置可以禁止这个参数，启动直接报错 |
| `CLAUDE_CONFIG_DIR` | 换一整套配置目录 | 登录、信任记录、插件、MCP 全跟着换，要重新登录 |
| 项目里的 `.claude/settings.local.json` | 项目级配置 | 写进交办人的仓库；同一仓库所有会话共用一份，分不出进程 |

- 出处：[settings](https://code.claude.com/docs/en/settings) §Change a setting for one session、§Settings precedence；[settings-reference](https://code.claude.com/docs/en/settings-reference) §hooks、§disableAllHooks、§disableSideloadFlags、§What runs under allowManagedHooksOnly；[plugins/cli-reference](https://code.claude.com/docs/en/plugins/cli-reference)；[claude-directory](https://code.claude.com/docs/en/claude-directory)。
- **公司统一下发的设置能把注入的钩子全拦掉**（`allowManagedHooksOnly`、`disableAllHooks`）。交办人自己的机器上没有这种设置；给外面的人装时会碰到。
- **信任文件夹之前**，交互式会话不跑任何设置文件里的钩子；`--settings` 给的钩子会不会也被扣住，文档没说清。
- `--settings` 历史上出过两次「里面启用的插件不加载」的回归（2.1.181–2.1.214、2.1.334 修）：[CHANGELOG#L7874](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L7874)、[#L454](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L454)。

### 不靠钩子、不靠看屏幕的别的事实

- **`claude agents --json`**：官方说这是「从 Claude Code 外面读会话状态的受支持办法」。交互式会话也在里面。每条有：进程号、忙/等人/闲（`busy`/`waiting`/`idle`）、等人时在等什么（权限、输入、沙箱、对话框等）；`state` 只有后台会话才有。2.1.145 加入，`waitingFor` 2.1.162 加入。这一块标着预览，「界面可能会变」。出处：[agent-view](https://code.claude.com/docs/en/agent-view) §List sessions as JSON、§Read session state from a script；CHANGELOG [#L9077](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L9077)、[#L8748](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L8748)。本机跑过，12 个会话都列出来了，字段跟文档一致。
- **`~/.claude/sessions/` 下每个运行中的会话一个小文件**：官方只说是用来发现并发和崩溃的，会话退出就删；里面有忙/闲字段是本机看到的，文档没写，不是承诺的接口。出处：claude-directory §Cleaned up automatically。
- **对话文件**：`~/.claude/projects/` 下按会话一个文件；官方原话「格式是内部的，每个版本都会变」；钩子给的路径对应的文件是异步写的，可能落后。出处：[sessions](https://code.claude.com/docs/en/sessions)；hooks §Common input fields。
- **插件里的 `session.state` 事件**（忙/等人/闲加在等什么）：2.1.333 才加，本机 2.1.332 没有。出处：[CHANGELOG#L753](https://github.com/anthropics/claude-code/blob/2bc9f90a9b120b87be901fc32c371b59728655ce/CHANGELOG.md#L753)

---

## 四、agy（Antigravity 命令行）

出处缩写：AGCL = 官方仓库 [google-antigravity/antigravity-cli 的 CHANGELOG.md @ c639628](https://github.com/google-antigravity/antigravity-cli/blob/c639628ea965bf5bb5a2f53b11af24e8cd30e5d0/CHANGELOG.md)，和本机 `agy changelog` 的内容一致；官方文档站是 antigravity.google/docs。

### 原生上报

- **版本**：1.4.0 加入，原话：支持的终端能显示「在干活、等你、干完、失败」；先问终端支不支持，不支持的终端不受影响。1.5.10 修了「等后台子代理时误报干完」。出处：[AGCL#L705](https://github.com/google-antigravity/antigravity-cli/blob/c639628ea965bf5bb5a2f53b11af24e8cd30e5d0/CHANGELOG.md#L705)、[#L353](https://github.com/google-antigravity/antigravity-cli/blob/c639628ea965bf5bb5a2f53b11af24e8cd30e5d0/CHANGELOG.md#L353)
- **开关**（同 1.4.0 那条）：
  - `AGY_CLI_OSC7501=off` 关掉；`=on` 用在「支持但不回答那一问」的终端上，等于强制打开。
  - `AGY_CLI_OSC7501_MESSAGES=brief` 只报状态，不带说明（比如待批的命令、问题）。
- **官方文档站里没有这一项**，只在 changelog 里；也没有「哪种情况报哪个词」的表。本机实测经过：

| 做了什么 | 报来的状态 | 轮次 |
| :- | :- | :- |
| 不在信任名单的目录里起 | 卡住·要权限，说明「Trust this folder?」 | 0 |
| 用「只对这次生效」的参数标成已信任后起 | 闲着 | 0 |
| 让它跑 `echo hi`（没要批） | 在干活 → 干完，说明「好」 | 1 |
| 让它跑 `touch a.txt` | 在干活 → 卡住·要权限，说明「Approve Bash: touch a.txt」 | 2 |
| 按 Esc 取消 | 闲着 | 2 |
| 让它用提问工具问二选一 | 在干活 → 卡住·要回答，说明是问题 | 3 |
| 选了一个答案 | 在干活 → 干完，说明是回复 | 4 |
| 结束程序 | 闲着，随后 herdr-core 清空 | 5 |

- 实测怎么起的：经本机换账号工具的 `run` 起，没加「跳过权限」参数；用 `--settings` 只对这一次把权限设成「每个命令都要批」、把临时目录标成已信任。测后看了 agy 全局设置文件的修改时间，没变。
- 退出时只报「闲着」、不清空是有意的，官方协作者在 1.5.17 上确认后关单：[#1591](https://github.com/google-antigravity/antigravity-cli/issues/1591)。在 hc 里不影响，因为程序一结束 herdr-core 自己会清。

### 已知的坑（使用者报的，除注明外都开着）

- **Windows 自带的 ConPTY 下从来不报**，因为那一问的回答总是比另一个查询的回答晚到：[#2244](https://github.com/google-antigravity/antigravity-cli/issues/2244)。和 Claude Code 的 #105534 是同一类问题。
- **干完一轮后误报「卡住·要权限：Approve plan」**，能持续几个小时（1.5.9–1.5.20）：[#1765](https://github.com/google-antigravity/antigravity-cli/issues/1765)。
- **登录凭据有效时，启动那一下也会误报一次「卡住·要登录」**，随后变成闲着（1.5.24、1.5.25）：[#2227](https://github.com/google-antigravity/antigravity-cli/issues/2227)。
- **有后台定时器或进程时一直报「在干活」**（1.5.18）：[#1915](https://github.com/google-antigravity/antigravity-cli/issues/1915)；子代理还在跑就报「干完」：[#1560](https://github.com/google-antigravity/antigravity-cli/issues/1560)（1.5.10 的 changelog 说修了，单子没关）。

### 钩子

- **只有 6 个事件**：会话开始（`SessionStart`）、调用工具前后（`PreToolUse`、`PostToolUse`）、调用模型前后（`PreInvocation`、`PostInvocation`）、停下（`Stop`）。出处：[hooks](https://antigravity.google/docs/hooks) §Supported events
- **没有「等人批准」「等人回答」「出错」「退出」这几个事件**，也没有「一轮开始」。使用者要求加的单都开着：[#995](https://github.com/google-antigravity/antigravity-cli/issues/995)（等人输入）、[#1829](https://github.com/google-antigravity/antigravity-cli/issues/1829)（一轮开始、会话结束）。
- **能凑出来的**：
  - `Stop` 每轮结束都触发，带结束原因（没有工具调用了、出错、使用者取消等）、错误、后台是否也全停了。出处：hooks §Stop
  - 提问是一个工具，`PreToolUse` 能匹配到它，可以当「要问了」的信号；`PreToolUse` 在权限判断之前跑，钩子不知道后面会不会真弹批准框（#995 原话）。这两条是推断，没实测。
- **公共字段**：对话编号、工作目录、对话文件路径、模型名、最近一句话、事件名。出处：hooks §Common input fields
- 1.5.25 起，个人和项目的 `PreToolUse` 钩子出错时一律放行：[AGCL#L13](https://github.com/google-antigravity/antigravity-cli/blob/c639628ea965bf5bb5a2f53b11af24e8cd30e5d0/CHANGELOG.md#L13)。

### 只给自己起的进程注入、不改全局配置

- **钩子做不到**：
  - 钩子只从三处读：全局 `~/.gemini/config/hooks.json`、项目里的 `.agents/hooks.json`、插件自带的。出处：[hooks](https://antigravity.google/docs/hooks?tab=cli) §Managing hooks in Antigravity CLI
  - 官方原话：「钩子不放在 settings.json 里：CLI 在那里留着一个 `hooks` 键，但从来不加载它」。所以 `--settings` 传不进钩子。出处：[settings](https://antigravity.google/docs/settings?tab=cli)
  - 插件也只能装在全局或项目目录，没有「这次加载某个插件」的参数（本机 `agy --help`、`agy help plugin`）。
  - 没有换配置目录的环境变量；要求加的单开着：[#2115](https://github.com/google-antigravity/antigravity-cli/issues/2115)。
- **`--settings` 能做的**：
  - 官方说明「只对这次会话，从不保存」（本机 `agy --help`）；本机实测设了权限模式和信任目录，都生效，全局设置文件没被改。
  - 设置里的 `statusLine`、`title` 是两个脚本：agy 状态一变就跑一次，把状态的 JSON 从标准输入喂进去，字段有 `agent_state`（闲着、在干活、用工具、审阅、登录中、初始化、出错）、是否有待批的确认、子代理状态、对话编号。出处：[cli/statusline](https://antigravity.google/docs/cli/statusline)、[cli/title](https://antigravity.google/docs/cli/title)。用 `--settings` 传它们能不能生效没实测；没有「干完」，也没有专门的「等回答」；最多每 300 毫秒跑一次，`-p` 模式下不跑；**喂进去的 JSON 里有登录邮箱**。
- **写进项目的 `.agents/hooks.json`**：会写进交办人的仓库；有人报过刚信任的那一场不加载项目钩子（[#2077](https://github.com/google-antigravity/antigravity-cli/issues/2077)，协作者没复现出来）。

### 不靠钩子、不靠看屏幕的别的事实

- **`agy acp`**：走 ACP 协议，权限请求、提问、取消都是结构化消息；1.5.15 起中途接上会补发挂着的权限请求和问题。出处：[ide/extensions/acp](https://antigravity.google/docs/ide/extensions/acp)；[AGCL#L243](https://github.com/google-antigravity/antigravity-cli/blob/c639628ea965bf5bb5a2f53b11af24e8cd30e5d0/CHANGELOG.md#L243)。代价是 AI 不在终端里，人没法连上去看（见调研「有哪些开源项目值得借鉴」第三节 ACP）。
- **`-p` 加 `--output-format stream-json`**：一次跑完的模式，结果带「成功、出错、取消、等待」等状态。出处：[cli/headless](https://antigravity.google/docs/cli/headless)
- **对话文件**：钩子拿到的路径是 agy 数据目录下按对话编号放的 `transcript.jsonl`。出处：hooks §Common input fields。本次按要求没读本机任何对话文件。

### 顺带：Gemini CLI

- 不写状态信号：源码里搜不到；功能请求开着（[google-gemini/gemini-cli#29710](https://github.com/google-gemini/gemini-cli/issues/29710)），社区 PR 没合就关了（[#29918](https://github.com/google-gemini/gemini-cli/pull/29918)）。它只会改窗口标题、发桌面提醒。出处：[windowTitle.ts#L32-L80](https://github.com/google-gemini/gemini-cli/blob/8ba1fdb293b6647f5f66a0a2fe91cb590d16b6f6/packages/cli/src/utils/windowTitle.ts#L32-L80)
- 钩子能按进程注入（`GEMINI_CLI_SYSTEM_DEFAULTS_PATH` 等环境变量），但文件夹没被信任时设置里的钩子全部不注册。出处：[hookRegistry.ts#L172-L186](https://github.com/google-gemini/gemini-cli/blob/8ba1fdb293b6647f5f66a0a2fe91cb590d16b6f6/packages/core/src/hooks/hookRegistry.ts#L172-L186)
- 本机没装，第一版不涉及。

---

## 五、Codex（简写，第 8 段再细查）

- **原生上报**：0.163.0 加入（[openai/codex PR #52725](https://github.com/openai/codex/pull/52725)），0.164.0 补上「干完」「出错」和卡住的原因（PR #54114）。`app` 固定是 `codex`。出处：[terminal_program_status.rs#L283-L341](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/tui/src/terminal_program_status.rs#L283-L341)
- **不问终端，也没有开关**：只要输出是终端就报（极旧的 VTE 除外）。要求加开关的工单开着：[#58136](https://github.com/openai/codex/issues/58136)。出处：[terminal_capabilities.rs#L398-L435](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/tui/src/terminal_capabilities.rs#L398-L435)
- **对应**：执行命令、改文件、权限的审批报「卡住·要权限」；问使用者的问题报「卡住·要回答」；要登录报「卡住·要登录」；一轮正常结束报「干完」，失败报「出错」，被看过以后退回「闲着」。不带说明文字。出处：[status_surfaces.rs#L303-L329](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/tui/src/chatwidget/status_surfaces.rs#L303-L329)、[approval_overlay.rs#L127-L137](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/tui/src/bottom_pane/approval_overlay.rs#L127-L137)
- **共享后台服务的坑**（[#48500](https://github.com/openai/codex/issues/48500)，开着）：0.157 起终端界面默认连一个共享服务，钩子在服务里跑，拿到的是第一个启动服务的终端的环境变量，认终端会认错。状态信号不受影响，因为它是终端界面进程自己写的。加 `--no-daemon`、`--profile`、或大多数 `-c` 覆盖时，这个进程不连共享服务。出处：[daemon_startup.rs#L74-L137](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/tui/src/daemon_startup.rs#L74-L137)
- **结构化状态**：app-server 的会话状态有「没加载、闲着、系统错误、在跑」，在跑时分「等批准」「等回答」。出处：[v2/thread.rs#L1821-L1842](https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L1821-L1842)
- 本机没实测 Codex。

---

## 六、不报状态的 AI，看板上能用什么事实

- **herdr-core 给的**（三家通用）：
  - `reported`：这个终端里的程序报没报过状态。出处：[terminals.rs#L73-L75](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/terminals.rs#L73-L75)
  - `foreground`：当前进程的名字、命令行、目录、进程号，每 500 毫秒更新，有变化发事件。能看出「终端里现在跑的是不是 AI」，但看不出它在干活还是在等人。
  - `title`：程序自己设的终端标题。本机看到 Claude Code 会把标题设成这次任务的概括。
  - 模板的 `ready: quiet`：用「输出静了 800 毫秒」代替「第一次报状态」，只管能不能发第一句话，不会因此有状态。出处：[docs/templates.md#L51](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/templates.md#L51)
- **各家给的**：Claude Code 的 `claude agents --json`（见第三节）；agy 的 `statusLine`、`title` 脚本和 `agy acp`（见第四节）；Codex 的 app-server（见第五节）。
- **对话文件的最后写入时间**：三家都把对话写成文件，能看出「最近还在写」。官方都没承诺格式；Claude Code 明说每版会变。只看修改时间不看内容时，不受格式变化影响，但分不出「在想」和「在等人」（我推测）。
- **「该报却没报」能被看出来**：`foreground` 显示终端里跑着 AI 程序、过了一阵 `reported` 还是 false，多半是开机那一问没成（我推测；本机 agy 的 `foreground` 显示的是换账号工具的名字，要按命令行认）。这能用来提醒，不是状态本身。

---

## 七、对 orca-board 的取舍

只摆几条路的好处和代价，不推荐。

| 路 | 好处 | 代价 |
| :- | :- | :- |
| 只用原生状态信号，什么都不注入 | 不碰交办人配置；不按品牌写规则；跟 `hc wait`、`hc send` 用的是同一份事实；毫秒级 | 开机那一问错过了，Claude Code 这一场就没状态，而且没有强制开关；说明里带命令和问题原文 |
| 原生信号 + 每个进程注入钩子补事实 | 能拿到会话编号、对话文件路径，给「看对话」用；Claude Code 的出错类别比状态信号细 | agy 的钩子做不到只给一个进程加，只能写全局或项目文件；Claude Code 注入的钩子会跟交办人自己的一起跑，公司统一设置能拦掉；钩子写不出状态信号，要另走一条路 |
| 不报状态时用别的事实兜底 | 至少能显示「在跑 AI」「最近有动静」 | 分不出「在干活」和「等人」；Claude Code 以外的结构化接口要另外接 |
| 起 AI 时强制打开上报 | agy 设 `AGY_CLI_OSC7501=on` 就不怕那一问错过 | Claude Code 没有对应开关；Codex 本来就不问 |

- **跟已定的事的关系**：[ADR 0007](../adr/0007-wake-roles-by-events-only.md) 写中枢听三路事件，其中一路是「各家 AI 程序的 hooks 报上来的状态」。查下来，Claude Code 和 agy 的状态已经走另一路（herdr-core 推出的实时变化）到了；hooks 那一路如果保留，能补的是状态以外的事实（会话编号、对话文件、Claude Code 更细的出错类别），而且 agy 的钩子做不到只给一个进程加。ADR 0007 这句话要不要改，由交办人定。
- **「说明」里的原文**：Claude Code 和 agy 都会把要批的命令、问的问题放进说明里，herdr-core 原样存、原样推给订阅者。看板和手机显示这些字时属于第 6 段「防泄露」要管的出口。

---

## 没查清的地方

- 两家的「出错」「要登录」都没实测；两家「哪种情况报哪个词」都只有本机实测，官方没写。
- agy：用 `--settings` 传 `statusLine`、`title` 脚本能不能生效；钩子进程能不能拿到启动它的终端的环境变量（文档没写）。
- `--settings` 给的钩子在「信任文件夹」之前会不会被扣住；公司设置 `allowManagedHooksOnly` 是否也拦它（文档用的是「只有」，按字面应当拦）。
- 2.1.333 以后，Claude Code 的状态信号有没有被挪进可以在 `/plugin` 里关掉的内置插件（CHANGELOG 只提到进度条挪了）。
- Codex 没在本机跑过，只看了源码。
- 规范页上没写哪些终端已经实现；Ghostty 和 herdr-core 之外没查。
