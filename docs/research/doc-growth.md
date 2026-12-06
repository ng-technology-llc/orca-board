# 文档怎么既不丢东西又不越长越大

> 第 42 号工单调研结论。查询日期：2026-12-06。只查事实、写取舍，注明一手出处，不替交办人定功能、不定方案（[ADR 0002](../adr/0002-new-project-orcboard-as-reference.md)）。

## 最要紧的事实（一页看完）

1. **两头打架的根子，是让同一份文件既当「历史账本」又当「开工说明书」。** 留住所有踩坑来历要求「只增不减」，让干活的人和 AI 看得完要求「短而准」。业界验证管用的做法，无一例外都把这两件事拆开：**历史账本只追加、平时不读；现行说明只留今天算数的话、常修常删**（[Google 文档准则][gg-bp]、[OpenAI 工程博客][oa-harness]）。
2. **最高级的「留住教训」是变成代码限制和自动检查，同时把文档里的叮嘱删掉。** 踩过的坑一旦改成不会写错的代码结构、提交或 CI 里的自动检查（报错文字直接写明正确改法）、或回归测试，经验就已经锁在程序里了，说明文档里不再写，实现「经验不丢、行数不涨」（[OpenAI 工程博客][oa-harness]、[Google SRE 复盘准则][gg-sre]、[Claude Code 文档][cc-mem]）。
3. **常读文档越写越长，不是「多占点地方」而已，而是真会让 AI 变笨、变贵。** 苏黎世联邦理工（ETH Zurich）2026 年实测发现，仓库里的 `AGENTS.md` 平均没能提高任务解决率，反而让推理开销暴涨约 20%，其中常见的「目录概览」完全没帮 AI 更快找准文件（[arXiv:2602.11988][eth-agents]）；IFScale 实测 20 款前沿模型同时接 500 条指令时，最强模型的遵循率也掉到 68%（[arXiv:2507.11538][ifscale]）。
4. **四家 AI 原厂都在给「每次必读的说明」砍长度，改走「百行目录 + 按需翻阅」。** Anthropic 建议单份 `CLAUDE.md` 控制在 200 行以内，注意 `@` 导入子文件会一并展开、并不省空间，按路径挂载的规则才真省（[Claude Code 文档][cc-mem]）；OpenAI 百万行零手写代码项目把 `AGENTS.md` 压在约 100 行只当「目录地图」（[OpenAI 工程博客][oa-harness]）；Codex（32 KiB）与 Antigravity（单文件 24 KB、常驻总计 2 万 token）更在底层设了硬上限，超了直接截断或降级成一行索引（[Codex 源码][cx-cap]、[Antigravity 文档][agy-rules]）。
5. **删掉现行文档里的旧话不会丢东西，留着反而有双重害处。** 对人，过时条文让人不敢再信整份文档（[Google 文档准则][gg-dead]）；对 AI，它会把文档和代码里的旧凑合做法当成标准样板到处照抄（[OpenAI 工程博客][oa-harness]、[第 36 号工单调研][ob-potato]）。旧内容靠 Git 提交历史、工单和只追加的决定记录兜底，随时找得回来。
6. **靠自觉整理一定烂尾，但「到期弹消息催人重审」也容易沦为走过场。** 死链接、禁用词、行数上限、文档提到的文件或命令还在不在，用 CI 硬拦零误报；而按固定日历催人审文档（如英国政府 GDS 的做法），页面多了极易让人麻木、只改日期不看字。业界新做法是用后台巡检对照代码变动挑出真过期的段落，直接提修改草稿让人一分钟点头合入（[GDS 文档][gds-expiry]、[OpenAI 工程博客][oa-harness]、[Claude Code 审计命令][cc-mem]）。

---

## 一、业界和开源界经过验证的做法：各自管哪头、有什么代价

| 做法与代表 | 核心规矩 | 解决哪一头 | 代价与真实翻车例子 |
| :- | :- | :- | :- |
| **最小够用 + 同改同删**<br>（[Google 文档准则][gg-bp]） | 文档像盆栽一样常修剪；改代码的同一个提交里改文档；过时或拿不准的内容默认删掉，靠版本历史找回；设计文档上线后只做存档，不当现行说明（[L11-50、L118-122][gg-bp]）。 | 让现行说明保持短、准、有人信。 | 全靠代码评审人每次较真；评审一松懈，早期的设计文档最常被后人误当成「半对半错的现行说明书」接着传阅（[L120-122][gg-bp]）。 |
| **按用途四分法**<br>（[Diátaxis][dt-home]：Python、Django、Ubuntu 采用） | 按「学习还是干活、动手还是讲理」拆成新手教程、操作指南、参考字典、原理解释四类，禁止把长篇背景理由塞进操作步骤里。 | 治好「步骤、字典、历史原因搅成一篇越堆越长」。 | ① 只管分门别类，管不住同类越攒越多（攒出几十篇操作指南照样迷路）；② 很多团队生搬硬套，给每个小功能强拆四个空壳页面害读者来回跳，连作者本人都专门警告「别这么干，太可怕了」（[官方工作指南][dt-work]）。 |
| **ADR 与「被取代」链**<br>（[Nygard 2011][nygard]、[MADR][madr-tpl]、[adr-tools][adr-new]） | 重大架构取舍一页一事，定下后不改原文；后来推翻时新写一页，把旧页状态改成「已被第 X 号取代」（[adr-new L22-26][adr-new]）。 | 保住「当初为什么这么定」的历史，又能标出哪页已作废。 | ① 小事也写 ADR 会淹没真重点；② 攒到几十上百篇、推翻链绕几道弯后，新人和 AI 很难拼出「今天到底守哪条」，甚至误读作废页写出违规代码——没有顶层「现行架构总览」兜底就会乱套。 |
| **单一大手册模式**<br>（[GitLab Handbook][gl-usage]：数千页公开手册） | 「先改手册再办事」；一件事全公司只写一处，别处只准贴链接不准抄（单一事实来源）；改手册走合并请求和负责人审批。 | 杜绝决定散落在聊天里找不到，消除多处抄写造成的前后打架。 | 极反人性、起步慢——创始人 Sid Sijbrandij 坦言最大的难处就是大家图省事发消息不改手册（[原文][gl-usage]）；上千页后仍躲不开部门各自建页、旧流程没人删，只能靠拆仓库、死链检查和专项清理维持（[维护页][gl-maint]）。 |
| **维基园丁与定期大扫除**<br>（企业 Wiki / 早期手动清理） | 低门槛随手记，指望热心人当「园丁」定期合并重复页、清过期页。 | 随手记经验最快、不漏事。 | 脱离代码评审的独立维基几乎必成「文档坟场」：写新页显功劳、删别人旧页怕闯祸；OpenAI 团队早期每周五花全组 20% 时间人工清理陈旧内容，亲测完全跟不上产出速度（[OpenAI 工程博客][oa-harness]）。 |

---

## 二、教训怎么留住又不堆进文档：三条经过验证的出路

### 1. 把教训升格成「机器」，然后从说明里删掉

- **做法：** 按「改代码结构让错事根本写不出来 → 加提交前或 CI 自动检查，并在报错文字里直接写明正确改法 → 写防复发的回归测试 → 实在没法用程序判的判断才写进说明」排先后。一旦前几步做好，说明文档里对应的禁令直接删掉或不写。
- **一手实证：**
  - **OpenAI Codex 团队：** 在 5 个月产出百万行代码、1500 个 PR 的内部产品里，把分层依赖方向、边界数据校验、文件大小上限、命名规范全部写成自定义检查器，**专门把报错文字写成给 AI 的修复提示**；明确总结「光靠文档稳不住代码库，文档不够用时就把规矩升格成代码」（[OpenAI 工程博客][oa-harness]）。
  - **各家官方共识：** Google SRE 事后复盘要求把教训落成自动防护而非「下次小心」（[SRE 手册][gg-sre]）；Claude Code 文档写明「必须每次拦住的事用钩子，别靠说明文字」（[文档][cc-mem]）；OpenAI 技能指南写明「别处已经强制的规矩，不要在说明里重抄一遍」（[第 20 号工单调研][ob-skill]）；SpaceXSI 的 Lauren Tan 团队靠这一套甚至砍掉了 99% 的免责代码注释（[第 36 号工单调研][ob-potato]）。
- **取舍：** 写检查脚本前期要花时间，且只能管客观可判定的规矩；「什么算好设计、什么时候该问交办人」这类拿主意的事，仍然得留文字。

### 2. 冷热分层：「常读的现行说明」和「只追加的原始记录」彻底分家

借用账本里「当前余额表」和「历史流水账」的分法，把仓库里的文字分成两层，绝不混放：

| 层级 | 放什么 | 读写规矩 | 规模怎么控 |
| :- | :- | :- | :- |
| **热层（现行说明）**<br>如 `AGENTS.md`、角色章程、词汇表、现行架构图 | 只放「今天正在生效」的总规矩、边界和去哪查资料的目录地图。 | **常读；有增有删有改写。** 推翻旧做法时，直接改掉或删掉旧句，不留「以前曾经怎么干」的包袱。 | 设硬容量预算；超了就合并同类、拆去按需层、或升格成检查腾地方。 |
| **冷层（原始记录与参考档）**<br>如工单讨论、`decisions.md`、ADR 历史、长篇调研报告、已完成计划 | 放每一次决定的来龙去脉、比过的备选、实测原始数据、踩坑经过。 | **只追加或归档封存；平时不塞进 AI 上下文。** 只有追查「当年为什么不选那条路」或改同一块设计时才按索引去翻。 | 文件再多也不占日常注意力；超过几百条时靠顶层一页「现行有效索引」指路即可。 |

- **一手出处：** OpenAI 把仓库文档拆成约 100 行的常驻入口 `AGENTS.md`、顶层现行地图 `ARCHITECTURE.md`，以及 `docs/exec-plans/` 下严格分开的 `active/`（在办）与 `completed/`（办完归档）（[OpenAI 工程博客][oa-harness]）；Google 明确把设计文档定位为「实现完成后的决定档案馆」而非现行说明（[best_practices.md L118-122][gg-bp]）；Anthropic 把「写明某年某月之前用旧接口」列为给 AI 写说明的典型坏例子，要求正文只留现行做法（[第 20 号工单调研][ob-skill]）。
- **取舍：** 改主意时要守住「双写纪律」——冷层追加一条新决定留底，热层同步把旧说法换掉；漏了后一步，两边就会打架。

### 3. 用 Git 历史替现行文档存旧账

- **做法：** 删掉过时段落、已废弃方案或已被自动检查接管的规矩时，在 Git 提交说明里写清「为什么删、由哪条检查或哪张工单接管」。想查旧内容时按关键词搜提交历史（`git log -S`），现行文件里一行不留（[Google 文档准则 L48-49][gg-dead]）。
- **取舍：** 比在文件里留注释难一眼看见，要求提交说明写清楚来由。

---

## 三、能用程序守的条件：真正在跑的做法与效果

| 自动检查手段 | 谁真这么做（一手出处） | 实际效果与踩过的坑 |
| :- | :- | :- |
| **长度 / 容量硬预算**<br>（超了截断、降级或拦合入） | **Codex** 默认项目说明链总上限 32 KiB，超了截断并跳过子目录说明（[mod.rs L284][cx-cap]、[测试 L706、L1368][cx-trunc]）；**Antigravity** 单份规则限 24 KB，常驻总预算 2 万 token，超了自动把大文件降级成一行路径加简介（[规则文档 L148-152][agy-rules]）；**Claude Code** 自动记忆只读前 200 行或 25 KB（[文档][cc-mem]）；本仓库章程限 150 行（[ADR 0008][adr-0008]）。 | AI 客户端静默截断或降级有隐患：末尾或子目录的重要规矩会悄悄失效。放进 CI 直接报错拦合入，才能逼出「一进一出」（想加新行先删改旧行或升格成程序）。 |
| **负责人 + 到期复核提醒**<br>（`last_reviewed_on` + `review_in`） | **英国政府 GDS（GOV.UK）** 在 `tech-docs-gem` 每页开头写负责人、上次核对日和保鲜期（如 `6 months`），到期后页面底部亮红框提醒读者，并由机器人 `tech-docs-monitor` 每个工作日在群里催负责人（[配置文档 L10-61][gds-expiry]、[巡检说明 L14-38][gds-review]）。 | 红框提醒读者防误导很管用；但按日历死催有明显副作用——代码没变也到期催，页面一多大家容易麻木，只改日期应付差事。按「关联代码改了但文档没动」触发更准。 |
| **从同一份源头自动生成 + 死链/真假引用检查** | **Rust `rustdoc`** 把文档里的例子当测试真跑，并用 `broken_intra_doc_links` 拦死链（[rustdoc 手册][rustdoc]）；**Stripe Markdoc** 校验文档里的参数和标签结构（[Markdoc][markdoc]）；**OpenAI** 自动生成数据库字典放进 `docs/generated/` 并用 CI 查交叉链接（[工程博客][oa-harness]）；`lychee` 扫死链（[仓库][lychee]）；本仓库已定接口文档从 Zod 清单生成（[ADR 0010][adr-0010]）。 | **投入产出比最高、几乎零误报：** 提到的文件路径、命令选项、工单号一旦改名或关掉，CI 当场指出来（本仓库 `check-stopgap.ts` 查未关工单即属此类）。注意外网链接偶发抽风，宜与仓库内引用分开跑。 |
| **术语统一、禁用词与重复内容检查** | **Vale**（[官网][vale]）被 GitLab、GDS、Google 风格包用来在 CI 查禁用词和术语不一致；**jscpd**（[仓库][jscpd]）支持按词元扫 Markdown 整段抄写；本仓库已有 `check-glossary.ts` 和 `check-adr.ts`。 | 查专有名词统一、明确禁用词、原样复制粘贴很稳；但机械查重抓不住「同一条规矩换个说法在两处各写一遍」的语义重复（后者得靠下面的 AI 审计或单点引用规矩管），且文风偏好设成硬错会产生大量噪音。 |
| **AI 后台巡检过期与冲突条文**<br>（只提草稿，人拍板） | **OpenAI** 定时跑「文档园丁（doc-gardening）」任务，对照真实代码扫过期文档并直接开小修改 PR（[工程博客][oa-harness]）；**Claude Code** v2.1.283+ 带 `/doctor prompt-audit`，专查旧模型废话、失效路径和互相矛盾的规则（[文档][cc-mem]）；**Gemini CLI** 自动记忆与 **Antigravity** `/learn` 都规定「优先改旧文件不新建重复文件，先出提案等人点头」（[auto-memory L78-86][gm-mem]、[learn L15-16][agy-learn]）。 | 省掉了人工通读对账的苦力，又用「只提草稿不直接改」挡住了 AI 乱删要紧规矩的风险；代价是要花巡检 token。 |

---

## 四、给 AI 读的文档：官方建议与「越写越长反而变差」的实测

### 1. 各家官方对常驻说明的长度与拆分建议

- **Anthropic（Claude Code）：** 单份 `CLAUDE.md` 明确建议控制在 **200 行以内**，原话「文件越长越占上下文，遵循度越低」。特别提醒：用 `@路径` 导入别的文件在启动时会一起展开，**只管分文件排版，一点不省上下文**；真正省空间的是把局部规矩放进 `.claude/rules/` 并标明适用的文件路径，只有摸到那块代码时才加载（[Claude Code 文档][cc-mem]）。
- **OpenAI（Codex 与内部实践）：** 百万行代码团队试过「一份大而全的 `AGENTS.md`」，总结了四个必败原因：挤占干活上下文、处处是重点等于没重点、瞬间腐烂成死规矩坟场、一整坨没法做自动核对；最终改成 **约 100 行的目录地图**，需要细看哪块再去翻 `docs/` 下对应的文件（[OpenAI 工程博客][oa-harness]）。Codex 客户端里根目录文件要是把 32 KiB 预算吃光，子目录的局部说明会被直接跳过（[测试源码 L1368][cx-trunc]）。
- **Google（Gemini CLI 与 Antigravity）及 Cursor / Grok Build：** Cursor 早期也吃过单一 `.cursorrules` 越塞越肿的亏，后来与 Gemini CLI、Antigravity 一样改成多文件分流：把规则拆成「每轮必带的极短全局底线」和「按子目录、文件后缀（`glob`）或一句话简介（`model_decision`）按需激活的局部规则」（[gemini-md L13-35][gm-md]、[Antigravity 规则文档 L71-104][agy-rules]、[Grok Build 规则文档][gk-custom]）。
- **各家对删减条文的共同金标准：** 「删掉这一句，AI 会不会做错？不会就删。」代码里、`package.json` 里、`--help` 里一查就有的东西不抄进文档，别把单次偶然故障写成永久全局铁律（详见本仓库第 20 号工单调研 `docs/research/skill-design.md` 第 3 节）。

### 2. 「越写越长反而让 AI 表现变差」的五组公开实测

1. **`AGENTS.md` 实测不提效反涨价 20%（ETH Zurich 等，2026，[arXiv:2602.11988v3][eth-agents]）：** 在 SWE-bench Lite 和带真实说明文件的仓库集 CTXbench 上测了 Sonnet 4.5、GPT-5.2、GPT-5.1 mini、Qwen3-30B 四款模型。自动生成的说明文件在 8 组里有 5 组让解决率下降（平均 `-0.5%` 到 `-2%`），推理费用却显著上涨 **20%～23%**；人工手写的说明平均也只微涨 `+2.4%`（统计不显著，且在 Claude Code 上无提升），费用最多涨 **19%**。查运行轨迹发现：大家最常写的「代码库目录概览」根本没帮 AI 少走弯路（甚至让小模型反复重读说明），而宽泛的要求让 AI 多跑了大量无关搜索和测试。
2. **反过来，只写「非标准命令和真坑」真能省时省钱（Lulla 等，2026，[arXiv:2601.20404v2][eff-agents]）：** 在 10 个仓库、124 个真实 PR 上对比有无精简 `AGENTS.md`，在完成度相当的前提下，中位耗时缩短 **28.64%**、输出 token 减少 **16.58%**。**两篇实测合在一起正好划清界限：** 抄目录结构和场面话纯属添乱烧钱；只写代码里看不出来的专用命令和特殊约束才真管用。
3. **指令条数一多，最强模型也漏做（IFScale，2025，[arXiv:2507.11538][ifscale]）：** 测了七家 20 款前沿模型同时守 10 到 500 条指令的能力。随着条数增加，所有模型准确率都在掉，叠到 500 条时最强模型也只有 **68%** 准确率；推理模型到临界点会断崖下跌，且普遍顾头不顾尾。
4. **窗口再大也挡不住「上下文腐烂」和「中间盲区」：** Chroma 2025 年固定题目难度测了 18 款前沿模型（含 Claude 4、GPT-4.1、Gemini 2.5），远没碰到窗口上限时，输入越长表现越差，尤其是混入长相近似但无关的条文时干扰最重（[Context Rot 报告][chroma-rot]）；Levy 等实测同一道推理题只把无关背景拉长到几千 token，推理准确率就显著下滑（[arXiv:2402.14848][levy-tokens]）；Liu 等证实长文本中间段最容易被模型忽略（[arXiv:2307.03172][lost-middle]）。
5. **常驻短索引完胜冗长或闲置技能（Vercel，2026-01，[官方评测博客][vc-eval]）：** 8 KB 的紧凑常驻索引拿到 **100%** 通过率；而挂着没用上的技能反而让测试通过率从不给文档的 63% 掉到 **58%**。

---

## 五、收束：来一条新经验时，它该去哪？

把上面所有经过验证的做法串成一套**按顺序过筛的分流漏斗**——每来一条踩坑教训、新规矩、新决定或调研结论，从第 1 步往下问，命中就停：

```mermaid
flowchart TD
    A["新来一条经验、规矩或决定"] --> B{"1. 不写它人或 AI 会做错吗？是否一查就知或单次偶然？"}
    B -- "不会做错 / 一查就知 / 单次偶然" --> Z1["不进常设文档（过程留在原工单或 PR 即可）"]
    B -- "真会再犯或影响以后" --> C{"2. 能不能改成代码结构、类型、自动检查或测试拦住？"}
    C -- "能" --> Z2["写成代码或检查（报错带改法）加测试；现行说明不写，有旧叮嘱就删"]
    C -- "不能（要动脑子判断或取舍）" --> D{"3. 是当初为什么这么定的依据，还是以后干活要守的规矩？"}
    D -- "来龙去脉 / 调研依据 / 拍板历史" --> Z3["进冷层（只追加、平时不读）：ADR、decisions.md 或 docs/research/"]
    D -- "以后干活要守的现行判断" --> E{"4. 每次开工都会撞上，还是只碰某块目录或某类活才用？"}
    E -- "局部目录或特定活才用" --> Z4["进按需层（子目录说明、路径规则或技能）；热层只留一行目录指针"]
    E -- "全仓库每次开工都得守" --> Z5["进热层（AGENTS.md / 章程）：优先改旧条文；满额先合并或升格成检查腾地方"]
```

### 每种去向的出处速查

- **第 1 步「不记」：** 删除无差别常识与环境可查信息（[Anthropic / OpenAI 技能准则][ob-skill]、[ETH 实测反例][eth-agents]）；单次故障不过拟合为全局铁律（[OpenAI 新版技能指南][ob-skill]）。
- **第 2 步「变检查并删旧字」：** 规矩升格成带修复提示的自动检查（[OpenAI 工程博客][oa-harness]、[ADR 0004][adr-0004]、[Claude Code 钩子建议][cc-mem]、[Google SRE 复盘][gg-sre]）。
- **第 3 步「进冷层」：** 只追加决定记录与被取代标记（[Nygard ADR][nygard]、[adr-tools][adr-new]）、设计与调研归档不当现行说明（[Google 文档准则 L118-122][gg-bp]、[OpenAI 已完成计划归档][oa-harness]）。
- **第 4 步「进按需层 + 热层留一行指针」：** 百行目录地图加渐进披露（[OpenAI 工程博客][oa-harness]）、路径条件规则（[Claude Code `.claude/rules/`][cc-mem]、[Antigravity `glob` / `model_decision`][agy-rules]、[Gemini CLI 子目录按需加载][gm-md]）、8 KB 常驻索引实测（[Vercel 评测][vc-eval]）。
- **第 5 步「进热层并守容量上限」：** `CLAUDE.md` 200 行内（[Claude Code 文档][cc-mem]）、`AGENTS.md` 约 100 行（[OpenAI 工程博客][oa-harness]）、优先改旧条文而非新增重复内容（[Antigravity `/learn` L15][agy-learn]）、盆栽式修剪与版本历史兜底（[Google 文档准则 L19-20、L48-49][gg-bp]）。

### 对照工单里点名的四个现状：行业做法各自的取舍

以下只摆事实与利弊，供交办人拿主意（[ADR 0002](../adr/0002-new-project-orcboard-as-reference.md)）：

1. **`docs/decisions.md` 一天 33 条、只增不减：** 按冷热分层看，它属于典型的「冷层决定流水账」。只要**不让每个 AI 开工都通读它**，只增不减并不会拖慢日常干活；它的真正风险是长到几百条后，人或「对接」角色想查「某件事最新定的是什么」得从头顺着「取代第几条」往后翻。业界的补法有两种：① 给流水账配一份只留现行结果的短快照（如按主题分的现行总览，推翻旧决定时同步改快照）；② 在被推翻的旧条目开头顺手补一个「已被第 N 条改写」的路标（与 `adr-tools` 回写旧页状态的做法一致，不删原文但防误读）。
2. **`docs/research/` 下单篇 1700 多行：** 调研报告也是「拍板前的证据冷档」，拍完板提炼进 ADR 或决定后，平时干活根本不读它，长一点不伤日常运行；痛点在**交办人拍板时看不完**。做法一是像本次工单这样定死「开头一页最要紧事实 + 正文行数上限 + 细账放链接或附录表」；做法二是大调研拆成「几百行主结论 + 按子题分开的原始测量表」。
3. **`AGENTS.md` 每来一条规矩加一行，所有 AI 开工必读：** 这正是 ETH 实测和 OpenAI、Anthropic 一致警告的「热层膨胀重灾区」。已经能写成脚本拦住的（如提交前钩子、过渡记号、禁用词），升格完即可不在里面长篇叮嘱；只跟写工单、写领域词有关的细则，按 OpenAI「百行目录地图」做法只留一行路径指针；再给 `AGENTS.md` 本身像章程一样设一道 CI 行数预算，超了逼着先合并或升格成检查，就能从机制上止住只增不减。
4. **角色章程限 150 行、CI 检查（[ADR 0008][adr-0008]），避免重蹈上一版万行技能覆辙：** 这条和 Anthropic（`CLAUDE.md` 200 行内）、OpenAI（`AGENTS.md` 约 100 行、动手的事归工具）完全同向。唯一要防的副作用是：以后有人为了凑够 150 行过 CI，用 `@导入` 把大段字藏进子文件里照样每次全量展开（Claude Code 和 Antigravity 的展开式导入都会算进实际上下文），或者把原本该升格成后台命令检查的硬规矩硬塞进按需技能里——CI 查章程行数时连同展开后的总大小一起算，就能堵住这个绕法。

---

## 核实过的源码仓库版本（2026-12-06）

| 仓库 | 提交 | 用到的部分 |
| :- | :- | :- |
| `google/styleguide` | `a5b696aa` | `docguide/best_practices.md`、`docguide/philosophy.md` |
| `alphagov/tech-docs-gem` | `b7b4fd41` | 页面到期参数、负责人与 `tech-docs-monitor` 巡检机制 |
| `npryce/adr-tools` / `adr/madr` | `b3279baf` / `0aeec91a` | `adr-new` 取代链回写与 MADR 状态模板 |
| `openai/codex` | `57a86aa4` | `DEFAULT_PROJECT_DOC_MAX_BYTES`（32 KiB）与超额截断跳过逻辑 |
| `google-gemini/gemini-cli` | `8ba1fdb2` | `GEMINI.md` 三层按需发现与自动记忆审批收件箱 |

[gg-bp]: https://github.com/google/styleguide/blob/a5b696aa46826e861746154ae23887c02e18d63b/docguide/best_practices.md#L11-L136
[gg-dead]: https://github.com/google/styleguide/blob/a5b696aa46826e861746154ae23887c02e18d63b/docguide/best_practices.md#L34-L51
[gg-sre]: https://sre.google/sre-book/postmortem-culture/
[dt-home]: https://diataxis.fr/
[dt-work]: https://diataxis.fr/how-to-use-diataxis/
[nygard]: https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions
[adr-new]: https://github.com/npryce/adr-tools/blob/b3279baf9be2207d1a4f4bbd608fd0b591c72aee/src/adr-new#L22-L26
[madr-tpl]: https://github.com/adr/madr/blob/0aeec91ad7d208ecc1e8244b4d8b73ee11aeb26d/template/adr-template.md#L3
[gl-usage]: https://handbook.gitlab.com/handbook/about/handbook-usage/
[gl-maint]: https://handbook.gitlab.com/handbook/about/maintenance/
[gds-expiry]: https://github.com/alphagov/tech-docs-gem/blob/b7b4fd41d2ec1ccf33c4b4d8aade6490f4b9b69c/documentation/source/configure_project/page_expiry_and_review/index.html.md.erb#L10-L61
[gds-review]: https://github.com/alphagov/tech-docs-gem/blob/b7b4fd41d2ec1ccf33c4b4d8aade6490f4b9b69c/documentation/source/maintain_project/review_content/index.html.md.erb#L14-L38
[oa-harness]: https://openai.com/index/harness-engineering/
[cx-cap]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/config/mod.rs#L284
[cx-trunc]: https://github.com/openai/codex/blob/57a86aa4a619b4df16421777106c529f88d16776/codex-rs/core/src/agents_md_tests.rs#L706-L1369
[cc-mem]: https://code.claude.com/docs/en/memory
[gm-md]: https://github.com/google-gemini/gemini-cli/blob/8ba1fdb293b6647f5f66a0a2fe91cb590d16b6f6/docs/cli/gemini-md.md#L13-L35
[gm-mem]: https://github.com/google-gemini/gemini-cli/blob/8ba1fdb293b6647f5f66a0a2fe91cb590d16b6f6/docs/cli/auto-memory.md#L78-L86
[agy-rules]: https://antigravity.google/docs/rules
[agy-learn]: https://antigravity.google/docs/commands/learn
[gk-custom]: https://docs.grok.com/build/agents-window/learn/customizing-agents
[eth-agents]: https://arxiv.org/abs/2602.11988
[eff-agents]: https://arxiv.org/abs/2601.20404
[ifscale]: https://arxiv.org/abs/2507.11538
[chroma-rot]: https://research.trychroma.com/context-rot
[levy-tokens]: https://arxiv.org/abs/2402.14848
[lost-middle]: https://arxiv.org/abs/2307.03172
[vc-eval]: https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals
[rustdoc]: https://doc.rust-lang.org/rustdoc/write-documentation/documentation-tests.html
[markdoc]: https://markdoc.dev/docs/validation
[lychee]: https://github.com/lycheeverse/lychee
[vale]: https://docs.vale.sh/
[jscpd]: https://github.com/kucherenko/jscpd
[adr-0004]: ../adr/0004-no-stopgaps-rules-enforced-by-programs.md
[adr-0008]: ../adr/0008-role-charters.md
[adr-0010]: ../adr/0010-one-contract-cli-for-ai.md
[ob-skill]: https://github.com/ng-technology-llc/orca-board/issues/20
[ob-potato]: https://github.com/ng-technology-llc/orca-board/issues/36
