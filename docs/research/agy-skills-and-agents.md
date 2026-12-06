# Google 系命令行 AI 调研：Antigravity CLI（`agy`）与 Gemini CLI

> 用途：供第 14 号工单「AI 怎么分工和分层」参考，覆盖第 20 号工单（各家怎么设计 AI 技能）和第 21 号工单（多角色、模型搭配、外部驱动与额度限制）里 Google 这一家的事实与取舍。本文只摆一手事实和客观利弊，不替交办人定功能或方案（见 [ADR 0002](../adr/0002-new-project-orcboard-as-reference.md)）。

整理日期：2026-12-06。
一手来源：
- Antigravity CLI `v1.5.25` 命令行帮助（`agy --help`、`agy help <子命令>`）、更新记录（`CHANGELOG.md`，至 `1.5.24`）、内置定制说明技能（`agy-customizations`、`run-workflow`、`conversations`）。
- Google Antigravity 官方文档（`https://antigravity.google/docs/` 及站点索引 `https://antigravity.google/llms.txt`、定价页 `https://antigravity.google/pricing`）。
- Gemini CLI 官方开源仓库 `google-gemini/gemini-cli`（提交 `8ba1fdb293b6647f5f66a0a2fe91cb590d16b6f6`）的源码与 `docs/` 文档。

---

## 一、技能与扩展机制（对应第 20 号工单）

### 1. 两家有没有技能和扩展机制？怎么分层？

两家都有完整的技能机制，而且底层采用同一个开放标准 **Agent Skills**（`https://agentskills.io`）。`agy` 在 2026 年 5 月废弃了旧版的单文件工作流（`.agents/workflows/*.md`），全面转向这套多文件技能目录包；Gemini CLI 也原生按同一套标准实现（出处：`https://antigravity.google/docs/skills`、`https://antigravity.google/docs/migration/workflows-to-skills`；`google-gemini/gemini-cli` `docs/cli/skills.md:3-14`）。

两家都把「给 AI 立规矩」和「教 AI 走流程」拆成不同层级，外加一层打包分发机制：

| 层级 | `agy`（Antigravity CLI） | `Gemini CLI`（`gemini`） | 适合放什么 |
|---|---|---|---|
| **常驻规矩（Rules / Context）** | `AGENTS.md`、`GEMINI.md`（永远生效），以及 `.agents/rules/*.md`（可设四种触发条件：永远生效 `always_on`、按文件后缀 `glob`、模型按描述自选 `model_decision`、手动点名 `manual`） | `GEMINI.md`（项目级与本机全局，永远生效；也可通过设置改文件名） | 编码红线、目录禁区、短小死规矩 |
| **按需技能（Skills）** | `skills/<技能名>/SKILL.md` 目录包 | `skills/<技能名>/SKILL.md` 目录包 | 多步操作流程、排查手册、配套脚本 |
| **打包分发（Plugins / Extensions）** | **插件（Plugin）**：目录含 `plugin.json`，一次打包技能、规则、自定义角色、钩子、MCP 工具服务；有官方市场与 `agy plugin` 命令 | **扩展（Extension）**：目录含 `gemini-extension.json`，一次打包技能、`GEMINI.md`、自定义命令（`commands/*.toml`）、子代理、钩子、MCP 服务与主题；另有 `.skill` 压缩包 | 跨项目复用或给团队整套安装 |
| **生命周期钩子（Hooks）** | `hooks.json`（支持对话启动、模型调用前后、工具执行前后、停止前六个时机，可拦截或改写工具参数与结果） | `hooks/` 配置（支持拦截工具调用前后等时机） | 用程序强守规矩、自动跑检查 |

（出处：`https://antigravity.google/docs/customization-discovery`、`https://antigravity.google/docs/rules`、`https://antigravity.google/docs/plugins`、`https://antigravity.google/docs/hooks`；`google-gemini/gemini-cli` `docs/extensions/writing-extensions.md:14-26`。）

### 2. 文件结构、查找位置与优先级

**单个技能包的文件结构**两家几乎一样：一个独立文件夹，里面必须有 `SKILL.md`（文件头写 YAML 格式的 `name` 和 `description`，正文写操作说明），旁边按需放几个可选子文件夹：
- `scripts/`：放可直接运行的脚本（Node.js、Python、Shell 等；`agy` 插件市场打包时会保留 `scripts/` 下文件的可执行权限）。
- `references/`：放平时不加载、用到时才去翻的详细参考资料（接口表、数据结构、长例子）。
- `assets/`（Gemini CLI 叫法）或 `resources/`、`examples/`（`agy` 叫法）：放最终产物要用的模板、样板文件、静态素材。

（出处：`https://antigravity.google/docs/skills`、`https://antigravity.google/docs/build-plugins`；`google-gemini/gemini-cli` `docs/cli/creating-skills.md:132-148`。）

**目录扫描深度限制**：两家默认都**只往下一层**找 `skills/<技能名>/SKILL.md`，嵌套在二级子目录里的技能（例如 `skills/db/migrate/SKILL.md`）会被直接跳过。在 `agy` 里，如果想把技能放在别的目录或更深的层级，可以在 `.agents/skills.json` 清单文件里用 `entries`、`inherits`（继承别的清单）、`include_only`、`exclude` 显式登记（不支持 `*` 通配符）；此外对于带版本号的目录 `<包名>/<版本>/SKILL.md`，`agy` 自 `1.5.21` 起只加载 `stable` 或最高版本号那一份（出处：`https://antigravity.google/docs/customization-discovery`、`CHANGELOG.md:104`；`google-gemini/gemini-cli` `packages/core/src/skills/skillLoader.ts:154-160`）。

**查找路径与同名覆盖顺序**（重名时高优先级覆盖低优先级）：

- **`agy` 的优先级（从高到低）**：
  1. CLI 专属高优目录：`~/.gemini/antigravity-cli/skills/` 与 `~/.gemini/skills/`（这两处在 CLI 里压过下面所有来源，连清单里的 `exclude` 也屏蔽不掉它们；但桌面端 Antigravity App 不读这两处）。
  2. 仓库内个人目录：若仓库根目录 `.gemini/config.json` 配了 `personal_customization_dir`（按系统登录名区分目录）。
  3. 项目目录：从当前启动目录一路向上找到仓库根目录（含 `.git` 的那一层，不往子目录找），沿途每一层的 `.agents/skills/`（兼容旧名 `.agent/`、`_agents/`、`_agent/`）及 `.agents/skills.json`。
  4. 本机全局目录：`~/.gemini/config/skills/` 及 `~/.gemini/config/skills.json`；自 `1.5.16` 起还自动扫描跨工具全局目录 `~/.agents/skills/`（重名时 `~/.gemini` 优先）。
  5. 内置技能（插件带的技能命名为 `<插件名>:<技能名>`，不会跟普通技能撞名）。
  （出处：`https://antigravity.google/docs/customization-discovery`、`CHANGELOG.md:181`。）

- **`Gemini CLI` 的优先级（从高到低）**：
  1. 项目级跨工具目录 `<项目>/.agents/skills/`，其次 `<项目>/.gemini/skills/`（**安全前提**：当前文件夹必须已通过信任检查，未信任的文件夹会直接禁用所有项目级技能）。
  2. 本机用户级跨工具目录 `~/.agents/skills/`，其次 `~/.gemini/skills/`。
  3. 已启用扩展（Extension）里打包的技能。
  4. 内置技能（如 `skill-creator`）。
  （出处：`google-gemini/gemini-cli` `docs/cli/skills.md:35-56`、`packages/core/src/skills/skillManager.ts:54-99`。）

### 3. 怎么分层加载（不撑爆上下文）与长度怎么控制

两家都用**三级渐进加载（Progressive Disclosure）**：

1. **第一级（每轮对话常驻）**：只把所有启用技能的 `name`、`description` 和文件路径放进系统提示词，正文一个字都不读。
2. **第二级（命中后才读正文）**：
   - 在 **`agy`** 里：每轮 AI 看一眼技能清单，觉得跟当前任务有关就自己调用读文件工具去读 `SKILL.md`；或者交办人在输入框敲 `/<技能名>` 斜杠命令直接点名调用（`agy` 会自动把每个技能注册成斜杠命令；如果 `SKILL.md` 头里写了 `disable-model-invocation: true`，就禁止 AI 自作主张触发，只能靠人敲 `/<技能名>` 调起）。
   - 在 **`Gemini CLI`** 里：AI 不会直接去读文件，而是调用专门的 `activate_skill` 工具；只要不是内置技能，界面会**先弹窗请人批准**（展示技能用途和整个目录的文件树），批准后才把 `SKILL.md` 正文和目录树塞进对话，同时把该技能目录加入允许读取的路径白名单（Gemini CLI 不会自动把技能变成斜杠命令，它的斜杠命令由独立的 `commands/*.toml` 定义）。
3. **第三级（附件按需查、脚本黑盒跑）**：`references/` 里的文档只有 AI 走到那一步需要查表时才读；`scripts/` 里的脚本直接当命令行工具跑，不把脚本代码塞进脑子里。

（出处：`https://antigravity.google/docs/skills`、`https://antigravity.google/docs/build-plugins`；`google-gemini/gemini-cli` `docs/cli/skills.md:15-34`、`packages/core/src/prompts/snippets.ts:314-334`、`packages/core/src/tools/activate-skill.ts:72-154`。）

**长度控制与硬上限对照**：

| 限制项 | `agy` 的硬规矩与超限后果 | `Gemini CLI` 的规矩 | 开放标准通用建议 |
|---|---|---|---|
| **单次读文件天花板** | 按需读 `SKILL.md` 时，每次最多返回 **800 行或 45 KiB（46,080 字节）**；超出要多读好几次，容易漏看下半截 | 受常规读文件工具分页限制 | `SKILL.md` 正文控制在 **500 行以内**（约 5,000 词以内） |
| **预加载正文截断线** | 直接内联加载技能正文时，YAML 头之后超过 **24 KB（24,000 字节）** 的尾部内容直接截断；`agy plugin validate` 也会报警（单条规则文件同样限 24,000 字节） | 源码未设字节截断线（整篇 `body` 注入） | 超长内容拆进 `references/` |
| **名称与描述长度** | 计入下方 20,000 tokens 总预算 | 官方校验脚本强制要求：`name` 只含小写字母、数字和连字符；`description` **必须是单行且 ≤ 1,024 字符**（运行时加载器兼容多行，但打包校验不过） | `name` ≤ 64 字符，`description` ≤ 1,024 字符（约 100 词） |
| **全局定制总预算** | 所有技能的名称、路径、`description`，与自定义子代理、工作流、MCP 工具**共用 20,000 tokens 预算**（常驻规则另有独立的 20,000 tokens 预算）。超预算时：**先踢体积最大的条目**，被踢的技能降级为「只留名字、删掉描述」；且优先淘汰本机全局项（`~/.gemini`），保住项目内项（`1.5.24`） | 源码无自动淘汰预算池，所有启用技能的元数据全部拼进系统提示词 | `description` 写精炼，防被踢出或挤占上下文 |

（出处：`https://antigravity.google/docs/skills#size-limits-and-token-budgets`、`https://antigravity.google/docs/rules#size-limits-and-token-budgets`、`CHANGELOG.md:14`；`google-gemini/gemini-cli` `docs/cli/skills-best-practices.md:19-30`、`packages/core/src/skills/builtin/skill-creator/scripts/validate_skill.cjs:60-73`。）

### 4. 说明文字与脚本怎么分工、官方写法建议与反面例子

综合两家官方最佳实践、内置「技能生成器」及后台提炼代理的规范，核心经验高度一致：

- **说明文字与脚本的分工**：
  - `SKILL.md` 只写流程步骤、分支判断（遇到 A 走哪条路、遇到 B 走哪条路）和这个项目独有的坑。
  - 凡是每次都要重写一遍的代码、或者容错率低、顺序一步不能错的确定性动作，一律抽成 `scripts/` 里的脚本，当**黑盒**用：`agy` 官方建议在说明里让 AI 先跑脚本的 `--help` 看用法，别去读脚本源码；Gemini CLI 的 `skill-creator` 要求脚本输出必须「对模型友好」——屏蔽冗长的报错堆栈，只打简短清楚的成功/失败结论，输出长了要自己截断或分页（比如只打前 50 行），别把几千行日志吐回对话里。
  - 资料不能两头放：详细表结构、接口文档放在 `references/` 里，从 `SKILL.md` **一层直链过去**并写明「什么情况下去读哪个文件」，严禁参考文件套参考文件（多层跳转 AI 容易漏）；超过 100 行的参考文件开头要放目录，超过 1 万词的要在 `SKILL.md` 里给出搜索关键词。
- **按任务脆弱度定「自由度」**（Gemini CLI 官方分法）：
  - 路很宽、有好几种合理做法的活（如代码评审）：给纯文字原则（高自由度）。
  - 有推荐套路但允许微调的活：给带参数的脚本或样板（中自由度）。
  - 走错一步就出事的脆弱操作（如数据库迁移、发版检查）：给固定少参脚本，锁死步骤（低自由度）。
- **触发描述与「反向触发器（Negative Triggers）」**：
  - 所有「什么时候该用这个技能」必须全写在文件头的 `description` 里——写在正文里没用，因为没触发前 AI 根本看不见正文。
  - `agy` 官方特别提醒：技能一多，词撞上了就会乱触发；要在 `description` 末尾加一句简短的**反向触发器**，点明长得很像但归别的技能管的事，并直接写出替代技能的名字，例如：「不要用于日常只读查询或造测试数据（那些请改用 `database-query` 技能）」。
- **两家的「技能生成器 / 自动沉淀」机制**：
  - **`agy` 的 `/learn` 命令**：在对话里纠正过 AI 或好不容易跑通一套流程后敲 `/learn`，AI 会回头检查刚才的曲折过程，自己判断这条经验是「死规矩（存成 Rule）」还是「多步做法（存成 Skill）」，优先修改已有的旧规则/旧技能而不是另起新文件造成重复，并且**绝不直接改文件**，必须先生成一份提案（`learning_proposal.md`）给交办人过目点头后才落盘。
  - **`Gemini CLI` 的 `skill-creator` 与后台提炼代理 `confucius`**：内置 `skill-creator` 提供初始化（`init_skill.cjs`）、校验（`validate_skill.cjs`）、打包（`package_skill.cjs`）全套脚本；同时源码里有一个用轻量 Flash 模型跑的后台提炼代理 `SkillExtractionAgent`（内部代号 `confucius`），专门扫历史对话提炼技能，立了极严的**五道门槛**：① 聪明 AI 本来就会的常识不建；② 已有技能盖住的不建；③ 写不出具体步骤（只会喊「注意安全」这种空话）的不建；④ 没跨多次对话重复出现、也不是仓库固定日常流程的不建；⑤ 绑在某一次故障、某张工单号、某个分支名、某天日期上的事绝不建。默认宁可一个不建，每次最多提炼 0 到 2 个，且必须包含触发条件、步骤和至少一条防坑或验收方法。
- **官方点名的反面例子（不要这么写）**：
  1. 做一个什么都管的「大杂烩技能」（触发不准，一加载就占一大块上下文）。
  2. 在技能里教 AI 怎么用 Git、怎么写常规测试这类模型自带的通用本事。
  3. 在技能文件夹里放 `README.md`、`CHANGELOG.md`、`INSTALLATION_GUIDE.md`、`QUICK_REFERENCE.md` 这类给人看的说明文档（`skill-creator` 明令禁止，只会添乱）。
  4. 把某次修 bug 的临时经过原样存成技能，或者没跑过一遍就凭空编一套步骤。

（出处：`https://antigravity.google/docs/skills#best-practices`、`https://antigravity.google/docs/commands/learn`、`https://antigravity.google/docs/learn/prompting`；`google-gemini/gemini-cli` `docs/cli/skills-best-practices.md:6-68`、`packages/core/src/skills/builtin/skill-creator/SKILL.md:30-289, 418-440`、`packages/core/src/agents/skill-extraction-agent.ts:178-246, 317-329`。）

### 5. 怎么测试和评估技能

- **静态格式与配置检查（不调大模型、零成本、可进 CI）**：
  - `agy` 提供 `agy plugin validate [--strict] [--json] <目标>`（目标可以是本地目录、`.zip`、GitHub 仓库链接或市场清单）：用跟运行时完全一样的加载器扫一遍，检查 `plugin.json`、`SKILL.md` 的名字与文件夹名是否一致、正文是否超过 24 KB、`hooks.json` 里的脚本路径存不存在、有没有放错位置被忽略的文件；加 `--json` 可输出机器可读结果供 CI 拦截。
  - `Gemini CLI` 提供 `validate_skill.cjs`（检查 `SKILL.md` 是否存在、YAML 头格式、`name` 是否小写连字符、`description` 是否单行且 ≤ 1,024 字符、所有文件里有没有没写完的 `TODO:`）以及 `gemini extensions validate <目录>`。
- **真实行为评估（Evals）**：
  - 两家的命令行工具里，**都没有**类似 `agy skill test` 或 `gemini skills test` 这种专门测单个技能的内置子命令（此处官方无独立技能测试命令，属实查证）。
  - **在 `agy` 生态里**：官方做法是用 Antigravity Python SDK 的 `.eval()` 评估模式（自动开高推理强度、放行工具策略、配高容错重试），跑完后直接查对话历史里的实际工具调用列表（`tool_calls`）、失败步数（`failed_steps`）和主会话及各子代理分别消耗的 token 数（`trajectory_usages`）；或者在脚本里用 `agy -p --output-format stream-json` 抓取 `step_update` 事件流里的工具调用做断言。
  - **在 `Gemini CLI` 仓库里**：官方自身用一套叫 **EDK（Eval Development Kit）** 的行为评估框架（`evals/*.eval.ts`），核心规矩值得参考：**绝不拿模型回复的原话做字符串比对**（模型每次措辞不同，一比就脆），**只断言行为**——它有没有调对工具、参数对不对、有没有乱跑危险命令；新写的评测用例一开始只能标「通常通过（`USUALLY_PASSES`）」，本地至少连跑 3 次不抖动，观察稳定后才升为「必须通过（`ALWAYS_PASSES`）」。

（出处：`agy plugin validate --help`、`https://antigravity.google/docs/build-plugins#validating-and-publishing-plugins`、`https://antigravity.google/docs/sdk/observability#evaluations-and-benchmarks`；`google-gemini/gemini-cli` `docs/behavioral-evals.md:9-154`、`packages/core/src/skills/builtin/skill-creator/scripts/validate_skill.cjs:15-90`。）

### 6. 能不能读 Claude 格式的技能（`SKILL.md`）？怎么跨家通用？

**能读**。Claude Code、`agy`、Gemini CLI 三家的技能底子都是 `SKILL.md`（YAML 头 + Markdown 正文 + 同目录脚本和参考文件），但跨家混用时有两条路和四个具体差异要注意：

1. **直接共用同一份技能目录（零转换）**：
   - 把技能放在项目根目录下的 **`.agents/skills/<技能名>/SKILL.md`**（或本机全局 `~/.agents/skills/<技能名>/SKILL.md`），`agy` 和 Gemini CLI 都能直接认出来。
   - **四个必踩的坑**：
     - **默认不扫 `.claude/skills/`**：两家都不会自己去读项目里的 `.claude/skills/` 文件夹。如果不想复制两份文件，可以在目录间建软链接，或者在 `agy` 的 `.agents/skills.json` 里加一条指向 `.claude/skills` 的路径登记。
     - **文件头字段不能省**：两家都要求 `SKILL.md` 开头必须同时写明 `name` 和 `description`（Claude 里有时省略其中一个也能跑，但 Gemini CLI 的加载器缺任何一个都会直接跳过该技能；若还要过 Gemini CLI 的打包校验脚本，`description` 还不能换行）。
     - **各家私货字段互不认**：Claude `SKILL.md` 头里如果写了 `allowed-tools`、`context: fork`、`model` 等扩展字段，Gemini CLI 加载时会静默忽略只取 `name` 和 `description`，`agy plugin validate` 则会报「字段被忽略」的警告。
     - **正文里别点死工具名**：Claude 里叫 `Bash`、`Read`、`Grep` 的工具，在 `agy` 里叫 `run_command`、`read_file`，在 Gemini CLI 里叫 `run_shell_command`、`read_file`、`grep_search`。跨家通用的技能正文应直接写「运行某某命令」「读取某某文件」，不要硬写某一家内部的工具标识符。
2. **用 `agy` 自带的迁移工具一键导入 Claude 配置**：
   - 在桌面端 Antigravity App 里跑内置 `/migrate-agent-settings` 技能，可以把 `~/.claude/skills/*/SKILL.md`（连带 `scripts/` 和 `references/` 一起拷过去，并**自动补齐缺失的 `name` 和 `description`**）、`~/.claude/commands/*.md`（转成技能，把 `$ARGUMENTS`、`$1` 改写成自然语言说明）、`~/.claude/agents/*.md`（转成子代理并自动映射工具名，但会丢掉原 `model` 和 `color` 设置）以及 `~/.claude/CLAUDE.md`（不超过 24 KB 时转成常驻规则）统一打包导入成一个独立插件，不碰 `~/.claude/` 原文件，随时可关停。
   - 对于装在 `~/.claude/plugins/` 里的 Claude 插件，命令行跑 `agy plugin import claude`（或 `agy plugin import <插件目录>`）会自动转换插件清单、技能、命令、`.mcp.json` 和受支持的钩子。
   - **Gemini CLI** 目前源码里只有迁移 `.claude/settings.json` 钩子的命令（`handleMigrateFromClaude`），没有一键导入 Claude 技能包或插件包的命令。

（出处：`https://antigravity.google/docs/migration/claude-code`、`https://antigravity.google/docs/build-plugins#warnings-in-multi-tool-repositories`、`agy help plugin`；`google-gemini/gemini-cli` `packages/core/src/skills/skillLoader.ts:42-62, 191-218`、`packages/cli/src/commands/hooks/migrate.test.ts:20-80`。）

---

## 二、多角色、模型搭配与外部程序驱动（对应第 21 号工单）

### 1. `agy` 的 Orchestrator（Carbon 规划 + Hydrogen 执行）是怎么工作的？

`agy` 里的 **Orchestrator** 不是开两个独立子代理，也不是事先看一眼题目难易就整题丢给某一个模型的简单分流器，而是**在同一个对话、同一轮回复里，让「规划模型」和「执行模型」自动来回交接控制权**（出处：`https://antigravity.google/docs/models#orchestrator`）：

1. **规划模型先探路写计划（只读）**：交办人每发一条消息，先由脑子最好使的规划模型（Planner）上场，只读浏览代码、搞清上下文、写出一份具体的实施步骤，同时立下「遇到什么异常必须停下来重做计划」的条件。如果交办人只是问个问题、让解释或评审代码、根本不用改文件，规划模型直接作答收工；如果是方向已定的小追问，写个简短计划立刻交棒。
2. **执行模型接棒干活**：计划一出，控制权自动交给手脚快、消耗低的执行模型（Executor，默认是 `Gemini 4 Hydrogen`）去搜代码、改文件、跑编译和跑测试，并对照计划自查。
3. **卡壳自动退回重规划**：执行模型干活中途一旦碰壁——比如同一个验证步骤连败两次、接口表现跟预期对不上、或者撞上计划里没定死的设计分岔口——它会立刻停手把控制权交回规划模型；规划模型检查当前现场、修补计划，再交回执行模型接着干。
4. **长任务与插话复核**：任务较长时，或者执行模型正干着活交办人又发了新消息，执行模型会把已完成进度报给规划模型，由规划模型核对后决定收尾、继续还是改计划。

**不同账号下的可调范围不一样**：
- **企业版（Gemini Enterprise）及 Google Cloud ADC 认证**：`Orchestrator`（命令参数 `--model gemini-pro-orchestrator`）**固定锁死**为 `Gemini 4 Carbon (High)` 做规划 + `Gemini 4 Hydrogen (High)` 做执行，不让换别的模型搭档，也不让改推理强度。
- **个人付费版（Google AI Pro / Google AI Ultra，`agy v1.5.14+`）**：可以在 `/model` 菜单的 `Orchestrator` 行按 `Tab` 键，分别挑选规划模型（可选 `Gemini 4 Neon` 默认、`Gemini 4 Carbon`、`Claude Opus 5.5`）、执行模型（可选 `Gemini 4 Hydrogen` 默认、`Gemini 4 Neon`、`Claude Sonnet 5.5`），以及**两边各自的推理强度**（默认都设在 `high`；如果两边选了同一个模型且同一个强度，`1.5.17+` 会自动简化成直接跑单模型，不走交接；如果是同一个模型但配了「高强度规划 + 低强度执行」，照常交接）。

**对比 `Gemini CLI`**：没有这种同一轮内两模型来回交棒的 Orchestrator。它的默认 `Auto` 模式（`Auto (Gemini 3)` 或 `Auto (Gemini 2.5)`，也支持配本地 Gemma 小模型做路由判断）只是**每次发话前做一次难易分流**：简单问题派给 Flash，复杂问题派给 Pro；遇到 Pro 当天额度用完或服务器繁忙时，再弹窗问要不要降级到次一级模型（出处：`google-gemini/gemini-cli` `docs/get-started/gemini-3.md:38-81`、`docs/cli/model-routing.md:8-42`）。

### 2. 两家的多角色分工体系对比

`agy` 内置了五种不同重量的多代理机制，而 `Gemini CLI` 走的是「本地工具化子代理 + A2A 远程子代理」路线：

| 机制 | 归属 | 怎么组织和干活 | 验收机制 | 适用套餐 |
|---|---|---|---|---|
| **后台子代理（Subagents）** | `agy` | 主代理调 `invoke_subagent` 在后台拉起独立对话（内置 `self`、`research`、`browser`、`image-generator`，支持 `.agents/agents/*.md` 自定义或运行时临时定义），不带父对话历史包袱；目录可选共用（`inherit`）、独立 Git 分支工作树（`branch`）或共享底层仓库的副本（`share`）；最多允许**嵌套 10 层** | 父代理自己看子代理交回的结果 | 全部套餐 |
| **动态工作流（`/run-workflow`）** | `agy` | 主代理写一段 Python 脚本，在独立 Python 进程里用 `parallel()` 并行扇出或 `pipeline()` 串行调度一批代理（每个代理按指定 JSON 格式交回结果；支持让同一个评审代理跨多轮复查修复结果） | 脚本按 JSON 结构校验输出，或编排专门的复查轮次 | 全部套餐 |
| **Swarm（`/swarm`，预览版）** | `agy` | 当前对话变成只管派活不写代码的协调员（Coordinator），拉起具名工人（如 `@parser`），每 2–4 个工人配一个 `@verifier` 验收员，另配一个平时休眠的防卡死监控员 `@monitor`；全员在一块**公共留言板**上用 `@名字` 沟通 | `@verifier` 独立看改动 diff、跑测试，有问题直接在板上 `@` 原工人返工 | 全部套餐（企业版受管理员开关控制） |
| **Boost（`/boost`）** | `agy` | 专治高难度单点硬骨头（并发死锁、复杂算法）：主控派给协调器 → 首轮工人实现并跑测试 → 后续改进工人专门挑刺找漏洞并修补 → 主控最后独立抽检 | 多轮对抗挑刺 + 主控核对测试记录 | 仅付费套餐 |
| **Teamwork（`/teamwork`）** | `agy` | 专跑跨小时到跨天的大工程：第一阶段先向交办人提问对齐目标与验收标准（可选开发/演示/基准三种防作弊严格度）；批准后在独立目录 `~/teamwork_projects/<项目名>` 里由总管 `Sentinel` 和按里程碑轮换换血（防上下文老化）的 `Project Orchestrator` 指挥只读探索员和独占文件所有权的工人 | 每过一个里程碑要闯四道独立关口：代码评审 `Critic`、写极端用例压测的 `Challenger`、查真实命令输出防假造测试的 `Auditor`、终审 `Success Auditor` | 仅付费套餐 |
| **本地子代理 + A2A 远程子代理** | `Gemini CLI` | 本地子代理（内置 `codebase_investigator`、`generalist`、`cli_help`、`browser_agent`，自定义放 `.gemini/agents/*.md`）作为工具同步调用，跑完返回结论；**严禁嵌套**（子代理看不见也调不了别的子代理）。另支持 `kind: remote` 通过 Agent-to-Agent（A2A）协议调用远端服务上的代理 | 父代理接收返回文本，无内置独立验收角色 | 全部方式（视觉浏览器代理需 API Key 或 Vertex） |

（出处：`https://antigravity.google/docs/subagents`、`https://antigravity.google/docs/dynamic-workflows`、`https://antigravity.google/docs/swarm`、`https://antigravity.google/docs/boost`、`https://antigravity.google/docs/teamwork`；`google-gemini/gemini-cli` `docs/core/subagents.md:8-115, 313-395`、`docs/core/remote-agents.md:1-45`。）

### 3. 能不能给每个角色指定不同的模型、推理强度和工具权限？

**关键区别在于：这个角色是「外部拉起的独立 CLI 进程」，还是「AI 自己在内部派生的子代理」**。

| 控制维度 | 外部程序直接起 `agy` 进程 | `agy` 内部子代理（`.md` / `invoke_subagent` / 工作流） | `agy` 的 `/swarm` 工人 | `Gemini CLI`（顶层进程与内部子代理） |
|---|---|---|---|---|
| **指定具体模型** | **能**。`--model <模型标识>` 可精确指定任意可用模型（如 `gemini-4-carbon-high`、`gemini-4-neon-xhigh`、`gemini-4-hydrogen-low`、`claude-opus-5-5-high`、`gemini-pro-orchestrator`） | **只能选粗档位**。YAML 的 `model` 和调用参数只收四档：`inherit`（继承父代理）、`flash_lite`、`flash`、`pro`，不能点名写死 Carbon 还是 Claude（仅 Python SDK 的 `SubagentConfig` 可传具体模型名字符串） | **能**。可在提示词里要求协调员把某个工人（如 `@verifier`）钉在账号可选列表里的任意具体模型上，还支持工人等待中途换模型且不断上下文 | **能**。顶层用 `--model`；子代理在 `.gemini/agents/*.md` 的 `model:` 字段或 `settings.json` 的 `agents.overrides` 里可直接写具体模型名 |
| **指定推理强度** | **能**。`--effort` 支持五档：`low`、`medium`、`high`、`xhigh`（Neon/Hydrogen 支持）、`max`（Claude 5.5 等支持） | **不能单独设**。子代理定义里没有推理强度字段 | 靠选带强度档位的具体模型标识实现 | 顶层无 `--effort` 命令行参数，但可在 `settings.json` 的 `modelConfigs.overrides` 里按 `"overrideScope": "<子代理名>"` 精确给某个角色设 `thinkingBudget`（思考 token 预算）和 `temperature` |
| **限制工具与命令权限** | `--agent <角色名>`、`--mode`（`default` / `accept-edits` / `auto` / `plan`）、`--sandbox`、`--settings` 传权限白名单 | `.md` 头里用 `tools:` 列允许的工具白名单（不给写文件和命令工具就成了只读审查员；注意官方文档提示当前版本若拼错工具名可能导致子代理卡死），`commandExecutionPolicy` 控沙箱策略 | 协调员可建只读调查员或读写工人，权限规则继承主会话 | `.md` 头里用 `tools:` 列白名单（支持 `*`、`mcp_*` 通配符）和专属 `mcpServers`；还可在 `~/.gemini/policies/*.toml` 里写 `subagent = "角色名"` 单独给某个子代理放行或封禁特定命令 |

（出处：`https://antigravity.google/docs/cli/headless#select-a-model-effort-or-agent`、`https://antigravity.google/docs/cli/commands/effort`、`https://antigravity.google/docs/build-plugins#subagents`、`https://antigravity.google/docs/subagents`、`https://antigravity.google/docs/swarm#worker-models-and-workspaces`、`https://antigravity.google/docs/sdk/subagents`；`google-gemini/gemini-cli` `docs/core/subagents.md:360-466`、`docs/cli/generation-settings.md:70-93, 172-193`。）

### 4. 角色之间怎么传话、怎么常驻与唤醒、能不能跨机器或上云跑？

- **怎么找到彼此与传话**：
  - **`agy` 普通子代理**：每次拉起子代理都会拿到一个唯一的对话 ID（`conversationId`）。父代理、子代理、以及知道对方 ID 的同级代理之间，随时调 `send_message` 工具按 ID 点对点发消息，还可以直接读彼此的 `.jsonl` 对话文件做核查；人在 CLI 里也能敲 `@子代理名` 绕过父代理直接给某个子代理下指令。
  - **`agy` 的 `/swarm`**：禁止私聊，所有分工简报、提问、改动摘要、测试结果一律发到公共留言板上，用 `@名字`、`@组名` 或 `@all` 点名，整支队伍的来往记录按时间排在一处。
  - **`Gemini CLI`**：本地子代理只是一次工具调用，跑完把最终结果返回给主代理就结束了，没有子代理之间横向传话或后续再塞一句话进去的通道。
- **怎么常驻、休眠与唤醒（天然事件驱动、零轮询）**：
  - `agy` 的子代理干完当前任务向父代理汇报后，自动进入 `Idle`（空闲休眠）状态；`/swarm` 里没事干的工人和协调员进入 `waiting`（等待）状态。
  - **关键事实**：处于 `Idle` 或 `waiting` 状态的代理**完全不消耗任何 token**，同时完整保留之前的上下文；一旦有别的代理给它发消息、在留言板上 `@` 它、或者后台命令结束，系统会**按事件自动叫醒它**接着干活，官方明确规定不需要也不应该轮询。只有执行 `kill`（永久销毁）才会清掉它的临时工作树并彻底退出。
  - 注意 `/swarm` 的一个边界：如果某个工人把账号额度用光了，它会停下报错并保持暂停；**就算等几个小时额度刷新了，它也不会自己醒来**，必须靠留言板上有新帖子、给它换模型或人发消息才会重新动起来。
- **怎么在不同机器或云上跑**：
  - **`agy` 有三种远程方式**：① **Remote Agents**（`agy --remote-agent` 或网页端 `antigravity.google.com`，仅限个人版 Google AI Pro / Ultra）：整个对话和工具跑在 Google 托管的隔离云环境里，本地电脑合盖关机也能继续跑定时任务和 `/swarm`（但目前 `--remote-agent` **还不支持 `-p` 无头打印模式**，也不支持自带 API Key）；② **Remote Control**（`agy remote-control start`）：把自己的服务器注册成宿主，从手机或电脑浏览器远程看和管服务器上的本地对话；③ **SSH 直连**。不过，`agy` 同一个对话派出去的子代理和 `/swarm` 工人都在同一台宿主（或同一个云环境）里跑，不支持把一个会话下的不同子代理分派到多台不同机器上。
  - **`Gemini CLI`**：通过 **A2A（Agent2Agent）远程子代理**支持跨机器和跨云——只要远端机器或 Cloud Run / Vertex 上跑着符合 A2A 标准的服务，本地配好 `agent_card_url` 和认证（支持 API Key、Bearer/Basic、Google Cloud ADC、OAuth 2.0），主代理就能把活派到远端机器上跑。

（出处：`https://antigravity.google/docs/subagents#subagent-lifecycle-and-states`、`https://antigravity.google/docs/swarm#how-it-works`、`https://antigravity.google/docs/remote-agents`；`google-gemini/gemini-cli` `docs/core/remote-agents.md:27-44, 164-197`、`packages/core/src/agents/local-subagent-protocol.ts:112-163`。）

### 5. 非交互模式（`agy -p`、`stream-json`、ACP）能不能被外部程序当工人来驱动？

**完全可以**。`agy` 对外部程序驱动支持得非常完整，一共有三条成熟命令行通道（外加一套 Python SDK），而 `Gemini CLI` 有两条命令行通道（外加一套 TypeScript SDK）：

| 驱动通道 | 怎么跑 | 外部程序能拿到什么 | 优缺点与踩坑点 |
|---|---|---|---|
| **1. 单轮无头打印模式**<br>`agy -p "..."`<br>`gemini -p "..."` | 跑完一轮提示词就退出；下次带 `agy -p "..." --conversation <ID>`（或 `gemini -r <ID> -p "..."`）接上原对话继续跑 | `--output-format` 支持 `text`、`json`（单条汇总 JSON）、`stream-json`（逐行实时事件流）；`agy` 还支持 `--json-schema` 强制把最终回复锁死在指定 JSON 结构里（放在 `structured_output` 字段） | **最简单稳妥**，每次一进程，挂了重起干净；缺点是每轮都要重新启动一次 CLI 进程，有冷启动延迟。 |
| **2. 常驻双向流管道**<br>`agy --input-format stream-json --output-format stream-json`<br>（**仅 `agy` 有，`Gemini CLI` 没有**） | **进程长开不退**。外部程序握住标准输入输出管道：往 `stdin` 一行行写 JSON 发新任务，从 `stdout` 逐行读实时事件，每轮以一条 `result` 事件收尾；关掉 `stdin` 才退出 | 开局一条 `init`（含可用工具与权限模式），中间实时吐 `step_update`（含增量回复文字 `text_delta`、每次调工具的名称/参数/输出结果 `tool_info`、派生的子代理信息 `subagent_info`、单步耗时与 token），每轮结束吐 `result`（含累计轮数和输入/输出/思考/缓存命中 token 明细） | **最适合外部后台常驻驱动工人**：免掉反复启进程的开销，且后续轮次直接命中上下文缓存（官方实测第二轮三万多输入 token 直接走缓存读取）。<br>**三个限制**：① 输入只收纯文本（不收图片块）；② 流里不能发 `/model`、`/usage` 这类本地斜杠命令（发了会直接报错退出码 `2` 结束会话）；③ **不能在中途弹窗审批工具**（见下方权限说明）。 |
| **3. ACP 标准协议服务**<br>`agy acp`<br>`gemini --acp` | 外部程序把 CLI 当子进程拉起，走 `stdio` 上的 JSON-RPC 2.0（Agent Client Protocol 标准协议）通信 | 流式回复、工具调用、文件改动 diff、会话列表/恢复/`agy` 还支持会话无重放分叉（`session/fork`）、动态切模型与思考强度 | **唯一支持运行中途人工交互与实时纠偏的无界面协议**：工具要审批或 AI 提问（包括子代理提的审批和问题）会通过协议转发给外部程序处理；运行中途发消息可直接给当前轮纠偏（Steering），也可随时 `session/cancel` 叫停。<br>缺点是要实现完整的 JSON-RPC 客户端状态机（`Gemini CLI` 的 ACP 还会把文件读写代理给客户端处理）。 |
| **4. 官方语言 SDK** | `agy`：`pip install google-antigravity`（Python，自带 `localharness` 二进制）<br>`Gemini CLI`：`@google/gemini-cli-sdk`（TypeScript） | 代码里直接起停会话、流式读思考和工具事件、挂拦截钩子、`agy` SDK 还支持 `BudgetConfig` 硬设最大模型调用次数/工具次数/token 上限 | 适合同语言直接嵌入；但 `agy` 的 SDK 只支持 API Key、Google Cloud Vertex/ADC 或本地模型认证，**不能直接复用个人 Google 账号的订阅额度**；且 `orca-board` 后台是 TypeScript（若用 `agy` 仍需跨进程调 CLI）。 |

**把无头 CLI 当工人跑时的两个必知细节**：
1. **`agy` 无头模式的「软拒绝（Soft-deny）」机制**：在 `-p` 和 `stream-json` 下没有确认弹窗。遇到没授权的高风险动作时，**`agy` 不会卡死等输入，也不会报错退出（退出码照样是 `0`）**，而是悄悄拦下这次工具调用、往 `stderr` 打一行提示告诉怎么加白名单，然后让 AI 换别的办法继续往下跑。所以外部程序派活前，必须在 `settings.json` 的 `permissions.allow` 里配好命令和写文件白名单，或者用 `--mode auto`（仅限个人账号且机器支持系统沙箱时可用），或者在隔离环境里传 `--dangerously-skip-permissions`。
2. **`Gemini CLI` 的嵌套拦截**：如果是在一个已经跑着的 Gemini CLI 的命令行工具里再调 `gemini`（环境变量里带 `GEMINI_CLI_IN_SHELL=1` 或 `GEMINI_CLI_NESTED_SESSION=1`），它会自动拦下交互模式和 `--acp`，只放行带 `-p` 的非交互调用。

（出处：`https://antigravity.google/docs/cli/headless`、`https://antigravity.google/docs/cli/acp`、`https://antigravity.google/docs/ide/extensions/acp`、`https://antigravity.google/docs/sdk/models`、`https://antigravity.google/docs/install#antigravity-sdk`、`CHANGELOG.md:49, 190, 211`；`google-gemini/gemini-cli` `docs/cli/headless.md:1-46`、`docs/cli/acp-mode.md:40-108`、`packages/cli/src/config/config.ts:587-612`、`packages/sdk/src/agent.ts:20-58`。）

---

## 三、限制和费用：额度、账号与并发

### 1. 账号体系、套餐额度与费用

两家虽然都是 Google 出品，但**额度计算方式和商业账号规则完全不同**：

#### （1）Antigravity（`agy`）：按工作量扣池子，注意 Google Workspace 域名账号的限制

`agy` 不公布固定的「每天多少次请求」数字，而是说明额度消耗跟 AI 实际干活的轻重（步数、输入输出和思考 token 量）挂钩——简单活能跑更多轮，复杂大活扣得快。模型按大类共用额度池（比如 Gemini 系列共用一个池子，Claude / GPT 系列共用另一个池子），在终端跑 `agy usage --json` 不用进对话就能查当前各池子余量和刷新倒计时（出处：`https://antigravity.google/docs/plans`、`https://antigravity.google/docs/cli/commands/usage`、`CHANGELOG.md:70`）。

| 账号与计费方式 | 额度刷新节奏与上限 | 能用的主力模型与高级功能 | 关键限制 |
|---|---|---|---|
| **个人 Google 账号 — 免费版 / Google AI Plus** | **每周刷新**一次基础额度 + 每周速率上限 | 只有 `Gemini 4 Hydrogen`；可用普通子代理、`/swarm`、`/run-workflow` | **不能用** `Gemini 4 Neon`、`Carbon`、`Orchestrator`、`Claude`，也**不能用** `/boost`、`/teamwork`、云端 Remote Agents |
| **个人 Google 账号 — 付费 Google AI Pro / Ultra** | **每 5 小时刷新**一次高额度，同时受**每周总额度上限**约束（Ultra 两项最高） | 解锁 `Gemini 4 Neon`、`Gemini 4 Carbon`、`Gemini 4 Hydrogen`、`Orchestrator`、`Claude Sonnet 5.5`、`Claude Opus 5.5`；解锁 `/boost`、`/teamwork`、Remote Agents、Remote Control | **试用期缩水**：标准免费试用的 Google AI Pro 额度更低，**不给 Claude**，非指定硬件附赠的试用也不给 Neon / Carbon / Orchestrator（需主动联系客服取消试用转正式付费才立刻给满）。基础额度用光后，可开 `useG1Credits: true` 自动扣购买的 AI Credits（按 Gemini Enterprise 用量价计费，5 小时池刷新后自动切回套餐额度） |
| **个人 Google 账号 — 自带 Gemini API Key** | 按 Google AI Studio 的 API 计费档位走，按实际 token 扣费 | 仅限 Gemini Developer API 上开放的 Gemini 模型 | CLI 里必须**同时**在 `settings.json` 设 `"modelProvider": "gemini"` 并导出环境变量 `GEMINI_API_KEY` 才生效；不能用 Claude，不能跑云端对话；API Key 一旦限流或欠费**不会自动回退**到个人套餐额度 |
| **Google Workspace 公司域名账号（含一人公司）— 直接登录** | 仅给很少的体验额度（Starter Quota），无法升级 | 基础体验 | **大坑**：哪怕是一人公司自己的域名邮箱，只要挂在 Google Workspace 下，就**不包含** Antigravity 套餐，**不能买**个人版 Pro / Ultra 或 AI Credits，且商业账号在 CLI 里**不开放 `auto` 自动执行模式**。想长期用必须从下面三条路里选一条：① 另开一个个人 Gmail 账号买 Pro/Ultra；② 走下方 Google Cloud 按量付费；③ 买下方 Gemini Enterprise 席位 |
| **Google Cloud 项目 — Pay As You Go（无月租按量付费）** | 无赠送额度，按实际消耗 token 记入 Google Cloud 账单 | Gemini 全系；Claude 需在云后台 Model Garden 手动开通 | 不需要买企业席位，Workspace 账号可直接绑；默认不收遥测数据；无头服务器设 `AGY_ADC_AUTH=true` 即可用 `gcloud` 凭证免浏览器登录 |
| **Gemini Enterprise 企业席位（Standard / Plus）** | 一方 Gemini 模型从席位赠送池扣（官网定价席位 $30/人/月起，Standard 含 $10/月池化额度，Plus 含 $15/月池化额度）；另有 $0 月租的企业按量版 | 除 Neon / Carbon / Hydrogen 外，企业版独有 `Gemini 4 Argon` 及 `Gemini 3.8 / 3.7 / 3.6 Flash`、`3.1 Pro`；Claude 5.5 需管理员开启并按 token 另计费 | 企业版里的 `Orchestrator` **锁死**为 Carbon + Hydrogen，不能自选别的搭档；另外哪怕主对话选了 Claude，后台仍会跑轻量一方 Gemini 模型做上下文摘要等协调活，会产生少量一方 token 费用 |

（出处：`https://antigravity.google/docs/plans`、`https://antigravity.google/docs/models`、`https://antigravity.google/docs/workspace`、`https://antigravity.google/docs/pay-as-you-go`、`https://antigravity.google/docs/enterprise`、`https://antigravity.google/docs/install#using-a-gemini-api-key`、`https://antigravity.google/docs/cli/modes`、`https://antigravity.google/pricing`。）

#### （2）Gemini CLI（`gemini`）：公开每日请求次数上限

Gemini CLI 在官方文档里直接给出了按天计算的请求上限（同时受每分钟请求速率限制）：

- **个人 Google 账号登录（Gemini Code Assist 个人版）**：免费版 **1,000 次请求 / 天**；Google AI Pro **1,500 次 / 天**；Google AI Ultra **2,000 次 / 天**（不支持 Google AI Plus）。
- **Google Workspace 组织账号**：普通 Workspace 里的网页版 Gemini 会员不算数；需开通 Code Assist Standard（**1,500 次 / 天**）、Code Assist Enterprise（**2,000 次 / 天**）或 Workspace AI Ultra（**2,000 次 / 天**）。
- **免费未绑卡的 Gemini API Key**：**250 次请求 / 天**，且只能调 Flash 模型。
- **按 token 付费（无固定日上限）**：绑定付费账单的 Gemini API Key 或 Google Cloud Vertex AI（Vertex 另有 90 天免绑卡的 Express 试用模式）。

（出处：`google-gemini/gemini-cli` `docs/resources/quota-and-pricing.md:15-186`。）

### 2. 服务条款红线：外部程序怎么调合规、怎么调会封号？

两家都在官方文档里把界限划得非常死，这对 `orca-board` 怎么接它们至关重要：

- **明确禁止（会封停权限）**：
  1. 把 `agy` 或 `Gemini CLI` 登录拿到的内部凭证（如 OAuth token）直接掏出来塞进第三方客户端用（两家文档都点名了 OpenClaw 这类直接拿 CLI 登录态去调接口的做法）。
  2. 修改或绕过 `agy` 自己的运行程序，或者把 `agy` 当成纯粹的「大模型转发代理（raw model proxy）」去给外部自己写的 agent 循环裸供模型推理。
  3. 多个人共用、拼车或转卖个人账号的订阅额度。
  （在 `agy` 里触发风控会返回 HTTP 403 封禁页面并附申诉入口，只停 Antigravity 权限，不连坐整个 Google 账号；在 `Gemini CLI` 里可能导致账号暂停或终止。）
- **明确允许（官方白纸黑字放行）**：
  - 在不篡改 `agy` 程序的前提下，通过它公开支持的接口去驱动它——官方 FAQ 原文明列允许：**用第三方界面包装它（例如通过 `agy acp`）**、**从另一个调度框架里通过无头模式（`agy -p`）把它当作工具或子代理（工人）来调用**、以及用规则、技能、钩子、MCP 和插件配置它。

（出处：`https://antigravity.google/docs/faq#can-i-use-third-party-software-such-as-claude-code-openclaw-or-opencode-with-my-antigravity-account`、`https://antigravity.google/docs/faq#can-i-use-antigravity-cli-headless-mode-from-another-harness-or-share-accounts`、`CHANGELOG.md:20, 95`；`google-gemini/gemini-cli` `docs/resources/tos-privacy.md:10-14`。）

### 3. 并发限制与多代理跑起来的代价

- **单账号最大并发数**：一个账号最多能同时开几个 `agy` 或 `gemini` 进程、或者同一秒最多能并多少个请求，**两家官方文档均未公布具体数字（没查到）**。
- **已查实的并发边界与保护机制**：
  - **本机多进程并发安全**：同一台机器同时跑多个 `agy` 进程是受支持的——它的配置文件采用原子写入，本地对话 SQLite 数据库带进程级文件锁，`agy conversations list` 会把别的进程正打开的对话标为 `active` 并禁止清理或压缩它，防并发写坏磁盘文件（出处：`https://antigravity.google/docs/cli/conversations#safety-guarantees`、`CHANGELOG.md:881, 1257`）。
  - **嵌套层数硬顶**：`agy` 子代理最多往下套 **10 层**；`Gemini CLI` 子代理最多 **1 层**（子代理不准再调子代理），且单个子代理默认最多跑 **30 轮、10 分钟**（出处：`https://antigravity.google/docs/subagents#inter-agent-communication-and-nesting-limits`；`google-gemini/gemini-cli` `docs/core/subagents.md:371-372, 392-395`）。
  - **多工人并发对额度的冲击**：`agy` 官方在 `/swarm` 文档里专门提醒，每个工人都是一个独立代理、有自己的完整上下文，几个工人加验收员一起跑，**烧额度的速度比单开一个对话快得多**（只有进入 `Idle` / `waiting` 休眠等待的代理不烧 token）。
  - **撞上限流时的表现差异**：在 `agy` 里，如果只是并发太密撞上**每分钟速率限制或服务器一时忙不过来（HTTP `429` / `503`）**，CLI 不会报错退出，而是照服务端要求的等待时间自动退避重试（单次最长愿意等 **4 分钟**，流式长回复断了也能接着续传）；但如果是 **5 小时额度池见底、触发每周总上限、或企业预付费钱包空了**，CLI 会当场停下报错，不再白费功夫重试（出处：`CHANGELOG.md:170-171, 302, 844`）。

---

## 四、给本项目分工与技能设计的客观取舍（只列利弊，不定方案）

### 1. 技能怎么放、写多深（跨家通用 vs 用足单家特性）

- **做法 A：走最小公倍数，统一放 `.agents/skills/<技能名>/SKILL.md`**
  - 做法：`SKILL.md` 头只写单行 `name` 和 `description`（≤ 1,024 字符，末尾带一句「什么情况别用我」的反向触发器），正文压在 500 行以内只写章程和命令工具子命令，不点名具体 AI 的内部工具名，不放杂文件。
  - **利**：一份文件同时被 `agy` 和 `Gemini CLI` 直接认出，与同样遵循 `agentskills.io` 的工具无缝互通，不会撞上 `agy` 的 24 KB 截断线和 20,000 tokens 淘汰线，也贴合第 14 号工单里「技能只写章程，自动化做成看板命令工具子命令」的思路。
  - **弊**：用不上 `agy` 独有的「禁止 AI 自触发、只准人手动敲斜杠命令（`disable-model-invocation: true`）」等扩展开关；另外 Claude Code 默认扫 `.claude/skills/`，跨家共用时仍需考虑目录软链或配置指向。
- **做法 B：按各家插件/扩展格式分别打包（`plugin.json` / `gemini-extension.json`）**
  - **利**：能把技能、常驻规则、自定义子代理和生命周期钩子（`hooks.json`）捆成一个版本化包，还能直接用 `agy plugin validate` 在 CI 上做严格格式检查。
  - **弊**：各家清单文件名、钩子事件名和 MCP 配置字段不互通（例如远程地址在 `agy` 叫 `serverUrl`，旧版 Gemini 配置叫 `url`/`httpUrl`），需要维护转换或按家分目录。

### 2. 外部程序拿 `agy` 当工人使，走哪条通道

- **通道 A：在 `hc` 终端里跑交互式 `agy`（和管其他命令行 AI 一样）**
  - **利**：跟 `hc` 现有终端模型一致，人在看板或终端里随时能直接看、直接插话；能用全套斜杠命令（如 `/plan`、`/swarm`）和云端 `--remote-agent`。
  - **弊**：程序要拿结构化状态和精确 token 消耗，得靠 `hooks.json` 上报加解析本地 `.jsonl` 对话文件，终端画面本身混着排版控制符。
- **通道 B：长连接双向流 `agy --input-format stream-json --output-format stream-json`**
  - **利**：官方专为程序驱动设计，进程常驻不重启、多轮对话直接吃满上下文缓存省 token、每一步工具调用和 token 账单都是干净的单行 JSON，且完全符合官方服务条款。
  - **弊**：运行中途不能弹窗审批工具（未提前放行的操作会被静默软拒绝），也不能往流里发 `/model` 等本地命令；Gemini CLI 没有这个模式（若以后要接 Gemini CLI 得另写一套）。
- **通道 C：走标准 `agy acp`（JSON-RPC over `stdio`）**
  - **利**：`agy` 和 `Gemini CLI` 都支持 ACP；比 `stream-json` 多出「运行中途把工具审批和 AI 提的问题冒泡转出来由外部答复」「中途插话纠偏」「随时取消当前轮」「无重放分叉对话」四项能力。
  - **弊**：协议交互比按行读写 NDJSON 复杂得多，需要在后台维护完整的 JSON-RPC 会话和权限回调状态机。
- **通道 D：每轮单跑 `agy -p "..." --conversation <ID> --output-format json`**
  - **利**：实现最简单，用完即退不占后台进程，还能用 `--json-schema` 逼工人交回严格格式的结果（适合一次性审计、盲审、验收角色）。
  - **弊**：多轮跟进类角色每次叫醒都要重启一次进程。

### 3. 「强模型做计划 + 快模型干活」放在哪一层实现

- **做法 A：单个工人内部直接开 `agy --model "Orchestrator (Carbon)"`**
  - **利**：不用外部写调度代码，`agy` 自己就能在同一轮里完成「Carbon 只读探路写计划 → Hydrogen 改代码跑测试 → 连挂两次自动退回 Carbon 修计划 → Carbon 复核收尾」，上下文无缝衔接。
  - **弊**：计划和交接藏在单次对话内部，外部中枢没法在「计划刚写完、还没动手改代码」那一刻自动插入另一家模型的独立盲审或交办人拍板关口；且企业版锁死搭档不能换模型。
- **做法 B：由外部中枢拆成独立角色进程，按角色分别传 `--model` 和 `--effort`**
  - **利**：规划、盲审、跟进、工人、验收、审计完全隔离在不同对话里，每个角色都能精确指定任意模型和五档推理强度（绕开了 `agy` 内部子代理只能选 `pro`/`flash` 粗档位且不能设推理强度的限制），中间可以严格卡住工单、盲审和交办人点头三道关。
  - **弊**：角色之间不共享内存上下文，交接全靠写进工单和文件的文字质量；每多拆一个独立进程就多一份系统提示词与仓库规则的基础 token 开销。
