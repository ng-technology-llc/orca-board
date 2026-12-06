# 各家怎么设计 AI 技能

> 第 20 号工单的调研结论，给第 14 号工单「AI 怎么分工和分层」里「技能怎么设」当参考。只摆事实和取舍，不定功能、不定方案（[ADR 0002](../adr/0002-new-project-orcboard-as-reference.md)）。

整理日期：2026-12-06。查了四家：Anthropic（Claude Code、它起头的开放规范 agentskills.io、skill-creator）、OpenAI（Codex 和 API）、xAI（Grok Build）、Vercel（官方技能合集、装技能的 `npx skills`、评测文章）。另读了交办人本机的两份技能：writing-for-agents（来自一个公开的第三方技能合集 v1.3.1）和 Claude Code 2.1.332 自带的 skill-creator。只用各家官方文档、官方仓库源码和官方博客；每条后面带出处，仓库都钉在具体提交上，版本清单在文末。

这里说的「技能」：一个文件夹，AI 需要时去读里面的说明，照着做一类事。

## 一屏看完

1. **各家已经是同一种格式。** 一个文件夹，里面一个 `SKILL.md`：开头几行写名字和一句「干什么、什么时候用」，下面是正文；可以再带 `scripts/`（脚本）、`references/`（按需读的资料）、`assets/`（模板）。格式由 Anthropic 起头，现在是开放规范 agentskills.io，OpenAI、xAI、Vercel 的文档都写明遵循它（第 1、6 节）。
2. **都分三层加载。** 名字和描述一直挂在 AI 的上下文里；正文要用时才读；资料用到才读，脚本只把输出交给 AI。一直挂着的那层各家都设了上限，超了先砍描述；Codex 的开发版已经默认连描述都不给，只给名字和路径（第 2 节）。
3. **长度：正文 500 行、约 5000 token 以内**，是 Anthropic、规范、Vercel 共同写的数；OpenAI 新版改成「越短越好，上限不是目标」。一句话该不该留，各家的标准差不多：没有这句，AI 会不会做错（第 3 节）。
4. **说明管判断，脚本管确定的事。** 结果必须每次一样、容易出错、AI 每次都得重新摸索的步骤做成脚本；脚本代码不进上下文，只有输出进。必须每次都守的规矩不写在技能里，交给钩子、带类型的工具或 lint（第 4 节）。
5. **测要分两件：叫不叫得起来，叫起来做得对不对。** 两件都要和「不装技能」比，每条跑几遍。Vercel 公开的实验里，56% 的题技能根本没被调用；常驻的 8KB 文档索引通过率 100%，技能最高 79%（第 5 节）。
6. **跨家能通用的基本只有 `name` 和 `description`。** 各家扩展各放各处，同一份技能被各家检查工具判的结果不一样（第 6 节）。
7. **对照第 14 号工单**：「技能只写章程、机器做成命令工具」和四家的方向一致。要拿主意的地方在第 8 节：常被叫起的角色章程放技能里还是放启动说明里、靠程序点名还是靠 AI 自己挑、验收要不要加上对照和多次运行。

## 1. 一个技能长什么样

|  | 开放规范 | Claude Code | OpenAI Codex | xAI Grok Build | Vercel |
|---|---|---|---|---|---|
| 入口文件 | `SKILL.md` | 同左 | 同左 | 同左 | 同左 |
| 必填 | `name`、`description` | 都能省，`name` 默认用文件夹名 | 写明两个都要；实际加载时 `name` 缺了用文件夹名 | 终端版都能省；桌面版（Agents Window）都必填 | 照规范 |
| 自家扩展放哪 | 不管 | 直接加在 `SKILL.md` 开头，十几个字段 | 另放 `agents/openai.yaml`，写明「给程序读，不给模型读」 | 直接加在 `SKILL.md` 开头 | 放进 `metadata` |
| 去哪找技能 | 规范不管；实现指南说 `.agents/skills/` 是通行约定 | `.claude/skills/`（文档没列 `.agents/skills/`） | 从当前目录往上到仓库根的每个 `.agents/skills/` | `.grok/skills/`，也读 `.claude/`、`.cursor/`、`.agents/` 下的 | 装一份到 `.agents/skills/`，再给各家目录建链接 |
| 人点名调用 | 不管 | `/名字` | `$名字` | `/名字` | 不管 |
| 只许点名、不许 AI 自己挑 | 不管 | `disable-model-invocation: true` | `allow_implicit_invocation: false` | `disable-model-invocation` | 不管 |

出处：规范字段 [specification.mdx L27-32][as-fields]，目录约定 [实现指南 L54][as-client-dir]；Claude Code [字段表][cc-fm]、[加载位置][cc-where]、[谁能调用][cc-invoke]；Codex [官方文档][cx-doc]、[解析源码][cx-parser]、[openai.yaml 说明][cx-yaml]；Grok Build [终端版手册 L17-29、L92-116][gb-guide]、[桌面版文档][gk-aw]；Vercel [agent-skills README][vc-readme]、[npx skills 安装逻辑][vs-install]。

几点补充：

- 三个可选文件夹分工各家一致：`scripts/` 放可执行代码，`references/` 放按需读进上下文的资料，`assets/` 放用在产出里的模板、图片（[skill-creator SKILL.md L73-84][sc-anatomy]、[OpenAI API 文档][oa-api]、[Vercel 仓库 AGENTS.md L11-28][vc-agents-dirs]、[Grok 桌面版][gk-aw]）。
- 开头那几行写坏了，各家都尽量照样加载：Claude Code 照样加载但所有字段当空，AI 就没法按描述挑中它（[文档][cc-trigger]）；Codex 会给带冒号的值自动加引号再解析（[parser.rs L50-62][cx-colon]）；规范的实现指南也建议宽松处理（[L128 起][as-client-lenient]）。
- Vercel 的大技能把测试放在技能文件夹外面，「so installed skills stay small」（[vercel-optimize CONTRIBUTING.md L3][vc-tests-outside]）。

## 2. 分层加载

| 层 | 什么时候进上下文 | 多大 |
|---|---|---|
| 1. 名字和描述 | 一开始就在，之后每一轮都在 | 每个技能约 50–100 token |
| 2. 正文 | AI 决定用这个技能时 | 建议 5000 token 以内 |
| 3. 资料和脚本 | 正文让它去读、去跑时 | 不读不占；脚本只占输出 |

出处：[Anthropic 平台总览][ap-how]、[规范 L220-224][as-size]、[实现指南 L184][as-client-cost]、[Codex 文档][cx-overview]、[Grok 终端版源码注释][gb-listing]、[Vercel 仓库 AGENTS.md L73][vc-agents-load]。

### 第 1 层：每轮都付钱的那部分

Claude Code 文档原话：「Every skill in the skill listing adds to your context on every turn, whether or not Claude ever uses it.」（[文档][cc-unused]）各家都给这一层设了上限：

| | 整份清单的上限 | 单条描述上限 | 超了怎么办 |
|---|---|---|---|
| Claude Code | 上下文窗口的 1% | 1536 字符（描述加 `when_to_use`） | 名字全留，从最少用的技能开始丢描述 |
| Codex | 上下文窗口的 2%，不知道窗口大小时 8000 字符 | 1024 字符 | 先把描述轮流缩短，还不够就从后面丢技能并警告 |
| Grok Build 终端版 | 上下文窗口的一半（按每 token 4 字节折算） | 400 字节 | 只列名字 |

出处：Claude Code [预算][cc-budget]、[字段表][cc-fm]；Codex [render.rs L178-204][cx-budget]、[L417-458][cx-overflow]、[文档][cx-doc]；Grok [listing.rs L11-20][gb-listing]。

- Codex 走得更远：2026-12-05 起，开发分支默认清单里**不给描述**，只给名字和路径（[提交 30a9e69][cx-omit]、[features L2309-2314][cx-omit-src]）。12-04 发布的稳定版 0.174.0 还没这样（[对照][cx-stable]），官方文档也还没改。
- Claude Code 有 `/skill-doctor` 看每个技能占多少、用了几次；`/context` 看清单实际多大（[文档][cc-unused]、[预算][cc-budget]）。
- 本机现状（2026-12-06 量）：装了 45 个技能，23 个已关掉自动调用，另外 22 个的描述合计约 5,600 字符，每轮都在。

### 第 2 层：正文读进来以后

- **Claude Code**：正文作为一条消息留在对话里，后面每轮都在；再调用同一个技能不会再放一份。自动压缩以后，每个技能只补回最近一次的前 5000 token，所有技能合计 25000 token，最早用的可能整个丢掉。所以官方让「最重要的指令放在 `SKILL.md` 靠前」（[生命周期][cc-life]、[不照做时][cc-follow]）。
- **Claude Code 子代理预载**：子代理定义里用 `skills` 字段预载的技能，一启动就注入全文（[子代理文档][cc-sub]）。
- **Codex**：注入给模型的使用说明要求选中的 `SKILL.md` 从头读到尾，并且「Do not carry skills across turns unless re-mentioned」（[catalog_prompt.rs L26-42][cx-template]）。
- **Grok Build**：正文最多注入 25000 token，多的截掉，让 AI 分段读（[手册 L233][gb-cap]）。

### 第 3 层：资料怎么摆

- **只隔一层。** 所有资料都从 `SKILL.md` 直接链过去，不要资料里再链资料。理由：AI 读二层引用时可能只看开头一百行（[Anthropic 最佳实践][ap-nested]、[规范 L237][as-ref]、[Vercel AGENTS.md L79][vc-agents-len]；Codex 的使用说明也让模型「Avoid deep reference-chasing」，[L40][cx-template]）。
- **写明什么情况读哪个。** 「API 返回非 200 时读 `references/api-errors.md`」比一句「详见 references/」有用（[agentskills 最佳实践][as-bp-pd]）。
- **按分支拆。** 每次都要用的写在正文；只有某些情况才用的拆出去（writing-for-agents `SKILL.md` 第 39 行；Anthropic 的按领域拆文件，[最佳实践][ap-patterns]；Vercel 产品设计技能先判断请求类型再路由到对应资料，[博客][vc-design]）。
- **长资料开头放目录。** 门槛两处写得不一样：Anthropic 最佳实践是 100 行（[链接][ap-toc]），skill-creator 是 300 行（[L98][sc-toc]）。特别大的资料，在正文里写好 grep 的关键词（[OpenAI 旧版 skill-creator L103][oas-grep]、[Vercel FAQ][vc-faq]）。
- **一件事只写一处。** 同一信息不要正文和资料里各写一遍（[OpenAI 旧版 L104][oas-dup]、[Vercel FAQ][vc-faq]、writing-for-agents 第 78 行）。

## 3. 怎样让常被加载的技能保持很短

### 官方给的数

| 项 | 数 | 出处 |
|---|---|---|
| 正文行数 | 500 行以内 | [Anthropic 最佳实践][ap-budget]、[Claude Code][cc-files]、[规范 L224][as-size]、[Vercel AGENTS.md L75][vc-agents-len]、[OpenAI 旧版 L137][oas-500] |
| 正文 token | 5000 以内 | [规范 L220-224][as-size]、[Anthropic 平台总览][ap-how] |
| 描述 | 硬上限 1024 字符；建议「几句话到一小段」、约 100–200 词 | [规范 L94][as-desc-len]、[agentskills 描述优化][as-desc]、[skill-creator 改写脚本 L132][sc-improve-py] |
| 名字 | 64 字符内，小写字母、数字、单个连字符，和文件夹同名 | [规范 L62-65][as-name] |

- OpenAI 新版 skill-creator 删掉了这些数字，改成：「The entrypoint should be as short as the task permits ... A large upper bound is not a target」（[Codex 内置版 L60][cxsc-short]）。
- 实际长度：Vercel 的 9 个技能正文在 39 到 353 行之间（[仓库][vc-skills]）；xAI 自己写的一个技能只有 21 行（[grok-run-output][gk-sample]）。Anthropic 自己的 claude-api 技能正文 640 行、描述 1068 字符，超了自家的数（[仓库][ac-claudeapi]）。

### 删什么：各家一致的判断标准

- **只写 AI 不知道的。** agentskills：「Would the agent get this wrong without this instruction? If the answer is no, cut it.」（[链接][as-bp-lacks]）Anthropic：「Default assumption: Claude is already very smart」，每段都问「值不值它占的 token」（[最佳实践][ap-concise]）。OpenAI 新版：「Assume Codex is already capable」（[L14][cxsc-capable]）。writing-for-agents 把这种句子叫 no-op：模型本来就会这么做，写了也不改变行为（第 81 行）。
- **环境里查得到的不抄。** writing-for-agents：`package.json`、配置文件、`--help` 这些一查就有的，抄进文档就成了会过期的缓存；只写查不到的约定、原因和坑（第 79 行）。OpenAI 新版：不放抄来的手册、穷举目录、通用教程（[L78][cxsc-res]）。
- **别处已经强制的规矩不再写。** OpenAI 新版：「avoid restating policies already enforced elsewhere」（[L22][cxsc-risk]）。
- **给一个默认做法，不给菜单。**（[agentskills][as-bp-defaults]、[Anthropic][ap-options]）
- **太全反而有害。** 「Overly comprehensive skills can hurt more than they help」（[agentskills][as-bp-moderate]）。加规则通过率却不涨，可能是管得太死，试着删（[agentskills 评估页][as-eval]）。
- **别把一次例子、一次失败写成普遍规则。** OpenAI 新版：「Do not turn a particular example, past failure, or personal preference into a universal requirement.」（[L16][cxsc-intent]），改进时做窄修正（[L215][cxsc-validate]）；skill-creator 也反对「fiddly overfitty changes」（[L298][sc-improve]）。
- **看 AI 的运行过程，不只看结果。** 让 AI 白忙的段落删掉试试（[skill-creator L300][sc-improve]）。Anthropic 列了四种信号：读文件顺序出乎意料、漏读要紧的资料、总读同一个文件（该挪进正文）、某个文件从来不读（可能多余）（[链接][ap-observe]）。
- **新模型面前，过细的指导可能变成拖累。** OpenAI 2026-09 的博客：「overly specific guidance can now hinder results where it previously helped」（[链接][oa-gpt6blog]）。
- **一个技能一件事，但别太碎。** Grok：「deploy」和「rollback」分开比合成一个好（[手册 L227][gb-guide-split]）；agentskills：太窄一个任务要加载好几个，太宽难以精确触发（[链接][as-bp-units]）。

### 描述怎么写

- **关键用途和触发词放最前面**，因为各家都会截断（[Claude Code][cc-budget]、[Codex 文档][cx-doc]）。
- **写具体场景。** 正反例：OpenAI 博客里「Use when working with databases, queries, models, or persistence」太宽，AI 一碰数据库就会用它，改成「Use when adding or changing a migration, or reviewing its rollout」（[链接][oa-gpt6blog]）；空话反例有「Helps with documents」（[Anthropic][ap-desc]）、「Helps with PDFs.」（[规范][as-spec]）、「Create git commits」（[Grok 手册 L221][gb-guide-desc]）、「Helps with flags.」（[next.js 仓库里的写技能技能][vc-nextjs]）。
- **一个分支一个触发词。** 同义词只是把同一个分支写了两遍，合并掉（writing-for-agents 第 16–18 行）。

### 写法上各家说法对不上的地方（并列，不判断）

- **解释原因，还是只说做什么。** skill-creator：多解释为什么，少用生硬的 MUST，写出全大写 ALWAYS/NEVER 是警示信号（[L139][sc-why]、[L302][sc-improve]）。Claude Code 文档：「State what to do rather than narrating how or why」（[链接][cc-types]）。
- **描述用什么人称。** Anthropic 最佳实践要第三人称，反例「I can help you…」（[链接][ap-desc]）；agentskills 和 skill-creator 的改写脚本要「Use this skill when…」的祈使句（[agentskills][as-desc]、[improve_description.py L135][sc-improve-py]）。
- **描述写猛一点还是收着点。** skill-creator 说 Claude 目前倾向于少用技能，描述要写得「pushy」（[L67][sc-pushy]）；OpenAI 的博客举的反例恰恰是描述太宽导致乱触发（[链接][oa-gpt6blog]）。
- **「什么时候别用」写不写进描述。** OpenAI 自己几处就不一样：2026-02 的博客和 cookbook 让写「Use when / Don't use when」（[博客][oa-shellblog]、[cookbook][oa-cookbook]），2026-08 的新版 skill-creator 只在会误触发时才加（[L24][cxsc-capable]）。

## 4. 说明和脚本怎么分工

| 放哪 | 放什么 | 出处 |
|---|---|---|
| 说明（`SKILL.md` 正文） | 要判断的事：解读、比较、写报告、步骤顺序、什么时候停下来问人 | [OpenAI 博客：解读、比较、报告留给模型][oa-ossblog]、[OpenAI 插件文档][oa-plugins] |
| 脚本（`scripts/`） | 结果必须每次一样、容易出错、AI 每次都要重新摸索的操作 | [Anthropic][ap-scripts]、[OpenAI 博客][oa-ossblog]、[Vercel AGENTS.md L78][vc-agents-scripts] |
| 技能以外的程序（钩子、带类型的工具、lint、服务） | 必须每次都对、程序能判对错的规矩；实时数据、权限、真正动手改东西的操作 | Claude Code：「move the rule into a hook」（[链接][cc-follow]）；xAI：「Put anything that must be correct every time in a typed tool」（[链接][gk-sdk]）；Vercel：「If a linter can identify a problem reliably, enforce the rule there.」（[链接][vc-design]）；OpenAI：服务管实时数据、认证、授权、受控动作，技能管调用顺序、判断点、输出要求（[链接][oa-plugins]） |

- **默认先只写说明。** OpenAI 文档：「Prefer instructions over scripts unless you need deterministic behavior or external tooling.」「Instruction-only is the default.」（[链接][cx-doc]）Vercel 的递进顺序：多数技能只写 Markdown，要确定的自动化再加 `scripts/`，要严格类型或强控制外部调用才上工具或 MCP（[知识库][vc-kb]）。
- **什么时候该加脚本。** 几次试跑里 AI 各自写了差不多的辅助脚本，就是信号（[skill-creator L304][sc-improve]、[agentskills][as-bp-scripts]）。OpenAI：「If the model has to rediscover the same shell recipe every time, that is usually a sign that the recipe should be a script.」（[链接][oa-ossblog]）
- **脚本为什么省。** 脚本代码不进上下文，只有输出进（[Anthropic 平台总览][ap-arch]、[Vercel AGENTS.md L78][vc-agents-scripts]）。
- **写明是「运行」还是「读」。** 「Run `x.py`」和「See `x.py`」是两回事，多数工具脚本该运行（[Anthropic][ap-scripts]）。

### 给 AI 用的脚本，各家的要求合起来

- 不能有交互式提示，AI 跑的是非交互 shell，会一直卡住（[agentskills][as-scripts]）。
- `--help` 写清用法（[agentskills][as-scripts]）。
- 能处理的错误自己处理，处理不了就说清哪里错、期望什么、该怎么改；不要「失败了让 AI 自己想办法」（[Anthropic「Solve, don't defer」][ap-defer]、[agentskills][as-scripts]）。
- 结果用 JSON 之类结构化格式写 stdout，过程信息写 stderr（[agentskills][as-scripts]、[Vercel AGENTS.md L81-88][vc-agents-scripts]）。
- 输出大小可控：很多 AI 程序会截掉一两万字符以上的输出（[agentskills][as-scripts]）。
- 能重复跑、支持 `--dry-run`、退出码有含义（[agentskills][as-scripts]）。
- 依赖写明或在脚本里内联声明，不要假设装好了（[agentskills][as-scripts-deps]、[Anthropic][ap-deps]）。
- 参数不写「魔法数字」，写清为什么是这个值（[Anthropic][ap-defer]）。
- 批量或会破坏东西的操作：先把计划写成文件，用脚本验证，再执行（[Anthropic][ap-pve]）。
- OpenAI cookbook 把脚本叫「小 CLI」：命令行能跑、stdout 确定、出错大声报、输出写到已知路径（[链接][oa-cookbook]）。

只在 Claude Code 里有的：正文写 `` !`命令` ``，会在发给 AI 之前先跑命令、用输出替换；命令失败整个技能就不加载。claude.ai 和 API 里不起作用（[注入][cc-inject]、[Claude Code 以外][cc-outside]）。

## 5. 怎么测

### 5.1 格式检查（不花模型的钱）

- 规范自带 `skills-ref validate`（[规范 L244][as-validate]），但 README 声明只作演示、不要用在正式环境（[README L5-6][skills-ref]）。
- skill-creator 的 `quick_validate.py`：Anthropic 一份（[L42-92][sc-qv]），OpenAI 一份（[L82-115][cxsc-qv]），规则不一样，见第 6 节。OpenAI 新版还拒收没填完的 `[TODO: ...]` 占位。
- `claude plugin validate`（[Claude Code][cc-trigger]）、`grok inspect`（[Grok 手册 L192-205][gb-guide-inspect]）。
- Vercel 在 CI 里校验名字格式、描述长度、名字不重复，不合格就构建失败（[build-discovery-index.mjs L51-64][vc-ci]）。
- 这些都只查格式。OpenAI 原话：「it does not prove that the skill makes good decisions」（[L211][cxsc-validate]）。

### 5.2 叫不叫得起来（触发测试）

做法各家差不多：攒一组真实的请求，标好「该用 / 不该用」，看 AI 实际用没用。

- **Anthropic skill-creator**：20 条，该用和不该用各 8–10 条；不该用的要挑「差一点就该用」的近似请求，「写个斐波那契函数」当 PDF 技能的反例「什么也测不出」。每条跑 3 次，一半以上用了才算用了。按 6:4 分训练集和测试集，最多改 5 轮描述，最后按测试集挑最好的一版；用当前会话的同一个模型测（[SKILL.md L337-358][sc-desc]、[run_eval.py L227-242][sc-runeval]、[run_loop.py L194-222][sc-loop]）。
- **OpenAI 博客**：一个技能 10–20 条就够，CSV 记 `should_trigger`，至少一条不该用的，用来抓误用；用 `codex exec --json` 拿运行记录检查（[链接][oa-evalblog]）。
- **Claude Code**：`claude plugin eval` 加一条 `tool_used: Skill` 评分器统计触发（[文档][cc-trigger]）。**Grok**：评测里有 `t.loadedSkill(name)` 断言（[链接][gk-evals]）。
- 要知道的事实：简单的一步任务，描述再对也可能不触发，因为 AI 觉得自己直接能办（[skill-creator L396-400][sc-trig]）。触发错了改描述；选对了但结果不稳，改正文（[OpenAI 插件文档][oa-plugins]）。

### 5.3 叫起来做得对不对（结果测试）

- **和基线比。** 同一组请求，在新会话里带技能跑一次、关掉技能再跑一次；改旧技能时，基线用旧版（[Claude Code][cc-eval]、[skill-creator L169-186][sc-base]）。
- **用新会话或独立的 AI。** 写技能时残留的上下文会掩盖说明里的漏洞（[Claude Code][cc-eval]）。OpenAI 的「前向测试」：给评测的 AI 一个真实请求和技能，不给预期答案、不说怀疑哪里有问题，在隔离的临时目录里跑（[L217-229][cxsc-forward]）。
- **每条跑几遍。** `claude plugin eval` 默认每条 3 次，模型评分三票两票过（[文档][cc-peval]）；skill-creator 汇总均值和标准差（[aggregate_benchmark.py][sc-agg]）。
- **能用程序判的用程序判。** 文件有没有、跑没跑某条命令、命令顺序、正则，这些不用模型打分；只有主观的才让模型评（[claude plugin eval 六种评分器][cc-peval]、[OpenAI 博客][oa-evalblog]、[Vercel 评测文章][vc-evalladder]）。
- **断言查行为，不查措辞。** OpenAI 新版：「verify observable behavior or meaningful invariants. Avoid tests that merely match generated wording」（[L213][cxsc-validate]）。skill-creator：「A passing grade on a weak assertion is worse than useless」（[grader.md L9][sc-grader]）。
- **读汇总数字时留意**：带不带技能都总能过的断言，测不出技能的价值；带技能反而更差，说明技能可能有害；结果波动大，可能不稳（[analyzer.md L187-274][sc-analyzer]）。
- **两版盲比。** 两份输出标成 A、B 交给不知情的评委，再分析赢的为什么赢（[comparator.md][sc-comparator]）。
- **也看效率。** 时间、token、命令数；OpenAI 博客用 token 数抓「提示词越写越胖」（[skill-creator][sc-agg]、[OpenAI 博客][oa-evalblog]）。
- **在每个打算用的模型上测。** 在 Opus 上完美的说明，换到 Haiku 可能不够（[Anthropic][ap-models]）。
- **先写评估再写正文。** Anthropic：先不带技能跑代表性任务、记下哪里错，再只写刚好够补上的说明。原话「Create evaluations BEFORE writing extensive documentation」（[链接][ap-evalfirst]）。
- **一次只改一处。** Grok 的「爬坡」：固定输入，一次只改一处，重跑同样的用例再决定留还是退（[链接][gk-hill]）。
- Vercel 产品设计技能的测法：留一部分用例不给技能作者看，测能不能举一反三；同一批用例不装技能再跑一遍；「有没有触发」和「有没有照做」分开打分（[博客][vc-design]）。

### 5.4 Vercel 的对比实验（原文数字）

Vercel 拿模型训练数据里没有的 Next.js 16 新接口出题，比较几种给文档的方式（[博客][vc-blog]，2026-01-27 发布）：

| 方式 | 通过率 | 构建 / lint / 测试 |
|---|---|---|
| 不给文档 | 53% | 84% / 95% / 63% |
| 装了技能，不提醒 | 53% | 84% / 89% / 58% |
| 装了技能，常驻说明里明确让它用 | 79% | 95% / 100% / 84% |
| 常驻说明里放 8KB 文档索引 | 100% | 100% / 100% / 100% |

- 「In 56% of eval cases, the skill was never invoked.」加了明确提醒后触发率到 95% 以上。
- 装了不用的技能，测试项反而比不给文档低（58% 对 63%），文章的推测是「an unused skill in the environment may introduce noise or distraction」。
- 提醒的措辞很敏感：「You MUST invoke the skill」让 AI 先读文档、照搬文档写法、漏掉项目本身的情况；「先看项目，再调用技能」效果更好。
- 文章没写用的哪个模型、哪个编程助手、多少道题，作者把解释称为「working theory」。文章自己的定位：技能更适合「vertical, action-specific workflows that users explicitly trigger」，两者互补。

### 5.5 现成工具一览

| 工具 | 谁家 | 做什么 |
|---|---|---|
| skill-creator | Anthropic | 起草、并排跑带和不带技能、评分、汇总、网页评审、改；另有描述优化脚本（[GitHub 版][sc-base]） |
| `claude plugin eval` | Claude Code | 每条默认跑 3 次，自动加一组不装插件的基线，低于阈值退出码非 0，能接 CI；评分模型默认 haiku；可设花费上限；是真花钱的模型运行（[文档][cc-peval]，本机 2.1.332 的 `--help`） |
| skill-creator | OpenAI | 只有建模板、格式检查、生成 `openai.yaml` 三个脚本，测效果靠子代理前向测试（[Codex 内置版][cxsc-forward]） |
| `codex exec --json` | OpenAI | 博客给的测法：拿运行记录写确定性检查，再用一次 `--output-schema` 按评分表打分（[链接][oa-evalblog]） |
| Agent SDK 评测 | xAI | `t.loadedSkill`、爬坡流程（[评测][gk-evals]、[爬坡][gk-hill]） |
| `@vercel/agent-eval` | Vercel | 对照实验比通过率，有关掉 Claude Code、Codex 自带技能的选项（[README L451-467][vae]） |

- 注意版本差异：Claude Code 2.1.332 自带的 skill-creator 已经改成「一个用例一个文件夹」（`evals/<用例名>/` 下放 `prompt.md`、`case.yaml`、`graders/`），说明里写它和 `claude plugin eval` 读的是同一种格式（本机副本 `SKILL.md` 第 141–160 行、`references/schemas.md` 第 71 行）；而 GitHub 上的 anthropics/skills 和 Claude Code 文档还写着 `evals/evals.json`，文档说两种格式不通用（[文档][cc-eval]）。
- Vercel 的 agent-skills 仓库只有格式校验和编译，没有测触发和效果的脚本。

## 6. 跨家通用

- **规范只定了六个字段**：`name`、`description` 必填；`license`、`compatibility`、`metadata`、`allowed-tools` 可选，`allowed-tools` 标为实验性（[L27-32][as-fields]）。规范仓库写明：说明文档、示例、测试都不能给格式新加要求（[AGENTS.md L14][as-agents]）。
- **OpenAI、xAI、Vercel 都写明遵循它。** Codex 文档「Skills build on the open agent skills standard」（[链接][cx-doc]），OpenAI API「compatible with the open Agent Skills standard」（[链接][oa-api]），Grok 桌面版「Agent Skills is an open standard」（[链接][gk-aw]），Vercel「Skills follow the Agent Skills format」（[链接][vc-readme]）。规范网站列了 46 个支持的产品，里面没有 Grok（[clients.jsx][as-clients]）。
- **但各家对这六个字段的处理不一样：**
  - claude.ai 上传和 Claude API 只收这六个，多一个直接报错（[Claude Code 文档][cc-outside]）。所以 Claude Code 专有的字段写进去，换到 claude.ai 就传不上去。
  - OpenAI 的检查脚本不收 `compatibility`（[旧版][oas-qv]、[新版][cxsc-qv]）。
  - Codex 加载时只读 `name`、`description`、`metadata.short-description`，别的都忽略（[parser.rs][cx-parser]）。
  - Grok 在线文档：`allowed-tools`「Does not grant or restrict tools」；`model`、`effort`、`license`、`compatibility` 收下但不起作用（[链接][gk-fields]）。仓库里的手册说法不同（[手册][gb-guide]）。
  - Vercel 维护的兼容表：`context: fork` 只有 Claude Code 支持（[docs/agents.md L91-101][vs-compat]）。
- **扩展的两种放法。** Claude Code、Grok 直接加在 `SKILL.md` 开头；Codex 另放 `agents/openai.yaml`，原话「intended for the machine/harness to read, not the agent」，这个文件读不到也不影响技能加载（[openai_yaml.md L3][cx-yaml]）。
- **名字检查宽严不一。** 规范要求小写、和文件夹同名；Claude Code 不要求小写（[文档][cc-fm]）；Codex 加载时不查是否和文件夹同名（[解析源码][cx-parser]）；Vercel 自己仓库里有 4 个技能名和文件夹不一致（[例子][vc-namemismatch]）。
- **目录。** `.agents/skills/` 是通行约定：Codex、Grok 两个界面都读；`npx skills` 支持的 79 家里有 24 家项目目录用它（[definitions.ts][vs-defs]）。Claude Code 文档的加载位置里没有它，有没有在读，没查到官方说法。`npx skills` 的做法：放一份到 `.agents/skills/`，再给各家自己的目录建软链接，建不成就复制（[installer.ts][vs-install]）。
- **正文里的专有写法别家不认。** Claude Code 的 `` !`命令` ``、`$ARGUMENTS`、`${CLAUDE_SKILL_DIR}`（[文档][cc-inject]）；点名方式 Claude Code 和 Grok 用 `/名字`，Codex 用 `$名字`。
- **所有查过的检查工具都收的写法**（从上面归纳的事实，不是哪家的推荐）：开头只写 `name`、`description`，需要时加 `license`、`metadata`；`name` 用小写字母、数字、单个连字符，64 字符内，和文件夹同名；`description` 1024 字符内、不带尖括号；正文不用某一家的专有写法。
- **不读技能的 AI 怎么办。** Vercel 的做法是在项目常驻说明（`AGENTS.md`）里写一行「什么时候去读哪个 `SKILL.md`」（[产品设计博客][vc-design]）。
- **安全。** 四家都说把技能当代码审：装之前看全部文件，尤其脚本和联网的地方（[Anthropic][ap-security]、[OpenAI「Treat Skills as privileged code」][oa-api]、[Vercel 知识库][vc-kb]；xAI 插件目录审核写在技能里的提示注入，[CONTRIBUTING.md L84][gk-inject]）。

## 7. 官方点名的反面例子

| 反面例子 | 为什么不行 | 出处 |
|---|---|---|
| 描述「Helps with documents」「Helps with PDFs.」「Create git commits」「Helps with flags.」 | 太空，AI 判断不了什么时候用 | [Anthropic][ap-desc]、[规范][as-spec]、[Grok][gb-guide-desc]、[next.js][vc-nextjs] |
| 描述「Use when working with databases, queries, models, or persistence」 | 太宽，一碰数据库就用 | [OpenAI 博客][oa-gpt6blog] |
| 描述「I can help you process Excel files」 | 描述会放进系统提示，人称乱了影响挑选 | [Anthropic][ap-desc] |
| 名字叫 `helper`、`utils`、`tools` | 太泛 | [Anthropic][ap-naming] |
| 一次给好几种做法让 AI 挑 | 给一个默认，加一个例外出口 | [Anthropic][ap-options]、[agentskills][as-bp-defaults] |
| `SKILL.md` → `advanced.md` → `details.md` | 套两层，AI 可能只读一部分 | [Anthropic][ap-nested] |
| 「If you're doing this before August 2025, use the old API.」 | 会过期；写当前做法，旧做法折起来放 | [Anthropic][ap-time] |
| 同一个东西一会叫 endpoint、一会叫 URL、一会叫 route | 用词要统一 | [Anthropic][ap-terms] |
| 花 150 token 给 AI 科普 PDF 是什么 | AI 早就知道，50 token 够了 | [Anthropic][ap-concise] |
| 脚本「Just fail and let Claude figure it out」 | 错误要脚本自己处理或说清楚 | [Anthropic][ap-defer] |
| `TIMEOUT = 47  # Why 47?` | 魔法数字，AI 也不知道该改成多少 | [Anthropic][ap-defer] |
| 带交互提示的脚本 | AI 的 shell 不能交互，会卡住 | [agentskills][as-scripts] |
| 一个「deploy-and-rollback」技能 | 拆成两个更好 | [Grok][gb-guide-split] |
| 「Buttons should be clear」 | 形容词 AI 用不上；要写可观察的决定，如「危险操作用动词加名词」 | [Vercel][vc-design] |
| 「You MUST invoke the skill」 | AI 先读文档、漏掉项目本身的情况 | [Vercel][vc-blog] |
| 全大写 ALWAYS / NEVER | 警示信号，改成讲清原因 | [skill-creator L302][sc-improve] |
| 把没触发的请求里的关键词塞进描述 | 过拟合 | [agentskills][as-desc] |
| 断言「The output is good」 | 太虚；「答对了就过」的弱断言比没有还糟 | [agentskills 评估页][as-eval-assert]、[grader.md L9][sc-grader] |
| 技能里放 README、CHANGELOG、安装指南 | 只添乱 | [OpenAI 旧版 L115-125][oas-noreadme] |
| 没有具体任务的技能设 `context: fork` | 子代理只拿到原则没有活，空手返回 | [Claude Code][cc-fork] |
| 一个代理配一组技能，分步处理每一步 | Vercel 的 AI SDK 团队试过，维护和排查更累，改成每个任务一个代理 | [Vercel 博客][vc-factory] |

## 8. 对「技能怎么设」的参考

> 本节把第 14 号工单里已定和待定的做法与上面的事实对上，列出取舍。怎么定是交办人的事。

### 8.1 「技能只写章程，不放机器；要自动化的做成命令工具的子命令」

- **和四家的方向一致。** 必须每次都对的东西交给程序：Claude Code 让挪进钩子，xAI 让做成带类型的工具，Vercel 让交给 lint，OpenAI 让服务管动手的事、技能管判断（第 4 节表格）。也和 [ADR 0004](../adr/0004-no-stopgaps-rules-enforced-by-programs.md) 一个方向。
- **和官方示例的默认做法不一样的地方。** 官方示例把脚本放在技能文件夹里，技能自带干粮，`npx skills` 一条命令能装到几十家 AI。第 14 号的做法把机器集中在一个命令工具里，同一件事只有一份（[ADR 0006](../adr/0006-one-interface-for-board-and-ai.md)）。代价是技能离开 orca-board 就跑不起来，换一家 AI 也得先装好命令工具。
- **没有哪家会替你查「技能里提到的命令在不在」。** 规范的 `compatibility` 只是一段文字（OpenAI 的检查脚本还不收它）；Codex 的 `agents/openai.yaml` 只能声明 MCP 依赖（[文档][cx-doc]）。
- **章程里写命令时**：writing-for-agents 说一条命令就能查到的（`--help`）不要抄进文档，抄了就是会过期的缓存（第 79 行）；agentskills 要求脚本自带 `--help`（[链接][as-scripts]）。

### 8.2 常被叫起的角色：两笔账

**账一：清单每轮都在。** 凡是允许 AI 自己挑的技能，描述每一轮都在每个会话里（第 2 节）。第 14 号定了角色由程序叫起，所以程序可以点名。各家都有「只许点名」的开关，打开后描述不进清单：Claude Code `disable-model-invocation: true`，Codex `allow_implicit_invocation: false`，Grok `disable-model-invocation`（第 1 节表格）。要知道的限制：

- Claude Code 里这个开关同时**禁止把技能预载进子代理**，也不能拿它当定时任务的提示词（[字段表][cc-fm]）。如果角色是用「子代理加预载技能」起的，就不能开这个开关。
- OpenAI 新版 skill-creator 不建议只因为操作敏感就设成只许点名，主张保持可发现、动手前再要授权（[L153][cxsc-explicit]）。
- 靠 AI 自己挑不稳的证据：Vercel 实验 56% 没调用；skill-creator 说 Claude 倾向于少用；Codex 开发版默认清单连描述都不给（第 2、5 节）。

**账二：正文每次叫起都读一遍。** 第 14 号定了规划、验收、审计这些角色「叫起、读档、干完就关」，正文就每次重读；跟进一直开着，会遇到自动压缩，Claude Code 压缩后每个技能只补回前 5000 token（第 2 节）。几个参照数：规范建议正文 5000 token 以内；交办人提过的旧痛点是一次重读一万多 token（第 14 号工单）。拆法见第 2 节第 3 层：每次叫起都要的写正文，只有某些情况才用的拆进资料并写明什么时候读，最要紧的放最前面。

### 8.3 角色章程放在哪：几种放法的事实对比

| 放法 | 怎么起作用 | 查到的事实 |
|---|---|---|
| 让 AI 自己挑的技能 | AI 看描述决定读不读 | 描述每轮占上下文；Vercel 实验里不提醒就 56% 没调用 |
| 只许点名的技能 | 叫醒时的话里写明用哪个技能 | 描述不进清单；各家点名写法不同（`/名字`、`$名字`）；Claude Code 里和子代理预载冲突 |
| 一启动就给全文（子代理预载、叫醒时的话里直接带上、该角色专用的常驻说明） | 不经过「要不要读」这一步 | Vercel 实验里常驻的 8KB 索引通过率 100%；xAI、Vercel 都说「每次都要的放常驻说明，偶尔用的放技能」（[xAI][gk-rules]、[Vercel 知识库][vc-kb]）；代价是每次全量加载，必须短 |

另一条相关的：Vercel 的 AI SDK 团队试过「一个代理配一组技能分步处理」，改成了「每个任务一个代理」（[博客][vc-factory]）。第 14 号定的「一个功能一个跟进」与之同向。

### 8.4 「先做功能和命令工具，再写章程，最后在测试项目上真跑当验收」

- **一致处**：各家都把「真跑」当主要测法（Grok「Test by running it」，[手册 L231][gb-guide-test]；OpenAI 前向测试；Claude Code 基线对比）。
- **官方还多做的几件**（第 5 节），可以考虑放进验收：和不装技能或旧版对比；每条跑几遍看波动；触发和结果分开测；在新会话、独立的 AI 里跑，不给它预期答案；在每个打算用的模型上测；能用程序判的（文件、命令、顺序）用程序判。
- **顺序上的一处不同**：Anthropic 建议先写评估、先不带技能跑出缺口，再写刚好够的说明；第 14 号是先写章程再真跑。
- **能直接进 CI 的现成工具只有 `claude plugin eval`**，只测 Claude Code，每次是真花钱的模型运行。跨家的测法，OpenAI 给的是 `codex exec --json` 加自己写检查，Vercel 有 `@vercel/agent-eval`。

### 8.5 跨家

第 14 号的盲审已经在用别家模型。如果角色以后会跑在不同家的 AI 上，第 6 节的事实意味着：开头只用共同字段；目录可以像 `npx skills` 那样放 `.agents/skills/` 再给 `.claude/skills/` 建链接；正文不用某一家的专有写法；描述各家截断长度不同（Grok 400 字节、Codex 1024 字符、Claude Code 1536 字符），关键用途放最前。

### 8.6 官方规矩里能用程序查的

对应「规矩能用程序检查的一律做成自动检查」。下面这些是官方写明的规矩，而且机器能判：

- 名字格式、和文件夹同名；描述长度、不带尖括号（skills-ref、`quick_validate.py`，Vercel 已经放进 CI）。
- 开头只用允许的字段（`quick_validate.py`）。
- 正文 500 行以内（四家里三家写了这个数）。
- 资料只隔一层：`SKILL.md` 链出去的文件里不再链文件。
- 没填完的占位符（OpenAI 新版检查脚本拒收 `[TODO: ...]`）。

## 没查到、各家说法对不上的地方

- **xAI**：没有公开的技能评测数据；`/create-skill` 生成技能用的模板正文不在公开仓库里，是另外下发的（[builtin.rs L34-47][gb-builtin]）；桌面版文档的路径和内置技能名带 Cursor 字样（`.cursor/skills/`），原样记录（[链接][gk-aw]）。
- **Vercel**：对比实验没公开用的模型、编程助手和题目数；agent-skills 仓库抽出了 139 条「给大模型评测用」的用例，但仓库里没有东西用到它们。
- **OpenAI**：没有成文的「带技能对不带技能」对照方法，也没有现成的触发率工具；只有博客转述一个客户的数（加技能后触发率先降约 20%，补了反例后恢复；某技能准确率 73% 到 85%），没写测法（[链接][oa-shellblog]）。清单里显示 `description` 还是 `metadata.short-description`、显式调用时 8000 字节截断在什么情况下生效，源码两条路径不一样，没查清。
- **Claude Code**：会不会读 `.agents/skills/`，文档没提。
- **各家对规范字段逐项支持到什么程度**：没有官方对照表；Vercel 有一张 18 家的兼容表（[链接][vs-compat]）。
- **Anthropic 内部说法不一**：平台最佳实践说「目前没有内置方式跑这些评估」（[链接][ap-evalfirst]），但 Claude Code 已有 `claude plugin eval`；资料目录门槛 100 行对 300 行；skill-creator 的断言字段 `schemas.md` 叫 `expectations`、`SKILL.md` 叫 `assertions`；所谓「方差分析」实际只有均值、标准差、最小、最大（[aggregate_benchmark.py][sc-agg]）。
- 常被引用的「Solve, don't punt」：Anthropic 最佳实践现在的标题是「Solve, don't defer」，页面上已经没有 punt（[链接][ap-defer]）。
- **两份 skill-creator 的关系**：OpenAI 的 skill-creator 首次提交写着「Adapted from Claude's Agent Skills.」（[提交 7c6f995][oas-origin]）；openai/skills 仓库 2026-06 已标为弃用，Codex 实际自带的是 codex 仓库里 2026-08 重写过的版本（[README][oas-deprecated]）。

## 来源和版本

仓库（都在 2026-12-06 查看）：

| 仓库 | 提交 | 用途 |
|---|---|---|
| github.com/agentskills/agentskills | `83021e2` | 开放规范、实现指南、skills-ref |
| github.com/anthropics/skills | `c82f95b` | skill-creator（和 anthropics/claude-plugins-official `6690391` 里的那份除许可证外逐字相同） |
| github.com/openai/codex | `57a86aa`（main）；对照稳定版 `rust-v0.174.0` = `2d42293` | 技能加载源码、内置 skill-creator |
| github.com/openai/skills | `49f948f` | 旧版 skill-creator（仓库已弃用） |
| github.com/xai-org/grok-build | `2bdd1d6` | Grok Build 终端版源码和手册 |
| github.com/xai-org/plugin-marketplace | `d6efabf` | Grok Build 插件目录 |
| github.com/xai-org/grok-build-plugin-cc | `8070d2f` | xAI 自己写的技能样本 |
| github.com/vercel-labs/agent-skills | `5a37a63` | Vercel 官方技能合集 |
| github.com/vercel-labs/skills | `71e158f` | `npx skills`（1.10.1） |
| github.com/vercel-labs/agent-eval | `9ff2ea3` | Vercel 评测工具 |
| github.com/vercel/next.js | `ca9ff35` | 写技能的内部技能 |

网页：Claude Code 文档（[技能][cc-fm]、[子代理][cc-sub]、[插件评测][cc-peval]）、Anthropic 平台（[总览][ap-how]、[最佳实践][ap-concise]）、[Anthropic 工程博客][ae-blog]、agentskills.io（[规范][as-spec]、[最佳实践][as-bp-lacks]、[描述优化][as-desc]、[评估][as-eval]、[脚本][as-scripts]）、OpenAI（[Codex 技能文档][cx-doc]、[API 技能][oa-api]、[插件技能][oa-plugins]、[cookbook][oa-cookbook]、博客 [评估][oa-evalblog] / [shell 技巧][oa-shellblog] / [开源维护][oa-ossblog] / [2026-09][oa-gpt6blog]）、xAI（[终端版字段][gk-fields]、[桌面版][gk-aw]、[Agent SDK][gk-sdk]）、Vercel（[对比实验][vc-blog]、[FAQ][vc-faq]、[产品设计][vc-design]、[知识库][vc-kb]、[AI SDK 工厂][vc-factory]、[评测阶梯][vc-evalladder]）。

本机材料：writing-for-agents（`SKILL.md`、`SKILL-MECHANICS.md`，来自一个公开的第三方技能合集 v1.3.1）；Claude Code 2.1.332 自带的 skill-creator（`SKILL.md`、`references/schemas.md`）和 `claude plugin eval --help` 的输出。

[cc-fm]: https://code.claude.com/docs/en/skills#frontmatter-reference
[cc-where]: https://code.claude.com/docs/en/skills#choose-where-skills-load
[cc-invoke]: https://code.claude.com/docs/en/skills#control-who-invokes-a-skill
[cc-budget]: https://code.claude.com/docs/en/skills#skill-descriptions-are-cut-short
[cc-unused]: https://code.claude.com/docs/en/skills#find-unused-skills
[cc-life]: https://code.claude.com/docs/en/skills#skill-content-lifecycle
[cc-follow]: https://code.claude.com/docs/en/skills#claude-stops-following-a-skill
[cc-types]: https://code.claude.com/docs/en/skills#types-of-skill-content
[cc-files]: https://code.claude.com/docs/en/skills#add-supporting-files
[cc-inject]: https://code.claude.com/docs/en/skills#inject-dynamic-context
[cc-outside]: https://code.claude.com/docs/en/skills#using-skill-frontmatter-outside-claude-code
[cc-eval]: https://code.claude.com/docs/en/skills#evaluate-and-iterate-on-a-skill
[cc-trigger]: https://code.claude.com/docs/en/skills#skill-not-triggering
[cc-fork]: https://code.claude.com/docs/en/skills#run-skills-in-a-subagent
[cc-sub]: https://code.claude.com/docs/en/sub-agents#preload-skills-into-subagents
[cc-peval]: https://code.claude.com/docs/en/plugin-evals
[ap-how]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview#how-skills-work
[ap-arch]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview#the-skills-architecture
[ap-security]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview#security-considerations
[ap-concise]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#concise-is-key
[ap-budget]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#token-budgets
[ap-nested]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#avoid-deeply-nested-references
[ap-toc]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#structure-longer-reference-files-with-a-table-of-contents
[ap-patterns]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#progressive-disclosure-patterns
[ap-scripts]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#provide-utility-scripts
[ap-defer]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#solve-dont-defer
[ap-deps]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#avoid-assuming-tools-are-installed
[ap-pve]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#create-verifiable-intermediate-outputs
[ap-evalfirst]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#build-evaluations-first
[ap-observe]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#observe-how-claude-navigates-skills
[ap-models]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#test-with-all-models-you-plan-to-use
[ap-desc]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#writing-effective-descriptions
[ap-naming]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#naming-conventions
[ap-options]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#avoid-offering-too-many-options
[ap-time]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#avoid-time-sensitive-information
[ap-terms]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#use-consistent-terminology
[ae-blog]: https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills
[as-spec]: https://agentskills.io/specification
[as-fields]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/specification.mdx#L27-L32
[as-name]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/specification.mdx#L62-L65
[as-desc-len]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/specification.mdx#L94
[as-size]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/specification.mdx#L220-L224
[as-ref]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/specification.mdx#L237
[as-validate]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/specification.mdx#L244
[as-agents]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/AGENTS.md#L14
[as-client-dir]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/client-implementation/adding-skills-support.mdx#L54
[as-client-lenient]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/client-implementation/adding-skills-support.mdx#L128
[as-client-cost]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/client-implementation/adding-skills-support.mdx#L184
[as-clients]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/docs/snippets/clients.jsx
[skills-ref]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/skills-ref/README.md#L5-L6
[as-bp-lacks]: https://agentskills.io/skill-creation/best-practices#add-what-the-agent-lacks-omit-what-it-knows
[as-bp-moderate]: https://agentskills.io/skill-creation/best-practices#aim-for-moderate-detail
[as-bp-defaults]: https://agentskills.io/skill-creation/best-practices#provide-defaults-not-menus
[as-bp-pd]: https://agentskills.io/skill-creation/best-practices#structure-large-skills-with-progressive-disclosure
[as-bp-units]: https://agentskills.io/skill-creation/best-practices#design-coherent-units
[as-bp-scripts]: https://agentskills.io/skill-creation/best-practices#bundling-reusable-scripts
[as-scripts]: https://agentskills.io/skill-creation/using-scripts#designing-scripts-for-agentic-use
[as-scripts-deps]: https://agentskills.io/skill-creation/using-scripts#self-contained-scripts
[as-desc]: https://agentskills.io/skill-creation/optimizing-descriptions
[as-eval]: https://agentskills.io/skill-creation/evaluating-skills#iterating-on-the-skill
[as-eval-assert]: https://agentskills.io/skill-creation/evaluating-skills#writing-assertions
[sc-anatomy]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/SKILL.md#L73-L84
[sc-toc]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/SKILL.md#L98
[sc-pushy]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/SKILL.md#L67
[sc-why]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/SKILL.md#L139
[sc-base]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/SKILL.md#L169-L186
[sc-improve]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/SKILL.md#L296-L321
[sc-desc]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/SKILL.md#L337-L358
[sc-trig]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/SKILL.md#L396-L400
[sc-runeval]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/scripts/run_eval.py#L227-L242
[sc-loop]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/scripts/run_loop.py#L194-L222
[sc-improve-py]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/scripts/improve_description.py#L79-L142
[sc-grader]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/agents/grader.md#L9
[sc-analyzer]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/agents/analyzer.md#L187-L274
[sc-comparator]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/agents/comparator.md#L37-L85
[sc-agg]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/scripts/aggregate_benchmark.py#L45-L64
[sc-qv]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/scripts/quick_validate.py#L42-L92
[ac-claudeapi]: https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/claude-api/SKILL.md
[cx-doc]: https://learn.chatgpt.com/docs/build-skills
[cx-overview]: https://learn.chatgpt.com/docs/customization/overview
[cx-parser]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/parser.rs#L6-L20
[cx-colon]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/parser.rs#L50-L62
[cx-budget]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/ext/skills/src/render.rs#L178-L204
[cx-overflow]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/ext/skills/src/render.rs#L417-L458
[cx-omit]: https://github.com/openai/codex/commit/30a9e69edd5c433dce81f5b81f16f141e27d546f
[cx-omit-src]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/features/src/lib.rs#L2309-L2314
[cx-stable]: https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/features/src/lib.rs#L2250-L2254
[cx-template]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/ext/skills/src/catalog_prompt.rs#L26-L42
[cx-yaml]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/references/openai_yaml.md#L3
[cxsc-capable]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/SKILL.md#L14-L24
[cxsc-intent]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/SKILL.md#L16
[cxsc-risk]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/SKILL.md#L20-L22
[cxsc-short]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/SKILL.md#L60
[cxsc-res]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/SKILL.md#L62-L88
[cxsc-explicit]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/SKILL.md#L153
[cxsc-validate]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/SKILL.md#L203-L215
[cxsc-forward]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/SKILL.md#L217-L229
[cxsc-qv]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/skills/src/assets/samples/skill-creator/scripts/quick_validate.py#L82-L115
[oas-500]: https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.system/skill-creator/SKILL.md#L137
[oas-grep]: https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.system/skill-creator/SKILL.md#L103
[oas-dup]: https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.system/skill-creator/SKILL.md#L104
[oas-noreadme]: https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.system/skill-creator/SKILL.md#L115-L125
[oas-qv]: https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.system/skill-creator/scripts/quick_validate.py#L40-L91
[oas-origin]: https://github.com/openai/skills/commit/7c6f995fe74b06f3a5e2be955cd3dea457a7c063
[oas-deprecated]: https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/README.md#L1-L2
[oa-api]: https://developers.openai.com/api/docs/guides/tools-skills
[oa-plugins]: https://developers.openai.com/plugins/build/skills
[oa-cookbook]: https://developers.openai.com/cookbook/examples/skills_in_api
[oa-evalblog]: https://developers.openai.com/blog/eval-skills
[oa-shellblog]: https://developers.openai.com/blog/skills-shell-tips
[oa-ossblog]: https://developers.openai.com/blog/skills-agents-sdk
[oa-gpt6blog]: https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra
[gb-guide]: https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/08-skills.md#L17-L116
[gb-guide-desc]: https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/08-skills.md#L221
[gb-guide-split]: https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/08-skills.md#L227
[gb-guide-test]: https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/08-skills.md#L231
[gb-cap]: https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/08-skills.md#L233
[gb-guide-inspect]: https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/08-skills.md#L192-L205
[gb-listing]: https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-tools/src/types/skill_discovery_tracker/listing.rs#L11-L20
[gb-builtin]: https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/builtin.rs#L34-L47
[gk-sample]: https://github.com/xai-org/grok-build-plugin-cc/blob/8070d2fc349a9e196f0db94c1f67b19a00b53907/plugins/grok-build/skills/grok-run-output/SKILL.md
[gk-inject]: https://github.com/xai-org/plugin-marketplace/blob/d6efabfd31dbcc0cfd25666304254f077880f019/CONTRIBUTING.md#L84
[gk-fields]: https://docs.grok.com/build/features/skills-plugins-marketplaces
[gk-aw]: https://docs.grok.com/build/agents-window/skills
[gk-sdk]: https://docs.grok.com/build/agents-window/agent-sdk/reference/skills
[gk-evals]: https://docs.grok.com/build/agents-window/agent-sdk/reference/evals
[gk-hill]: https://docs.grok.com/build/agents-window/agent-sdk/hillclimbing
[gk-rules]: https://docs.grok.com/build/agents-window/learn/customizing-agents
[vc-blog]: https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals
[vc-faq]: https://vercel.com/blog/agent-skills-explained-an-faq
[vc-design]: https://vercel.com/blog/teaching-agents-product-design-at-vercel
[vc-factory]: https://vercel.com/blog/building-a-software-factory-for-ai-sdk
[vc-kb]: https://vercel.com/kb/guide/agent-skills-creating-installing-and-sharing-reusable-agent-context
[vc-evalladder]: https://vercel.com/i/ai-agent-evaluation-frameworks-production
[vc-readme]: https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/README.md#L5
[vc-skills]: https://github.com/vercel-labs/agent-skills/tree/5a37a6329fbad3666c3207392a6a7c0110e92efb/skills
[vc-agents-dirs]: https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/AGENTS.md#L11-L28
[vc-agents-load]: https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/AGENTS.md#L73
[vc-agents-len]: https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/AGENTS.md#L75-L79
[vc-agents-scripts]: https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/AGENTS.md#L78-L88
[vc-tests-outside]: https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/skills/vercel-optimize/CONTRIBUTING.md#L3
[vc-namemismatch]: https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/skills/react-best-practices/SKILL.md#L2
[vc-ci]: https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/scripts/build-discovery-index.mjs#L51-L64
[vc-nextjs]: https://github.com/vercel/next.js/blob/ca9ff35a686287efae6da7cda477239f1a14cdff/.agents/skills/authoring-skills/SKILL.md#L60-L77
[vs-install]: https://github.com/vercel-labs/skills/blob/71e158fd4abf3aa2f1c9d51d06e83d74a1cfa862/src/agents/installer.ts#L39-L44
[vs-defs]: https://github.com/vercel-labs/skills/blob/71e158fd4abf3aa2f1c9d51d06e83d74a1cfa862/src/agents/definitions.ts#L85-L834
[vs-compat]: https://github.com/vercel-labs/skills/blob/71e158fd4abf3aa2f1c9d51d06e83d74a1cfa862/docs/agents.md#L91-L101
[vae]: https://github.com/vercel-labs/agent-eval/blob/9ff2ea3e9f14c14e5123b215c3f695d3b4f9955d/README.md#L451-L467
