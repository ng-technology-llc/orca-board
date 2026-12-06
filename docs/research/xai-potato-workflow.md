# xAI 的「Potato」（Lauren Tan）和她的 AI 工作流程

整理日期：2026-12-06。对应工单第 36 号。本文只记公开一手材料里的事实与两边做法的取舍对照，不替交办人定功能、不定方案（ADR 0002）。

## 一句话结论

1. **身份确认无误：** 外面讨论的「xAI 那边的 Potato」不是内部产品代号，而是工程师 **Lauren Tan** 的网名 **`@poteto`**（读音同 potato，连大会官方字幕都直接听写成 `Potato`）。她目前在 **SpaceX Super Intelligence（简称 SpaceXSI，与 `@xai-org` 同属 Grok 体系）** 担任 Principal Engineer，在 **Grok Bot** 核心团队干活；她把自己日常指挥 AI 写代码的技能包开源成了 **`pstack`**（全称 poteto-stack）。
2. **她最核心的经验不是「一次开多少个 AI」，而是先后顺序：** 先花几个月把代码库本身改造成「AI 不容易犯错、犯错当场报错、改完能自己跑程序验真假」的环境，再上批量并发和夜间无人值守；顺序反过来，开再多 AI 也只是更快地产出垃圾、白烧 token。
3. **她管教 AI 靠「信任倒金字塔」：** 同样的错绝不在说明文档里反复叮嘱，而是优先改代码结构让错事写不出来，其次加自动检查并让报错文字直接指明正确写法，再次写测外部行为的测试，实在没法用程序查的判断最后才写文字；团队甚至禁掉了 99% 的代码注释，防后来的 AI 把前人留下的凑合做法和免责借口到处照抄。
4. **和 orca-board 已定做法（ADR 0004–0010）大方向高度一致：** 规矩用程序守、开工前先用大白话对清意图、写代码的不能自己判过、查人的和被查的换不同厂家的模型盲审、每次派活默认起新 AI、不让一堆技能简介常驻撑爆上下文、验收看截图和录像不逐行读代码改动，两边全都想到一块去了。
5. **两边最大的路线差异在「谁来盯场」和「遇到分岔问不问人」：** 她背靠原厂充裕的 token 额度，用 `/loop 1h` 定时叫醒主控 AI 巡检，并让工人在可逆的事上一律自己拍板不问人、靠单月上万张小改动的约 0.5% 回滚率兜底；orca-board 给每个人在自己机器上装一套，定的是「定时的东西只叫代码、只靠事件叫醒 AI、固定接力归代码」（ADR 0007、0009）以及「计划先点头、工人拿不准问规划」，更省日常额度，也更防新功能一开始就跑偏。

---

## 一、身份确认：「Potato」是谁、和 xAI 是什么关系

### 1. 主角核实

- **人名与网名：** **Lauren Tan**，GitHub 与 X 账号均为 **`@poteto`**（[GitHub 主页](https://github.com/poteto)、[X 主页](https://x.com/poteto)）。`poteto` 读音和英文 `potato` 一样；她在 2026 年 11 月 11 日 AI Engineer CODE 大会主会场演讲开场自我介绍时说「My name is poteto, also known as Lauren」，官方演讲页的自动字幕直接写成了 `My name is Potato, also known as Lauren`（[大会演讲页 1:01:06 与 1:18:33](https://ai.engineer/code/2026/talks/lauren-tan)）。
- **所属机构与履历：** 她曾任 Netflix 工程负责人、Meta 的 React Compiler 核心团队成员，后加入 Cursor；目前在 **SpaceX Super Intelligence（SpaceXSI）** 任 Principal Engineer，做 **Grok Bot** 和客户端底座框架 **Dune**（[AI Engineer 讲者页](https://ai.engineer/speakers/lauren-tan)、[Grok Bot 1.0 官方发布页页脚 `© 2026 SpaceX Super Intelligence LLC`](https://grok.com/news/grok-bot-1-0)）。她的 GitHub 资料组织栏填的是 `@xai-org`，而 Grok 官网在 2026 年 11 月 30 日发布了《Cursor is now Grok Build》（[Grok Bot 1.0 页面底部动态栏](https://grok.com/news/grok-bot-1-0)），所以外界常把她称作 xAI 或 SpaceXSI 的「Potato」。
- **以她网名命名的工具：** 她在 2026 年 5 月把日常自用的 AI 工程技能包 **`pstack`**（主命令叫 `/poteto-mode`，子代理叫 `poteto-agent`）放进 `cursor/plugins` 公开仓库（[AI Engineer 讲者页](https://ai.engineer/speakers/lauren-tan)），这套插件同时也收录在 xAI 官方插件市场索引里（[`xai-org/plugin-marketplace@d6efabf` 的 `.grok-plugin/marketplace.json#L284-L295`](https://github.com/xai-org/plugin-marketplace/blob/d6efabf/.grok-plugin/marketplace.json#L284-L295)）。

### 2. 同名但无关的公开条目（供排除）

广搜时还能见到两个真带 `Potato` 字样的公开项目，但都和上面这套研发工作流程无关：

- **`solanum-xai/grok-potato`：** GitHub 个人账号在 2026-01-13 建的硬件实验仓库（2 颗星），用视觉模型自动给真土豆浇水（[仓库主页](https://github.com/solanum-xai/grok-potato)）。
- **`Potato.ai`：** 做生物与化学实验室自动化的独立创业公司，和软件编程无关（[官网](https://potato.ai)）。

### 3. 本次核对的一手公开材料清单

- **大会演讲（2026-11-11 现场，2026-11-14 官方视频）：** AI Engineer CODE 2026 主会场演讲《All Code Is Slop (Except Mine)》，含官方整理长文、时间戳字幕稿与录像（[大会专页](https://ai.engineer/code/2026/talks/lauren-tan)、[YouTube 官方录像](https://www.youtube.com/watch?v=O_zcc6Xl12g)）。
- **深度播客访谈（2026-12-03）：** Latent Space 专访 Lauren Tan 与同事 Matt Palmer《Deep Dive on Grok Bot 1.0》（YouTube 标题《Why AI Agents Are Turning Into Bots》），时长 63 分钟，附完整时间轴字幕文件（[播客专页](https://latent.space/p/deep_dive_on_grok_bot_1_0_lauren_tan_matt_palmer_spacexsi/)、[完整 VTT 字幕稿](https://rss.beehiiv.com/podcasts/transcriptions/01a23f49-35b8-7e4b-966e-e7154afe9eb1.vtt)、[YouTube 录像](https://www.youtube.com/watch?v=wyM8cSv85hk)）。
- **其他本人出镜访谈：** Peter Yang 访谈 Lauren Tan 与设计师 Peng Zheng 展示团队自用的 14 个 Grok Bot（2026-09-27，[YouTube](https://www.youtube.com/watch?v=xZ5TEaleUdg)）；Matt Pocock 直播对谈 Lauren Tan 怎么靠 AI 单月合入数千张 PR（2026-10-02，[YouTube](https://www.youtube.com/watch?v=MN9dGgmLyso)）。
- **官方产品页（2026-11-11）：** 《Introducing Grok Bot 1.0》（[Grok 官方新闻页](https://grok.com/news/grok-bot-1-0)）。
- **本人维护的一手开源仓库：**
  - `cursor/plugins` 下的 `pstack/`（提交 `ab87fbc`，2026-12-05，[目录主页](https://github.com/cursor/plugins/tree/ab87fbc/pstack)）；
  - `poteto/verification-skill-example`：大型桌面软件本地验证技能与功能地图样板（提交 `d5abe70`，2026-07-30，[仓库主页](https://github.com/poteto/verification-skill-example)）；
  - `poteto/how`：拆解代码架构并请多模型挑毛病的技能（提交 `b1ef429`，2026-04-14，[仓库主页](https://github.com/poteto/how)）；
  - `poteto/noodle`：她更早用 Go 写的本地多阶段技能编排器（提交 `82d2921`，2026-03-19，[仓库主页](https://github.com/poteto/noodle)）；
  - `poteto/brainmaxxing`：她早期给 Claude Code 做的持久记忆与原则库（提交 `ec4d8e4`，2026-02-27，[仓库主页](https://github.com/poteto/brainmaxxing)）。

---

## 二、她的 AI 工作流程拆解

她在演讲里报过两组实测数字：2026 年 10 月她个人向生产环境合入了约 3,000 张 PR，整个 Grok Bot 团队（当月共 227 人提交过至少一张 PR）合入了约 11,000 张 PR，每天发一个稳定版；其中新功能不到 20%，80% 以上是修问题、提性能、打磨细节，PR 回滚率稳定在 0.5% 左右，客户端启动、打字、切换对话的速度反而比刚发布时更快（[大会演讲页 1:02:08、1:15:02–1:16:15](https://ai.engineer/code/2026/talks/lauren-tan)；[Latent Space 字幕 00:15](https://rss.beehiiv.com/podcasts/transcriptions/01a23f49-35b8-7e4b-966e-e7154afe9eb1.vtt)）。支撑这套产出的具体做法分五块：

### 1. 怎么指挥多个 AI：先修好「单机内环」，再放大「并发外环」

- **铁律是「先做深，再做快」：** 她花了整整 6 个月打磨周围环境才敢放开跑。她的原话是：如果单个 AI 写代码的内环本身就在产凑合代码（slop），在外面套一层自动化循环只会产更多垃圾，还得拿越来越多的 token 去填坑（[`pstack/README.md#L5-L9`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/README.md#L5-L9)；[大会演讲页 1:03:09、1:16:35–1:17:28](https://ai.engineer/code/2026/talks/lauren-tan)）。
- **单件活的总入口（`/poteto-mode`）：**
  - **第一句先复述意图：** AI 收到指令后的第一个动作，必须用自己的话复述目标和能达到目标的最小改动；派给子 AI 的简报、PR 说明、最终汇报第一句也必须写目标（[`pstack/skills/poteto-mode/SKILL.md#L19`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/SKILL.md#L19)）。她在 2026-12-03 访谈里专门点名自己现在最爱用的就是只有一句话的 `/in-your-own-words` 技能——因为模型写代码已经很强，眼下最大的瓶颈变成了「它到底听懂你要什么没有」，放出去跑几小时前先对清意思最划算（[`pstack/skills/in-your-own-words/SKILL.md#L1-L7`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/in-your-own-words/SKILL.md#L1-L7)；[Latent Space 字幕 00:17–00:18](https://rss.beehiiv.com/podcasts/transcriptions/01a23f49-35b8-7e4b-966e-e7154afe9eb1.vtt)）。
  - **按活套剧本、能试就不问：** 主对话把任务匹配到 22 套现成剧本之一（查问题、修故障、查性能、新功能、重构、做原型、自动巡航等），先把步骤拷进待办清单；碰到拿不准的技术分岔，能跑个小试验测出来的就直接动手试，不来回问人（[`pstack/skills/poteto-mode/SKILL.md#L21`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/SKILL.md#L21)、[`#L106-L110`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/SKILL.md#L106-L110)）。
  - **可逆的事直接干，收不回来的事必停：** 写代码、拆任务、更新工单这类能撤回的事直接做完给结果；强推共享分支、上线部署、删数据、给外部发消息这类收不回来的事，必须停下等人确认（[`pstack/skills/poteto-mode/SKILL.md#L74-L82`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/SKILL.md#L74-L82)；[`pstack/skills/poteto-mode/worker.md#L7`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/worker.md#L7)）。
- **过夜批量队列（`Autopilot-stack` 与 `Autopilot-full`）：**
  - 一串互不依赖的任务全部直接从主干并行切出，**绝不把 PR 一层叠一层**，保证每张单能独立合入、互不拖累（[`pstack/skills/poteto-mode/playbooks/autopilot-full.md#L13`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/playbooks/autopilot-full.md#L13)）。
  - 分两档自主权：`Autopilot-stack` 只做到验证通过、摆好一排带证据的 PR 等人睡醒自己合；`Autopilot-full` 在获得授权后连合入一起做完（[`pstack/docs/guide/07-overnight.md#L76-L86`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/docs/guide/07-overnight.md#L76-L86)）。
  - **定时巡检与卡死替换：** `Autopilot-full` 启动后设 `/loop 1h` 每隔一小时巡检一次。主控 AI 不信子 AI 嘴上报的状态文字，只查真实留痕（有没有推送分支、有没有写决策记录、运行时间超没超过同类任务以往的卡死线）；发现真卡死了当场起个新 AI 顶替，不等旧的慢慢停；一轮下来对人没新变化就保持安静不打扰（[`pstack/skills/poteto-mode/playbooks/autopilot-full.md#L12`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/playbooks/autopilot-full.md#L12)、[`#L22`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/playbooks/autopilot-full.md#L22)）。她还特意提醒：千万别给循环设「干满 4 小时」这种时间条件，否则睡醒只会看到 4 小时的空转动作，必须给一个能判过或不过的明确终点（[`pstack/docs/guide/07-overnight.md#L120`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/docs/guide/07-overnight.md#L120)）。
- **多项目并行与事件触发流水线：**
  - 大块头工作按主题各开一个云端项目（新功能一个、性能攻坚一个、清技术债一个），每个项目放一个常驻协调 AI，协调员自己不写代码，专门指挥跑在云虚拟机里的后台子 AI（[`pstack/docs/guide/07-overnight.md#L96-L104`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/docs/guide/07-overnight.md#L96-L104)）。
  - 针对群聊报障和每次发版，搭了自动流水线（如 `pstack` 自带的 `benny` 报障包，以及发版后自动起云端项目像真人一样全量乱点找错并自动提修复 PR）：拆成「分拣 → 复现 → 修复 → 验证」，规矩是**每一站都有权直接叫停整条线**（比如判定本来就该这样、复现不出来、或者改起来太危险），而且每一站交接都得附截图和录像，让人不用看代码就能先确认修对地方没有（[`pstack/docs/guide/07-overnight.md#L113-L119`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/docs/guide/07-overnight.md#L113-L119)；[`pstack/automations/benny/README.md#L1-L5`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/automations/benny/README.md#L1-L5)；[大会演讲页 1:17:45–1:18:08](https://ai.engineer/code/2026/talks/lauren-tan)）。

### 2. 怎么分工：写代码的和判过的不共戴天，默认每次换新 AI

- **写代码的绝不能自己合入：** 在无人值守队列里，主控 AI 只掌管裁判权、不直接管 PR；每张 PR 有一个负责到底的工人 AI，但**任何工人都不准凭自己的判断合入**，必须由另一组从没碰过这段代码的独立验证 AI 跑过真实界面和门禁、给出干净结论后才准合入；哪怕工人想放宽某条门禁或加白名单，也得先有验证员证明，再由主控 AI 重新复核签字（[`pstack/skills/poteto-mode/playbooks/autopilot-full.md#L3`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/playbooks/autopilot-full.md#L3)、[`#L14`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/playbooks/autopilot-full.md#L14)、[`#L20`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/playbooks/autopilot-full.md#L20)）。
- **默认每次起全新子 AI，不恋旧对话：** 无论是打回修改、追加要求、重试失败任务还是做队列里的下一张单，默认一律起一个全新的子 AI，把最初的简报、后来的历次指令、上一任留下的报告和分支名一并塞给它；只有旧 AI 手里攥着挪不走的重资产（未提交改动或正跑着的进程）时才接着用旧的（[`pstack/skills/poteto-mode/SKILL.md#L100`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/SKILL.md#L100)；[`pstack/agents/poteto-agent.md#L3`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/agents/poteto-agent.md#L3)）。
- **专门干脏活和唱反调的角色：**
  - **`poteto-agent`（主力工人）与 `worker.md`（工人底线）：** 所有被派出去干活的 AI 第一件事必须先读 `worker.md` 和 `poteto-mode`，明确「你是在替最终操作者干活，不是替给你写派工单的上级 AI 干活」，不准私自加戏加门禁，PR 正文限 40 行以内，长表格和运行日志另放文件或留言（[`pstack/agents/poteto-agent.md#L10`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/agents/poteto-agent.md#L10)；[`pstack/skills/poteto-mode/worker.md#L1-L11`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/worker.md#L1-L11)）。
  - **`comment-sicko`（专职删注释挑刺员）：** 提交审查前专门放出来扫改动，把解释凑合做法的注释、`eslint-disable`、`@ts-ignore` 全标出来，可疑代码打上 `MUST KILL` 记号留给别人重构，它自己绝不动手改业务代码（[`pstack/agents/comment-sicko.md#L12-L32`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/agents/comment-sicko.md#L12-L32)）。
  - **`/arena`（多模型赛马）与 `/interrogate`（多模型找茬）：** 拿不准的设计让不同厂家的模型各自在独立工作目录做一版，请**另一家厂商**的裁判盲评挑底子、再手工嫁接其他家的亮点；审查改动时放几家不同模型专门去「把这段代码跑崩」，**只有真跑出失败结果的问题才留，光动嘴挑风格、命名或假想风险的一律扔掉**（[`pstack/skills/arena/SKILL.md#L20-L40`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/arena/SKILL.md#L20-L40)；[`pstack/skills/interrogate/SKILL.md#L9-L25`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/interrogate/SKILL.md#L9-L25)）。
- **多人多 Bot 混聊的实话：** 她平时养着 10 到 15 个常驻 Grok Bot，也试过让自己的 Bot 在群里直接找同事的 Bot 商量接口、合提一张 PR；但她直言「能跑通但还不算顺」，因为眼下的模型**对身份认不准**（搞不清群里谁在说话、谁的话更有分量），这块眼下还得靠外面的底座程序硬补（[Latent Space 字幕 00:32–00:34](https://rss.beehiiv.com/podcasts/transcriptions/01a23f49-35b8-7e4b-966e-e7154afe9eb1.vtt)）。

### 3. 怎么审查和验收：把规矩压进代码，审查只看证据不盯代码行

- **信任倒金字塔（把每次纠错变成以后再也犯不了的硬规矩）：**
  她提出「代码库本身是 AI 最大的输入」，就像一座花园——里面只要留着一处凑合补丁或废弃写法，下一个进来的 AI 只看局部文件，就会把它当成标准模板抄得到处都是（[大会演讲页 1:03:27–1:06:20](https://ai.engineer/code/2026/talks/lauren-tan)；[`pstack/skills/correct/SKILL.md#L9-L11`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/correct/SKILL.md#L9-L11)）。所以只要同一类错犯过两次，`/correct` 和 `/no-prose` 要求按四层从硬到软处理（[`pstack/skills/correct/SKILL.md#L15-L23`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/correct/SKILL.md#L15-L23)）：
  1. **改架构和目录：** 给每份状态留唯一归宿、每件事留唯一做法，删掉旧写法。比如在客户端底座 Dune 里直接建 `electron-main`（后台进程）和 `electron-renderer`（画界面的进程）两个顶层目录，用目录名把边界摆在明面上（[大会演讲页 1:07:34–1:08:18](https://ai.engineer/code/2026/talks/lauren-tan)）。
  2. **加类型和自动检查，报错直接写明正解：** 凡是容易用错的接口（如 React 的 `useEffect`）直接在产品代码里禁掉，只准底座内部用；跨目录乱引直接由依赖检查拦下，并且**报错文字必须点名该改用哪个文件、类型或函数**（[大会演讲页 1:06:50–1:07:32、1:10:20–1:10:33](https://ai.engineer/code/2026/talks/lauren-tan)；[`pstack/skills/correct/SKILL.md#L20`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/correct/SKILL.md#L20)）。
  3. **测外部看得到的行为：** 删掉那种「功能坏了还绿着、内部挪个位置就红了」的假测试（[`pstack/skills/correct/SKILL.md#L21`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/correct/SKILL.md#L21)）。
  4. **文字规矩垫底：** `AGENTS.md` 和技能里只留程序查不了的判断；已经有代码或检查守住的条文，必须从文档里彻底删掉，不留重复废话（[`pstack/skills/no-prose/SKILL.md#L21-L24`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/no-prose/SKILL.md#L21-L24)）。
- **禁掉 99% 的注释：** 她在旧项目里发现，AI 喜欢用定时器去糊架构冲突，然后在旁边写一大段注释解释「为什么这里不得不这么凑合」；这种注释没有任何约束力，反而成了后来 AI 跟着照抄的通行证，最后拖垮整个软件性能。因此 Grok Bot 团队禁掉了 99% 的注释，逼着要么改顺代码，要么写成报错提示（[大会演讲页 1:08:46–1:10:32](https://ai.engineer/code/2026/talks/lauren-tan)）。
- **审查对象从「逐行看代码改动」缩成「看验证证据」：**
  - **本地验证技能 + 功能地图（Feature Map）：** 给软件配一份按使用者视角拆开的地图（一个大桌面应用大约拆成 30 个小文件，每篇只写四件事：有什么子功能、人怎么点进去、怎么用控制命令驱动它、什么地方最容易假装成功骗过检查）。AI 改完哪块，只打开对应的那一两篇，拉起真程序跑通成功、取消、出错、重开后数据还在不在，截下画面和录像留档；清理测试现场时严禁按进程名乱杀，且证据文件必须留存下来（[大会演讲页 1:11:07–1:12:12](https://ai.engineer/code/2026/talks/lauren-tan)；[`poteto/verification-skill-example@d5abe70` 的 `README.md#L18-L37`](https://github.com/poteto/verification-skill-example/blob/d5abe70/README.md#L18-L37)；[`pstack/skills/create-verification-skill/SKILL.md#L30-L40`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/create-verification-skill/SKILL.md#L30-L40)）。
  - **形式化验证与状态流程图：** 对测试很难撞上的多设备并发和复杂算法，叠加 TLA+ 模型检查（查跨设备状态流转死胡同）、Lean 4 数学证明（证列表滚动不抖动）和 UI 属性测试（Bombadil）；再用 `/statechart` 把检查结果画成带日常词标签的 Mermaid 状态图，让拍板的人一眼看清允许哪些流转、哪条最短路径会出事，不用去啃生涩公式（[大会演讲页 1:12:16–1:14:42](https://ai.engineer/code/2026/talks/lauren-tan)；[`pstack/skills/statechart/SKILL.md#L7-L10`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/statechart/SKILL.md#L7-L10)、[`#L50-L59`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/statechart/SKILL.md#L50-L59)）。
  - **技能和文档自己也要过「双盲消融测试」：** 她的评测剧本和 `/no-prose` 会拿真实任务跑三组干净对照（带全套技能 vs 只带领域说明 vs 最简说明），先查后台原始记录确认实验组真打开了那份文件、对照组没偷看别的分支，抹掉分支名和模型名后交给**另一家厂商**的模型当裁判（因为她实测发现模型会偏袒同门师兄弟的写法）；拿不出明显提分证据的文档和技能直接删掉（[`pstack/skills/no-prose/SKILL.md#L28-L46`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/no-prose/SKILL.md#L28-L46)；[`pstack/skills/poteto-mode/playbooks/eval.md#L21-L24`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/playbooks/eval.md#L21-L24)；[Latent Space 字幕 00:26–00:27](https://rss.beehiiv.com/podcasts/transcriptions/01a23f49-35b8-7e4b-966e-e7154afe9eb1.vtt)）。

### 4. 怎么省 token、管上下文与算账

- **所有技能关掉自动注入，防描述撑爆窗口：** 她在访谈中指出，很多底座默认把所有技能的名字和简介塞进初始上下文，装到近百个技能时不仅占地方、会被随机截断，技能之间还会互相串味干扰。因此 `pstack` 里几乎所有技能都标了 `disable-model-invocation: true`，平时完全不进默认上下文，只有点名调用或主剧本按路径指名时才读进来（[Latent Space 字幕 00:22–00:23](https://rss.beehiiv.com/podcasts/transcriptions/01a23f49-35b8-7e4b-966e-e7154afe9eb1.vtt)；[`pstack/skills/poteto-mode/SKILL.md#L4`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/SKILL.md#L4)）。
- **主对话只拿摘要，派活传路径不贴全文：** 派子 AI 时默认后台运行、只传文件路径指针不塞大段原文；读大文件、跑长输出、多路摸底全推给子 AI，主对话只留简短结论，防止主对话膨胀压缩后变糊涂（[`pstack/skills/principle-guard-the-context-window/SKILL.md#L3-L12`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/principle-guard-the-context-window/SKILL.md#L3-L12)；[`pstack/skills/poteto-mode/SKILL.md#L88`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/SKILL.md#L88)）。功能地图拆成几十个小文件也是为了「测哪块读哪篇」，她明确写到百科全书对人好使，但 AI 重读每个字都要掏钱（[`poteto/verification-skill-example@d5abe70` 的 `README.md#L18-L23`](https://github.com/poteto/verification-skill-example/blob/d5abe70/README.md#L18-L23)）。
- **按角色和三档预算配模型，最贵的王牌平时锁着：** `/setup-pstack` 让使用者在「大（xhigh）、中（high）、小（medium）」三档推理预算里选一档，生成一份按角色写明的模型配置表：写代码和重判断用高档主力（默认 `claude-opus-5-5-xhigh-fast`），机械小改、验证和纯转发打包用次档或中档（`high-fast` / `medium-fast`），多模型评审团用 `Claude Fable 5.2 + Claude Opus 5.5 + Gemini 4 Neon` 三家混编；而最贵的 **Fable 5.2 被列为特例，平时不准单跑，只有人专门点名、或者主力模型在同一份简报上连败两次时才准请出来攻坚**（[`pstack/skills/setup-pstack/SKILL.md#L32-L68`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/setup-pstack/SKILL.md#L32-L68)；[`pstack/skills/poteto-mode/SKILL.md#L88-L96`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/SKILL.md#L88-L96)；[`pstack/skills/poteto-mode/playbooks/eval.md#L20`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/playbooks/eval.md#L20)）。
- **验证动作包成可复用的命令工具，大头预算留给验证：** 在验证技能里配现成的命令工具（CLI）和驱动，让 AI 每次直接调命令，不用现猜怎么点界面，省掉大量试探 token（[大会演讲页 1:12:01–1:12:12](https://ai.engineer/code/2026/talks/lauren-tan)）。改动不大时也不乱重跑全套验证群（只有大改或新行为才拉全套验证组，普通变基或小修只派 1 个验证员，纯改字不派）（[`pstack/skills/poteto-mode/playbooks/autopilot-full.md#L14`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/poteto-mode/playbooks/autopilot-full.md#L14)）。省下来的钱大头花在真跑验证上——她认同成熟状态下**日常约 70% 的 token 消耗在验证上**（[大会演讲页 1:13:35–1:13:45](https://ai.engineer/code/2026/talks/lauren-tan)）。同时她在访谈里批评「生产力演戏（productivity theater）」：一周烧掉上千亿 token 折腾酷炫的自动触发工厂，问交付了什么却答不上来，纯属浪费钱（[Latent Space 字幕 00:55–00:56](https://rss.beehiiv.com/podcasts/transcriptions/01a23f49-35b8-7e4b-966e-e7154afe9eb1.vtt)）。

### 5. 她前后的工具演进

- **早期自造轮子（2026 年 2–3 月）：** 先做了基于 Markdown 文件夹做记忆沉淀的 `brainmaxxing`（含「保护上下文窗口」「带预算委派」「把教训写进结构」等 16 条原则，[`poteto/brainmaxxing@ec4d8e4` 的 `README.md#L1-L39`](https://github.com/poteto/brainmaxxing/blob/ec4d8e4/README.md#L1-L39)），接着用 Go 写了本地编排器 `noodle`——每个并发 AI 分一个独立 git 工作目录，干完进串行合并队列防冲突，设「自动合入、人工批合入、全手动」三档信任旋钮，用外部命令脚本桥接 GitHub Issues 等工单系统，并让一个调度 AI 读事件流和自然语言条件来排阶段流水线（[`poteto/noodle@82d2921` 的 `docs/introduction.md#L38-L52`](https://github.com/poteto/noodle/blob/82d2921/docs/introduction.md#L38-L52)、[`docs/concepts/scheduling.md#L156-L165`](https://github.com/poteto/noodle/blob/82d2921/docs/concepts/scheduling.md#L156-L165)、[`docs/concepts/modes.md#L37-L49`](https://github.com/poteto/noodle/blob/82d2921/docs/concepts/modes.md#L37-L49)、[`docs/concepts/adapters.md#L3-L34`](https://github.com/poteto/noodle/blob/82d2921/docs/concepts/adapters.md#L3-L34)）。
- **现在的主力组合（2026 年 5–12 月）：** 不再单养本地编排进程，而是用 **Grok Bot**（每个 Bot 带独立 Linux 云虚拟机，能装软件、跑浏览器、进群聊和会议，当外环总管）配合 **Cursor / Grok Build 云端后台代理**（当并行施工队），上面挂一套纯文本加少量脚本的 **`pstack`** 插件，代码底座配 **Dune** 框架、项目专用控制命令工具、Chrome 调试协议，关键处加 **TLA+、Lean 4、Bombadil**（[大会演讲页 1:11:28–1:13:12、1:17:31–1:17:44](https://ai.engineer/code/2026/talks/lauren-tan)；[Latent Space 字幕 00:38–00:45](https://rss.beehiiv.com/podcasts/transcriptions/01a23f49-35b8-7e4b-966e-e7154afe9eb1.vtt)）。她自己判断，随着模型变强，像 `pstack` 这样教步骤的插件一两年内会越缩越小，最后只剩几条工程原则甚至彻底消失（[Latent Space 字幕 00:16、00:29–00:31](https://rss.beehiiv.com/podcasts/transcriptions/01a23f49-35b8-7e4b-966e-e7154afe9eb1.vtt)）。

---

## 三、和 orca-board 已定做法逐条对照（ADR 0004–0010）

### 1. 两边不谋而合的地方

| 维度 | orca-board 已定做法 | Lauren Tan（`@poteto`）的一手做法 |
| :- | :- | :- |
| **规矩谁来守** | 不打临时补丁；规矩能用程序查的一律做成提交前、推送前或 CI 自动检查，文档只写要拿主意的事（ADR 0004） | 「信任倒金字塔」与 `/correct`、`/no-prose`：优先改架构和类型，其次加自动检查，文档垫底且删光已被代码守住的条文 |
| **开工前对意图** | 对接问清意思写工单，计划用白话和具体场景讲给交办人点头才开工（ADR 0009） | 推崇 `/in-your-own-words`，`poteto-mode` 铁律第一句先用自己的话复述目标和最小改动，认为对清意图是头号瓶颈 |
| **查人与被查分离** | 工人不能自己合入；验收、审计每次要用时新起，不被前面的解释带偏（ADR 0009） | `Autopilot-full` 铁律负责写代码的 AI 绝不能自己判过，必须由没写过这段代码的独立验证组验过；打回和跟进默认起全新子 AI |
| **跨厂家盲审** | ADR 级决定和工作组计划找没看过原想法的另一家模型盲审；程序检查查人的和被查的不同家（ADR 0005、0009） | 实测同门模型会互相偏心；`/arena`、`/no-prose` 和评测剧本强制从另一家厂商挑裁判，抹掉分支名和模型名盲评 |
| **模型分档与王牌用法** | 起步模型表每次起角色现读；工人用次强档跑腿，最贵的 Fable 5.2 只在停下以后做诊断（ADR 0009） | `pstack-models` 按角色和预算设模型；验证和跑腿降档，Fable 5.2 平时禁单跑，只在点名或主力模型连败两次后救火 |
| **上下文与工具省流** | 章程起角色时整份带上、限 150 行、真跑对比不带章程的效果（ADR 0008）；不做常驻占预算的 MCP，AI 用命令工具（ADR 0010） | 所有技能设 `disable-model-invocation: true` 防常驻简介挤爆窗口；验证包成命令工具省试探 token；用盲测消融删无效文字 |
| **怎么验完成、怎么查卡死** | 交办人不读代码，验收跑测试、完工附截图和录像（ADR 0009）；卡死由代码查进程、屏幕、对话写入时间等客观事实（ADR 0007） | 审查缩成看截图、录像、状态流程图和真跑结果；巡检不信子 AI 状态汇报，只查推送和记录留痕，超同类耗时无动静即换人 |
| **密钥不进对话** | 防泄露走唯一后台出口，往外发之前统一查（ADR 0006、`decisions.md` 第 24、26 条） | `/make-bot-ui` 规定唤醒密钥严禁贴进对话或放进浏览器，走专门的私密输入卡写进本机服务端配置（[`pstack/skills/make-bot-ui/SKILL.md#L11`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/make-bot-ui/SKILL.md#L11)、[`#L39-L55`](https://github.com/cursor/plugins/blob/ab87fbc/pstack/skills/make-bot-ui/SKILL.md#L39-L55)） |

### 2. 两边路线不同的地方

1. **怎么叫醒和推进接力（ADR 0007、0009 对照 `/loop` 与协调 AI）：**
   - **她那边：** 无人值守靠 `/loop 1h` 定时叫醒根协调 AI 去挨个探查子 AI，早期 `noodle` 也是让一个调度 AI 反复读事件流和自然语言条件来排单；云端项目里常驻一个不写代码的协调 AI 派活。
   - **orca-board：** 硬规矩「任何定时的东西都不准直接叫醒 AI」，卡死闹钟每件活只响一次且只叫代码先查客观事实；工作组里派工人、收活、转验收、合入、打回这些固定接力全由中枢代码按工单事件推进，不烧协调 AI 重读上下文的 token。
2. **动手工具放在哪（ADR 0006、0008 对照插件自带脚本）：**
   - **她那边：** 走插件分发路线，状态图转换脚本、界面控制驱动等直接跟在技能目录里，方便装进不同编辑器就能跑。
   - **orca-board：** 所有能力收进常驻后台唯一一套接口（Zod 清单生成 `orca` 命令工具和看板，ADR 0006、0010），角色章程里不放任何脚本机器，防多处实现走样和绕过防泄露检查。
3. **工人遇到拿不准的事停不停（ADR 0009 对照 `worker.md`）：**
   - **她那边：** `worker.md` 严禁工人弹问题问人，凡是能撤回的决定一律自己拿主意干完、事后在说明里报备，追求整夜不断流。
   - **orca-board：** 工人拿不准时由代码叫规划答，规划也拿不准的经对接汇总给交办人集中答（问题挂在工单和角色上，ADR 0009、0010），宁可在源头问清，也不让工人在模糊地带自己猜着改。
4. **身份和越权怎么拦（ADR 0010 对照群聊协作）：**
   - **她那边：** 代码库层面靠分支保护、CI 检查和剧本约束；多 Bot 在群里协作时靠模型自己认人，她坦言模型目前经常认错说话人和权威高低。
   - **orca-board：** 不靠模型认人，起每个角色时直接发一张绑定了角色、项目、工作组、工单的凭证，每次调命令工具由后台在一处按身份硬查权限。
5. **大活小活怎么放行（ADR 0009 对照全队列自动合入）：**
   - **她那边：** 在已经打磨半年的单一成熟代码库上，大部分常规改动验过直接自动合入，人靠事后抽查和约 0.5% 的回滚率兜底。
   - **orca-board：** 把不碰要紧地方且不超 3 个文件的小改放进快车道（只配工人和验收，过了直接合），涉及架构和新功能的完整工作组则保留交办人开工前点头和合完后独立审计两道关。

---

## 四、哪些经验和教训值得借鉴、哪些不适合照搬

以下只摆两边做法的利弊和适用前提，供交办人参考，不涉及增改第一版功能清单（ADR 0002）。

### 1. 顺着已定方向能直接吸取的经验与教训

- **自动检查和报错文字直接指路，不光说「不许」：** 她在 Dune 框架和 `/correct` 里最省人力的一招，是每条静态检查报错时直接点名「该改用哪个目录、类型或命令」。这和 ADR 0004（规矩做成自动检查）、ADR 0010（出错带给 AI 的「该怎么办」提示）完全同向——写本仓库自己的检查脚本和后台报错时照此办理，能少掉大量 AI 盲目试错重试。
- **把代码库当成给后续工人的样板间来打扫：** 她踩出的大坑是「留着一处凑合代码加一段解释注释，后面的 AI 就会照抄成灾」。以后工作组开工以后，一旦发现工人在某处反复学坏，除了加检查，顺手把仓库里被照抄的旧坏例子和免责长注释清掉，比往章程里加十句警告都管用。
- **写验证说明时拆成「按功能分篇的使用者地图」：** 在第 7 段拿专门测试项目试跑验收角色（以及本仓库日后维护验证说明）时，她那个「不写大百科全书，按使用者能看见的功能一处一小篇（怎么进、怎么驱动、什么结果算真好使、什么假象会骗人）」的组织方式非常省 token，验收 AI 每次只读改动波及的那一小篇，不会漏掉入口也不用整本重读。
- **写章程时防「错题流水账」，真跑对比时做盲评瘦身：** 她在访谈里提醒，每遇到一个具体故障就往说明里添一条，最后会变成过拟合的废话堆。ADR 0008 已定章程限 150 行、并在测试项目上和「不带章程」真跑对比——对比时可以直接借用她的盲评做法（抹掉组别记号、请另一家模型按客观检查项打分），没带来实际提升的条文果断删掉。
- **流水线每站有权「停线止损」，且先后顺序不颠倒：** 她总结的「分拣、复现、修复每站都能在发现不对劲时直接停下，不硬往下传」以及「先把单步代码约束和验证打牢，最后才开自动流水线」，刚好印证了 orca-board 先做前六段地基和防泄露、第 7 段再接「负责到底」的推进顺序。

### 2. 前提不同、不适合照搬的做法

- **不适合照搬 `/loop` 定时叫醒 AI 巡检和常驻 AI 调度员：** 她在原厂内部有极宽松的 token 条件（她自己叫 `token maxing`），定时每小时叫醒主控 AI 把上下文重刷一遍不心疼；orca-board 是让每个人在自己机器上用自己的订阅或接口额度，ADR 0007「定时的东西只叫代码、确有事件才叫 AI」和 ADR 0009「固定接力归代码」在费用和确定性上都更合适。
- **不适合照搬「工人一律不准问人、先做完再说」：** 她的团队单月 11,000 张 PR 里八成以上是在成熟产品上修小毛病、调细节，试错了容易看出来、回滚也便宜；orca-board 眼下从零搭新产品，且「负责到底」要接完整的新功能开发，方向理解歪了埋头干完返工最贵，保留「计划先过三道关、工人拿不准问规划、规划拿不准经对接问交办人」更稳妥。
- **不适合照搬 Grok Bot「进群聊、参会、管生活琐事」的产品形态：** Grok Bot 走的是云端常驻虚拟机加企业群聊协作的通用助理路子，连她自己都提到多人在群里共用时身份识别还很乱；orca-board 的边界很清楚——管好自己的编程 AI，不往外扩这些功能。
- **不适合在现阶段常规引入 TLA+、Lean 4 这类重型数学证明：** 她自己也说这是在常规架构约束、自动检查、真实运行验证都做好之后才往上叠的实验层，不是银弹；对眼下的开发阶段来说，先把 TypeScript 最严类型检查、边界检查和真实行为测试用足，投入产出比高得多。
