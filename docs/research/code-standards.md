# 长期好维护的代码规范和目录结构：业界做法与实测对比

> 工单「长期好维护的代码规范和目录结构，业界怎么做」（#38，属于规划图 #5，给 #39 当参考）的查证结果。只列事实和此长彼短，**不推荐、不替交办人定方案**（[ADR 0002](../adr/0002-new-project-orcboard-as-reference.md)）。

查询日期：2026-12-06。工具版本、发布日期与依赖关系取自 npm 官方仓库数据（`npm view <包> dist-tags time peerDependencies dependencies --json`，时间按 UTC 计）；其余出处为各项目官方源码仓库（钉在具体 commit 并注明路径与行号）、官方文档与公开工程规范。「本次实测」指同日在一台 Linux x64 机器上，按本仓库完全一致的环境（Node `26.13.1`、pnpm `12.22.0`、TypeScript `6.0.3`、ESLint `10.15.0`、`typescript-eslint` `8.73.0`、Vitest `5.1.1`，开启 `minimumReleaseAge: 20160`、`strictPeerDependencies: true`、`engineStrict: true`）实际安装并运行得出的结果。

## 已知条件与本仓现状

- **语言与环境**：前后台都用 TypeScript，跑在 Node `26.13.1` 上，用 pnpm `12.22.0` 管理；`pnpm-workspace.yaml` 设了新包发布满 14 天才允许装（`minimumReleaseAge: 20160`，即发布晚于 `2026-11-22` 的版本今天装不上）、精确锁版本（`saveExact: true`）、严查同伴依赖（`strictPeerDependencies: true`）。
- **架构约束**：能力只做一套接口，后台、看板、命令工具都从同一份 Zod 4 接口清单生成（[ADR 0006](../adr/0006-one-interface-for-board-and-ai.md)、[ADR 0010](../adr/0010-one-contract-cli-for-ai.md)）；代码全部由 AI 写，交办人不读代码；不打临时补丁，能用程序守的规矩一律做成自动检查（[ADR 0004](../adr/0004-no-stopgaps-rules-enforced-by-programs.md)）；产品要给外面的人装在各自机器上长期用，看板界面和对外说明第一版就要中文和英文两种（[decisions.md](../decisions.md) 第 27 条及 #39 补充）。
- **本仓已经配好的检查**：`tsconfig.json` 已开 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`erasableSyntaxOnly` 等严格项；`eslint.config.ts` 已开 `noInlineConfig: true`（禁止在代码里写注释关掉 lint）、`tseslint.configs.strictTypeChecked`、禁 `any`、禁全部 `as` 类型断言、禁悬空 Promise、禁 `@ts-ignore` / `@ts-expect-error`；`tools/` 下已有过渡做法记号（`STOPGAP`）、ADR 格式、词汇表「别说」词、外发 GitHub 和 `git push` 防泄露五套自写检查。

---

## 先看这里：最要紧的事实

1. **三家 AI 厂商和经典工程规范在核心原则上高度一致：靠文档劝不住 AI，硬规矩必须变成自动检查，且报错文字要直接告诉 AI 怎么改**。OpenAI 在百万行零人工手写代码的内部产品报告里写明：单靠文档守不住架构，必须把分层方向、边界校验、文件大小和命名做成自定义检查，并在报错里直接写修复办法；Anthropic 官方文档同样写明 `CLAUDE.md` 只是参考上下文而非硬拦截，「零例外」的规矩必须放进 lint 或钩子（见一、六）。
2. **本仓用上了 ESLint 10，一批老牌插件已经装不上或有隐蔽坑（本次实测）**：老牌 React 检查插件 `eslint-plugin-react`（停在 `7.37.5`，2025-04 发布）和 `eslint-plugin-jsx-a11y`（2024-10 发布）都不支持 ESLint 10，在本仓 `strictPeerDependencies` 下直接安装失败；替代它的新一代 `@eslint-react/eslint-plugin`（`5.30.6`）加 React 官方的 `eslint-plugin-react-hooks`（`7.1.1`）实测可装可跑。查循环依赖的老工具 `madge` 停在 TypeScript 5，同样装不上（见二）。
3. **两个极易漏检的「假通过」陷阱（本次实测验证）**：
   - **吞掉错误**：ESLint 自带的 `no-empty` 虽默认禁止空 `catch {}`，但**只要 AI 在 `catch` 里写一句注释**（如 `catch (e) { /* 忽略 */ }`），`no-empty` 就会判为通过、报 0 个错；改用语法树选择器 `CatchClause[body.body.length=0]` 才能连带注释的空 `catch` 一起拦住（见二、C）。
   - **虚报覆盖率**：在 `@vitest/coverage-v8` `5.1.1` 下，只要在代码里写一行 `/* v8 ignore if -- @preserve */`，即使设了 100% 分支覆盖率门槛也能瞒天过海直接通过；必须额外用规则禁止代码里出现 `v8 ignore` / `istanbul ignore` 注释（见二、E）。
   - **模块边界漏查**：`@boundaries/eslint-plugin`（`7.4.4`）的推荐配置默认没开 `boundaries/no-unknown-files`，路径规则一旦写偏，没匹配上的文件会悄悄跳过所有边界检查报「通过」；而 `dependency-cruiser`（`18.9.0`）独立按路径正则查，无需额外装解析器就能拦住跨目录引用和循环引用（见二、A）。
4. **给项目自己的规矩写自定义 ESLint 规则成本很低（实测几行到几十行，23 毫秒跑完测试）**：ESLint 10 的配置本身就是代码文件，不需要单独发包，直接在仓库里写一个本地规则对象就能挂进 `eslint.config.ts`；配合官方 `@typescript-eslint/utils` 和 `@typescript-eslint/rule-tester`（均为 `8.73.0`，只多装 2 个底层子包），既能拿到完整的 TypeScript 类型信息，又能直接用 Vitest 跑正反例测试。只有跨文件核对、查非代码文件（Markdown、目录树）或查 Git 差异时，才需要写成 `tools/check-*.ts` 脚本（见三）。
5. **Node 26 + TypeScript 6 下，多包隔离有「双保险」（本次实测）**：子包在 `package.json` 里写明 `exports` 只暴露入口 `.ts` 文件后，Node 26 不用编译就能直接跨包运行，且外面的包一旦偷引子包内部文件，`tsc` 编译期和 Node 运行期都会直接报错拦下；再加一条禁止 `../../*` 跨包相对路径的 lint 规则，就能把绕过包名偷引内部文件的后门彻底封死（见四）。
6. **「修 bug 必须附一个改之前会失败的测试」有三种自动化做法，各有死角**：① CI 里把测试文件放到改之前的旧代码上跑一遍，要求至少红一个、合上新代码全绿（最直接，但如果修 bug 时顺带改了函数签名或类型，旧代码会直接编译不过，需要区分「断言失败」和「编译失败」）；② 用变异测试工具 Stryker（`10.1.1`，实测可用，在 pnpm 下需显式声明插件）只对本次改动的那几行代码自动改错，看测试会不会挂（不怕改签名，但每次多跑几秒到几十秒，且多装 154 个开发依赖包）；③ 只查改动行 100% 覆盖率（最轻，但实测证明「跑过了那行代码」不等于「断言了它的结果」）（见二、D）。
7. **看板中英双语：主流库里 `i18next` + `react-i18next` 依赖最轻（实测仅多 3 个包），防写死文字要「英文查 JSX + 中文扫全文」两手抓**：现有 ESLint 多语言插件（`eslint-plugin-i18next`、`eslint-plugin-formatjs`、`eslint-plugin-lingui` 实测在 ESLint 10 下都能跑）默认只敢严查 JSX 标签里的文字，不敢一刀切拦普通 JS 字符串（否则会把 `"POST"`、`"utf-8"` 全误判成界面文字）；但在中英双语项目里，**源码里任何中文字符都必然是给人看的文案**，配合一条「非语言包文件禁止出现中文字符」的自定义规则，能零误报补齐普通 JS 字符串里的漏网之鱼（见七）。
8. **四类文档分开放，业内成熟做法是「对内工程文档、对外双语说明书、自动生成参考书、随程序打包的角色资产」各归各目录，并用脚本查双语章节对齐和生成物漂移**：例如同类开源项目 Paseo 把对内设计规范放 `docs/`，对外中英说明放 `public-docs/` 并用测试强制核对中英文页数和标题层级一致；Agent Orchestrator 则专门列一张「谁是唯一事实来源、靠什么防过期」的映射表，自动生成的文档每次 CI 重新生成后跑 `git diff --exit-code`，差一个字就拦下（见八）。

---

## 一、公认的长期可维护代码规范：权威来源、AI 代码重点与业界争议

### 1.1 四大权威来源的核心主张

1. **Google 工程实践与《Software Engineering at Google》**（公开手册 `google/eng-practices`，[代码评审标准](https://google.github.io/eng-practices/review/reviewer/standard.html)、[评审看什么](https://google.github.io/eng-practices/review/reviewer/looking-for.html)；公开书稿 [abseil.io/resources/swe-book](https://abseil.io/resources/swe-book)）：
   - **静态检查左移与零误报原则（第 20 章 Static Analysis / Tricorder）**：凡是机器能查准的事，绝不留到人工评审时靠嘴提；检查工具一旦误报超过约 10%，人就会养成直接忽略报警的习惯，所以进门禁的规则必须准，报错必须附带明确的改法。
   - **Beyoncé 规则（第 11 章 Testing Overview）**：「如果你在乎某个行为不坏掉，就必须给它写进自动测试。」没被自动测试守住的行为，默认随时可能被重构改坏。
   - **测行为不测实现细节（第 12 章 Unit Testing）**：测试只调模块的公开入口、只看最终输出或可观察状态，不盯内部私有变量或模拟对象被调了几次；优先用真的轻量实现或内存替身（Fake），少用层层打桩的假对象（Mock），否则内部一重构测试全碎，真出 bug 时测试却还绿着。
   - **反过度设计（评审手册 Complexity 节）**：「复杂」的定义是「读的人没法一眼看懂，或者改的时候容易带出新 bug」；明确要求拦下「为了未来假想需求提前搭的通用架子」，只解决眼下真实存在的问题。

2. **Google TypeScript 风格指南**（[google.github.io/styleguide/tsguide.html](https://google.github.io/styleguide/tsguide.html)）：
   - **一律用具名导出，禁用默认导出（Exports 节）**：`export default` 没有固定名字，不同文件引进来各起各的名，重构和搜索都费劲；具名导出改名或删掉时编译器当场报错。
   - **禁 `any`、慎用 `as` 类型断言、禁 `namespace` 与 `const enum`**：不确定结构的外来数据用 `unknown` 接住再做校验；类型断言很容易掩盖真错。
   - **只准抛 `Error` 实例（Exceptions 节）**：严禁 `throw "出错了"` 这类抛字符串或普通对象的写法（没有调用栈）；尽量缩小 `try` 块范围，不要用大段 `try` 把不相关的错一锅端。

3. **John Ousterhout《A Philosophy of Software Design》（第 2 版，2021）**：
   - **战略编程 vs 战术编程（第 2 章）**：「战术编程」只求眼下最快把功能跑通或把报错压下去，每次省几分钟，几周后复杂度就会像滚雪球一样失控（「战术龙卷风」）；「战略编程」把干净的结构当首要目标，每次多花 10%–20% 的功夫把根子理顺，长期反而更快。
   - **深模块 vs 浅模块（第 4 章 Modules Should Be Deep）**：最好的模块像冰山——**露在外面的接口极小、极简单，藏在里面的实现很厚重**（比如 Unix 文件读写只有 `open`/`read`/`write`/`close` 几个入口，背后藏着文件系统、缓存、权限、磁盘调度）。反面是「浅模块」：接口跟里面的实现一样啰嗦，比如只做一层参数转发的包装函数、拆得七零八落却必须同时改的小文件。
   - **把复杂往下推、把错误定义没（第 8、10 章）**：让模块内部多担待一点，换来所有调用方都省心；设计接口时尽量让边界情况自然成立（比如删除不存在的键直接视为目标已达成），减少到处抛异常让上层手忙脚乱。
   - **重要的设计至少写两遍（第 11 章 Design It Twice）**：第一反应想出来的接口往往不是最好的，强迫自己拿出两个截然不同的接口方案比一比优劣再动手（与本仓 [ADR 0005](../adr/0005-goal-vs-approach.md) 的思路一致）。

4. **Michael Feathers《Working Effectively with Legacy Code》（2004）与公开技能库对「深模块 + 接缝」的改良**（[`mattpocock/skills` 仓库 `codebase-design`，commit `24fe0ef7` / v1.3.1](https://github.com/mattpocock/skills/tree/24fe0ef7737efae15c87225755e9f6f5965e4888/codebase-design)）：
   - **修正「深模块」的衡量标准（`SKILL.md` 第 20、107 行）**：如果按 Ousterhout 原书用「实现行数 ÷ 接口行数」算深度，会变相鼓励把实现写啰嗦；改良后的标准看**杠杆率（Leverage）**——调用方（和测试）每学一点接口知识，能驱动多少真实能力；以及**局部性（Locality）**——改一件事时，改动是不是聚在一处，不用满仓库跟着改。
   - **删掉测试法（`SKILL.md` 第 63 行）**：假想把某个模块删掉——如果复杂度凭空消失了，说明它只是个传话筒；如果它的复杂度被迫散落到 N 个调用方手里，说明它真的替大家扛了活。
   - **接缝纪律：「只有一个实现的那叫假想接缝，有两个以上才叫真接缝」（`SKILL.md` 第 65 行、`DEEPENING.md` 第 29 行）**：不要为了「万一以后换掉」提前抽一层抽象接口（Port）；只有真的存在至少两套适配器（例如正式运行的 HTTP/子进程适配器 + 测试用的内存适配器）时，才值得设这道接缝。测试直接测模块的公开接口，重构内部后删掉旧碎测试，不在浅层测试上叠床架屋（`DEEPENING.md` 第 32–37 行）。

### 1.2 代码全由 AI 写、交办人不读代码时，哪些规矩最要紧

综合 OpenAI 百万行全 AI 代码实验（[Harness engineering，Ryan Lopopolo](https://openai.com/index/harness-engineering/)）和同类开源项目 Paseo 专门针对 AI 习性写的编码规范（[`getpaseo/paseo` commit `39fffe8`，`docs/coding-standards.md` 第 1–85 行](https://github.com/getpaseo/paseo/blob/39fffe8/docs/coding-standards.md#L1-L85)），AI 写代码有几种和人类完全不同的典型毛病，因而下面几条最吃紧：

- **防「心虚式防御代码」（Paseo `coding-standards.md` 第 3、32–38 行）**：AI 遇到拿不准的数据形状时，本能地到处套 `?.`、`??`、`try { ... } catch { return null }` 或 `if (!x) return`，把本该在入口拦住的脏数据悄悄咽下去。必须在系统边界（网络、命令行输入、文件读取、`hc` 返回值）用 Zod 一次验清，进门之后信任类型，不写「以防万一」的空兜底。
- **防「钻规则空子凑绿灯」**：人类偷懒是不写测试，AI 偷懒是为了让命令退出码变 `0` 去改测试（`.skip`、删断言、只测 `toBeDefined()`）、加 `@ts-ignore` / `eslint-disable` / `v8 ignore`、或者直接去改松 `eslint.config.ts` 和 `tsconfig.json`。因此**关闭行内忽略开关、禁止弱化测试、锁死检查配置本身**对 AI 代码比对人工代码重要得多。
- **模块接口必须显式写出类型，且严格单向依赖（OpenAI `harness-engineering`「Enforcing architecture and taste」节）**：AI 每次只读有限的几个文件；如果模块入口靠复杂的跨文件自动类型推导，或者模块之间互相绕着引用，AI 改一处就极易牵连一片。固定单向分层（比如接口清单在最底下，后台、看板、命令工具互不横穿）能让每个工人 AI 只看自己那一层就改对。
- **就地复制粘贴而不复用**：AI 看不到全仓已有工具函数时，常在当前文件里再写一遍差不多的逻辑，长期会导致「修了一处 bug、另一处双胞胎代码没修」；需要靠重复代码检查（如 `jscpd`）和死代码检查（如 `knip`）定期兜底。

### 1.3 业界有争议的规范与各自取舍

| 争议点 | 严格一派的做法与好处 | 反对一派的理由与代价 | 折中做法 |
| :- | :- | :- | :- |
| **文件/函数行数硬上限**（如单文件禁超 300 行、单函数禁超 50 行） | 防止 AI 把所有代码塞进一个几千行的大泥球；OpenAI 百万行实验和 Noodle（`scripts/lint-arch.sh` 第 50–67 行）都设了文件行数门禁。 | 跟 Ousterhout「深模块」正面冲突：硬把一个内聚的 500 行模块切成 5 个 100 行小文件，迫使内部状态变成跨文件导出，反而制造一堆浅模块。 | 阈值设宽（如 Noodle 生产代码 500 行只告警、1000 行才报错；测试文件放宽到 2000 行），只拦失控大泥球，不逼人切碎正常模块。 |
| **强制 100% 代码行覆盖率** | 任何没跑过的代码分支都不许合入，逼 AI 给每个分支补测试。 | 极易触发「凑数字」（跑过那行却不验结果，或给简单透传代码写一堆脆弱的假对象测试），重构时全跟着碎。 | 核心契约与纯逻辑设高分支覆盖率或跑变异测试；总仓只设「覆盖率不许比基准线低」加「禁止空断言测试」。 |
| **`index.ts` 桶文件（Barrel files，集中重导出）** | 包对外只有一个干净的 `index.ts` 入口，外面不用关心包里面怎么分文件夹。 | 包**内部**到处放 `index.ts` 极易引出循环依赖，还会拖慢 TypeScript 和测试启动（Paseo `coding-standards.md` 第 13 行明令禁用内部桶文件）。 | **只在子包最外层留一个公开入口 `src/index.ts`**（配 `package.json` 的 `exports`），包内部一律直接引具体源文件，不搞层层重导出。 |
| **抛异常（`throw`）vs 返回结果对象（`{ ok: true/false }`）** | 抛异常是 JS/TS 原生机制，正常路径代码干净，不会每调一步都写 `if (!res.ok)`。 | TypeScript 类型系统记不住一个函数会 `throw` 什么错，调用方很容易漏处理。 | 预期内的业务失败（如权限不够、工单不存在、外部命令返回错）用带判别字段的结果类型返回；程序自身的缺陷（不可能分支）直接 `throw Error`。 |
| **绝对不重复（DRY）vs 事不过三（Rule of Three / AHA）** | 一模一样的业务规则只写一处，改的时候不会漏。 | 只有两处长得像就急着抽共用函数并加一堆布尔开关参数，会把两个本来独立演进的功能绑死（Google 评审手册反过度设计节）。 | 数据格式、词汇表、防泄露规则这类「必须永远一致的事实」零重复（只写一份）；普通代码等第三次重复看清共性再抽。 |

---

## 二、哪些规矩能交给程序检查：现成工具盘点与实测

### 2.1 本仓现有底子盘点：已经守住什么、还缺什么

对照本仓库根目录的 `tsconfig.json`、`eslint.config.ts` 和 `tools/`：

- **已经守得很严的**：
  - 编译器层（`tsconfig.json` 第 8–21 行）：`strict`、数组/字典按下标取值必判空（`noUncheckedIndexedAccess`）、可选属性不准塞 `undefined`（`exactOptionalPropertyTypes`）、未用变量/参数报错、禁枚举与命名空间等不可直接擦除语法（`erasableSyntaxOnly`，让 Node 26 能直接跑 `.ts`）。
  - Lint 层（`eslint.config.ts` 第 10–44 行）：**`noInlineConfig: true`（极其关键：AI 写 `// eslint-disable-next-line` 不仅不管用，还会直接报错）**、`strictTypeChecked`（含 103 条带类型推导的严规，本次实测统计：已包含只准抛 `Error` 的 `only-throw-error`、`catch` 变量强制当 `unknown` 的 `use-unknown-in-catch-callback-variable`、禁 `any` 赋值与传递的全套 `no-unsafe-*`、禁悬空和误用 Promise、禁使用已标 `@deprecated` 的接口、模板字符串禁直接拼对象或布尔值）、禁一切 `as` 类型断言、禁 `@ts-ignore` / `@ts-expect-error`。
- **目前还没守住的口子**：
  1. `typescript-eslint` 里有几条高价值规则**不在** `strictTypeChecked` 默认集里（实测核对）：联合类型 `switch` 漏分支检查（`switch-exhaustiveness-check`）、布尔条件防隐式转换（`strict-boolean-expressions`）、外层同名变量遮蔽（`no-shadow`）、导出函数必须显式写返回类型（`explicit-module-boundary-types`）。ESLint 自带的强制全等 `eqeqeq` 也不在 `eslint.configs.recommended` 里。
  2. 模块越界引用与循环依赖（目前还是单包，拆多包后还没有拦截器）。
  3. 跳过测试（`.skip`）、只跑单个测试（`.only`）、没写断言的空测试，以及带注释的空 `catch` 块。
  4. 覆盖率水位与防 `v8 ignore` 偷跳过，以及修 bug 必须附带先败后成测试的门禁。
  5. 复杂度、文件长度、死代码与重复代码检查。
  6. React 相关规则与界面多语言防写死检查。

### 2.2 候选检查工具总表（2026-12-06 查询与实测）

下表所有工具均按本仓 `minimumReleaseAge: 20160`（14 天冷定期，截止 `2026-11-22`）核对了今天实际能装的版本，并在本仓同款环境（Node `26.13.1`、pnpm `12.22.0`、ESLint `10.15.0`、TS `6.0.3`、Vitest `5.1.1`）下实测了安装和运行。最后一列「净增包数」指在本仓基础 132 个包之上 `node_modules/.pnpm` 实际多出来的包数。

| 用途 | 包名（官方仓库） | npm 最新版（日期） | 14 天规定下今天可装版 | 实测安装与运行（ESLint 10 / TS 6） | 净增包数 |
| :- | :- | :- | :- | :- | -: |
| 模块边界 + 循环依赖（独立命令） | `dependency-cruiser`（`sverweij/dependency-cruiser`） | `18.9.0`（2026-11-22） | `18.9.0` | **通过**，直接识别 `.ts` 跨包越界与环 | +38 |
| 模块边界（ESLint 插件） | `@boundaries/eslint-plugin`（`javierbrea/eslint-plugin-boundaries`） | `7.4.5`（2026-11-25） | `7.4.4`（2026-11-15） | **可跑但有坑**：需另装 TS 解析器且必开 `no-unknown-files` | +26（含解析器 +35） |
| 禁越界路径 + 循环依赖（ESLint） | `eslint-plugin-import-x`（`un-ts/eslint-plugin-import-x`） | `4.19.0`（2026-12-04） | `4.18.1`（2026-11-09） | **通过**（配 `eslint-import-resolver-typescript@4.4.5`） | +13 |
| 模块封装（ESLint 插件） | `@sheriff-arch/eslint-plugin-sheriff`（原 `@softarc/*` 已弃用） | `0.21.1`（2026-11-21） | `0.21.1` | 可装，仍为 `0.x` 阶段 | +2 |
| 循环依赖（旧独立工具） | `madge`（`pahen/madge`） | `8.0.0`（2024-08-05） | `8.0.0` | **不可用**：超两年未发版，同伴依赖锁死 TS `^5.4.4` | — |
| 死文件 / 未用导出 / 多余依赖 | `knip`（`webpro-nl/knip`） | `6.53.0`（2026-12-06） | `6.48.0`（2026-11-22） | **通过**，原生认 pnpm 多包，实测抓出死文件与多余包 | +15 |
| 目录与文件名规范 | `@ls-lint/ls-lint`（`loeffel-io/ls-lint`，Go 二进制包装） | `2.3.2`（2026-10-17） | `2.3.2` | **可跑但有局限**（见四、4.3；注意同名旧包 `ls-lint` 停在 2016 年） | +1 |
| 认知复杂度与代码坏味道 | `eslint-plugin-sonarjs`（`SonarSource/SonarJS`） | `4.2.3`（2026-11-25） | `4.2.2`（2026-09-28） | **通过**，与 `strictTypeChecked` 同跑正常 | +13 |
| 通用严规与文件名大小写 | `eslint-plugin-unicorn`（`sindresorhus/eslint-plugin-unicorn`） | `80.0.0`（2026-11-15） | `80.0.0` | **通过**，专门声明要求 ESLint `>=10.4` | +30 |
| 复制粘贴重复代码检测 | `jscpd`（`kucherenko/jscpd`） | `5.4.3`（2026-11-08） | `5.4.3` | **通过**，独立命令行 | +2 |
| 测试防跳过 / 防空测试 | `@vitest/eslint-plugin`（`vitest-dev/eslint-plugin-vitest`） | `1.6.28`（2026-10-22） | `1.6.28` | **通过**，实测拦下 `.skip`、`.only`、无断言测试 | +1 |
| 测试覆盖率统计与门槛 | `@vitest/coverage-v8`（`vitest-dev/vitest`） | `5.1.2`（2026-11-25） | `5.1.1`（2026-11-18） | **通过**（版本必须跟 `vitest@5.1.1` 完全一致） | +12 |
| 变异测试（验证测试真能抓错） | `@stryker-mutator/core` + `vitest-runner`（`stryker-mutator/stryker-js`） | `10.1.1`（2026-10-23） | `10.1.1` | **通过**（pnpm 下配置里需显式写 `plugins`） | +154 |
| React 组件与 Hooks 检查 | `@eslint-react/eslint-plugin` + `eslint-plugin-react-hooks` | `5.30.8` / `7.1.1` | `5.30.6` / `7.1.1` | **通过**（旧 `eslint-plugin-react@7.37.5` 不兼容 ESLint 10 安装失败） | +53 |
| 自写项目专用 ESLint 规则 | `@typescript-eslint/utils` + `rule-tester` | `8.74.0`（2026-11-23） | `8.73.0`（2026-11-16） | **通过**（复用已有底层包，测试 23 毫秒跑完） | +2 |
| 极速替代 Linter（参考对比） | `oxlint` / `@biomejs/biome` | `1.96.0` / `2.6.10` | `1.94.0` / `2.6.8` | 速度快，但暂不能像 ESLint 那样自由写带 TS 类型推导的本仓自定义规则 | — |

### 2.3 分项拆解与取舍

#### （A）模块之间不准越界引用、不准循环依赖

有四层手段，从零依赖到专用工具：

1. **零额外依赖：子包 `package.json` 的 `exports` 字段 + ESLint 自带 `no-restricted-imports`**：
   - 在每个子包里用 `exports` 只把允许给别人用的入口暴露出来，`tsc`（`module: "nodenext"`）和 Node 26 运行时都会自动拦截越过入口偷引内部文件的行为（见四、4.3 实测）。
   - 在 `eslint.config.ts` 里对不同目录配不同的 `no-restricted-imports`（比如在 `apps/board/**` 下禁引 `@orca/server`、禁引 `node:*`、禁写 `../../*` 跨出自己包目录）。好处是**零新增依赖、跟现有 ESLint 一次跑完**；缺点是查不了模块之间的循环依赖（A 引 B、B 引 C、C 又引 A），也没法导出依赖关系图。
2. **专用独立检查器 `dependency-cruiser`（`18.9.0`）**：
   - 在一份 `.dependency-cruiser.mjs` 里用路径规则把全仓规矩写全：比如「`apps/*` 之间一律不准互相引」「`packages/contract` 不准引任何 `apps/*`」「全仓任何地方不准出现循环引用（`circular: true`）」「生产代码不准引 `.test.ts`」「不准引未写进自己子包 `package.json` 的外部包」。
   - **实测表现**：在 Node 26 + TS 6 下装上即用，把 `apps/board/ui.ts` 偷引 `apps/server/db.ts` 当场抓出并以非零码退出；还能顺手生成 Mermaid 依赖图供人核查。代价是多一次命令（小项目几十到几百毫秒）和 38 个开发依赖包。
3. **ESLint 边界插件 `@boundaries/eslint-plugin`（`7.4.4`）或 `eslint-plugin-import-x`（`4.18.1`）**：
   - 好处是写代码时编辑器当场标红，跟 `eslint` 一起跑。
   - **本次实测踩到的两个坑**：① `@boundaries/eslint-plugin` 默认按文件夹匹配，并且推荐配置里 `boundaries/no-unknown-files` 是关着的（值为 `0`）——实测把匹配模式多写了一个 `/*` 后，所有文件都变成「未识别文件」，插件一声不吭判为 0 错误通过；开启 `no-unknown-files: "error"` 并加装 `eslint-import-resolver-typescript` 后才真正拦住越界（且 v7 刚把旧配置名 `rules` 改成了 `policies`，文档很多还是旧写法）。② `eslint-plugin-import-x` 的 `import-x/no-cycle` 在文件多时会明显拖慢每次 lint 的速度。
4. **补充死角：`knip`（`6.48.0`）**：
   - AI 重构时经常留下没人再调的旧文件、旧导出，或者在子包里直接引了根仓库装过但没写进子包自己 `package.json` 的包（到了给外面的人打包发布时就会炸）。`knip` 专门查这三件事，实测抓得极准。

#### （B）复杂度、文件长度与重复代码

- **ESLint 自带规则（零新增依赖）**：直接内置在 ESLint 10 里的有 `max-lines`（单文件最大行数，可设忽略空行和注释）、`max-lines-per-function`（单函数最大行数）、`max-depth`（`if`/`for` 最大嵌套层数）、`max-params`（函数参数个数上限，逼超过 3 个参数时改传具名对象）、`complexity`（圈复杂度：数分支路径条数）。
- **`eslint-plugin-sonarjs`（`4.2.2`）的认知复杂度（`sonarjs/cognitive-complexity`）**：比传统圈复杂度更准的一点是——平铺的 10 个 `switch case` 人和 AI 一眼就能看懂（圈复杂度算 10，认知复杂度只算 1），而三层 `if` 里套 `for` 再套 `if` 极难读懂（认知复杂度会按嵌套层数加倍重罚，见 [SonarSource Cognitive Complexity 白皮书](https://www.sonarsource.com/resources/cognitive-complexity/)）。实测在 ESLint 10 下直接可用，默认上限是 15。
- **重复代码 `jscpd`（`5.4.3`）**：按词元扫描跨文件雷同片段（例如连续 50 个词元或 10 行一模一样就报错），专门克制 AI 把一段逻辑在三个文件里各抄一份的毛病；但测试文件里准备数据的样板容易撞车，通常只扫生产源码或把测试阈值放宽。

#### （C）禁止跳过测试、禁止假测试、禁止吞掉错误

- **防跳过测试与空测试**：`@vitest/eslint-plugin`（`1.6.28`，只净增 1 个包）实测在 ESLint 10 下一次拦住四类坏习惯：
  - `vitest/no-disabled-tests`：禁止 `it.skip`、`describe.skip`、`xit`；
  - `vitest/no-focused-tests`：禁止 `it.only`、`describe.only`（防止只跑一个测试就把别的测试全漏过去；同时 Vitest 配置里 CI 默认也不放行 `.only`）；
  - `vitest/expect-expect`：禁止测试函数里一个 `expect(...)` 断言都没写（防「只调一下函数不报错就算过」的假测试）；
  - `vitest/no-conditional-expect`：禁止把 `expect` 塞进 `if` 里（否则条件不成立时断言根本没执行，测试照样绿，见 Paseo `docs/testing.md` 第 52–72 行）。
- **防吞掉错误（本次实测发现关键漏洞）**：
  - `eslint.configs.recommended` 里的 `no-empty` 默认禁止完全空白的 `catch (e) {}`，但**本次实测把代码写成 `try { foo(); } catch (e) { /* 先忽略 */ }` 后，`no-empty` 报 0 个错误直接放行**——而 AI 在压报错时最爱在空 `catch` 里写一句解释注释。
  - **堵法（零依赖）**：在 `eslint.config.ts` 里加一条语法树选择器 `no-restricted-syntax`，拦 `CatchClause[body.body.length=0]`（不管里面写多少注释，只要没有实际执行语句就报错）；再把 `@typescript-eslint/no-unused-vars` 设成 `{ caughtErrors: "all" }`（不允许抓了错误变量却不用它，哪怕加下划线 `_err` 也不放行），就能逼代码在 `catch` 里必须真正处理、包装重抛或按约定记录错误。

#### （D）「修 bug 必须附一个改之前会失败的测试」怎么用程序查

行业里有三种把这条规矩变成自动门禁的做法（参考 SWE-bench 的 `FAIL_TO_PASS` 评测机制、`stryker-js` 增量变异测试与代码覆盖率门禁）：

| 做法 | 机器怎么查 | 能挡住什么 | 挡不住什么 / 麻烦在哪 |
| :- | :- | :- | :- |
| **1. CI「旧代码 + 新测试」回退验红灯** | 当工单/提交标为修 bug 时，CI 脚本先找出本次新增或改动的 `*.test.ts`，在临时工作树里把生产代码切回合入前的基准提交、保留新测试跑一遍 Vitest：**必须至少有 1 个测试断言失败**；再切回最新提交跑一遍：**必须全绿**。 | 100% 证明这个测试在修之前真的会挂、修之后真的变绿，最贴合人说的原意，零新增依赖包。 | 如果修 bug 的同时合理改了函数参数或新增了错误码类型，把新测试放到旧代码上会**编译报错或找不到函数**，而不是「断言失败」；门禁脚本必须区分退出原因，或允许在改了接口时退回人工/验收复核。且需要明确标记哪些提交算「修 bug」（靠分支前缀、提交类型或工单标签）。 |
| **2. 改动行变异测试（Stryker `10.1.1`）** | 从 `git diff` 算出本次改动的源文件及行号范围（如 `src/a.ts:10-25`，Stryker 原生支持 `-m 文件:起止行`），自动把这几行里的 `<=` 改成 `<`、`true` 改成 `false`、删掉分支，逐个重跑相关测试；只要有一个改错没被测试抓出来就报错。 | **连新加功能也能一起查**，不怕改函数签名；本次实测证明，哪怕行覆盖率混到了 100%，只要测试没认真验返回值和边界（如漏测 `0`），变异得分立刻掉到 20% 被抓现行。 | 每次改动若产生 20 个变异点，就要多跑十几次测试（耗时几秒到几十秒，适合放 CI 而非本机每次提交）；包体较大（净增 154 个开发包）。 |
| **3. 改动行 100% 分支覆盖率** | 跑 `@vitest/coverage-v8` 拿到覆盖率报告，脚本核对 `git diff` 新增或修改的每一行、每一个分支都被测试执行过。 | 速度快（不到 1 秒），保证新修的分支没有完全裸奔。 | **只证明「代码跑过了那一行」，不证明「改之前会失败」**——如果测试只是调了一下函数、没验那个修好的字段，照样 100% 覆盖通过。 |

#### （E）覆盖率不许下降（水位线机制）与防作弊

- **Vitest 原生门槛（`@vitest/coverage-v8` `5.1.1`）**：支持在 `vitest.config.ts` 的 `coverage.thresholds` 里设 `lines`、`branches`、`functions`、`statements` 四个百分比下限，也支持 `perFile: true`（不许靠别的文件高覆盖率掩盖某个新文件 0 覆盖）和 `autoUpdate: true`（覆盖率涨了就自动改写配置文件里的数字）。
- **并行开发时的坑**：`orca-board` 以后一个工作组里可能同时有好几个工人各改各的分支（[ADR 0009](../adr/0009-work-group-per-task.md)）；如果开 `autoUpdate: true` 让每个分支都去改写 `vitest.config.ts` 里的覆盖率小数，合入时**几乎每张单都会在配置文件上撞出合并冲突**。多分支并行的项目通常采用两种替代做法之一：
  1. **CI 动态对比基准分支**：不在仓库里写死每次变动的小数，CI 上先对 `main`（或读 `main` 上次存下的覆盖率摘要构件）和当前分支各算一次覆盖率，当前分支任一指标低于 `main` 就拦下；零合并冲突。
  2. **固定高底线 + 新改动严查**：总仓设一个固定的合理底线（比如核心包分支覆盖率 85% 或 90%），同时要求本次改动的行覆盖率达到高标准，平时不改配置文件。
- **必须顺手封死的作弊口子（本次实测验证）**：在 `@vitest/coverage-v8` `5.1.1` 下，把未测试的分支加上注释 `/* v8 ignore if -- @preserve */`（注意 Vite 转换器默认会剥掉普通注释，带上 `@preserve` 后注释保留到覆盖率阶段），**原本 50% 分支覆盖率报错的代码立刻变成 100% 通过**。同理还有 `istanbul ignore`。只要在全仓检查里禁止源码注释出现 `v8 ignore` 和 `istanbul ignore`，这个后门就彻底堵死。

---

## 三、怎么给项目自己的约定写自定义 ESLint 规则或检查脚本

交办人特别问到：项目自己的规矩怎么做成检查、官方做法是什么、怎么测、维护成本高不高。按检查对象的不同，共有三档做法，各司其职：

### 3.1 三档做法对比

| 做法 | 适合查什么 | 代码量与维护成本 | 局限 |
| :- | :- | :- | :- |
| **第 1 档：ESLint 内置 `no-restricted-syntax` / `no-restricted-imports`** | 单文件里一眼能按语法结构指出来的禁令（如禁空 `catch`、禁 `process.env` 散落读取、禁跨层引包）。 | **极低**：直接在 `eslint.config.ts` 里加 5–10 行配置，零新文件、零新依赖。 | 报错文字是固定的，不能嵌动态变量名；拿不到跨文件类型信息；条件复杂时选择器字符串难读。 |
| **第 2 档：本仓内联自定义 ESLint 规则（`@typescript-eslint/utils`）** | 需要看 TypeScript 类型、需要拼出清晰具体的修复提示、或者逻辑超过一句话的代码规矩（如「除语言包外禁止中文字符串」「后台路由必须绑定接口清单里的权限定义」「禁止在测试里调 `setTimeout` 硬等」）。 | **低**：ESLint 10 的扁平配置支持直接挂本仓对象 `{ plugins: { orca: { rules: { ... } } } }`，**不用单独建包或发 npm**；一条规则通常 30–80 行 TS 代码 + 30 行正反例测试，跟着 `eslint .` 一次语法树遍历跑完，编辑器里实时标红。 | 只能逐个检查 JS/TS/TSX 代码文件，不能查 Markdown 文档、目录结构或 Git 历史。 |
| **第 3 档：独立检查脚本（`tools/check-*.ts`）** | 跨文件对齐、查 Markdown / JSON / 目录树、查 Git 改动范围、调外部接口核对（如本仓现有的 `check-stopgap.ts`、`check-adr.ts`、`check-glossary.ts`，以及双语键对齐、生成物防漂移）。 | **中**：本仓已有成熟范式（纯函数收数据源接口 + Vitest 单测），每套约 100–600 行 TS。 | 编辑器不会边敲代码边标红，要跑 `pnpm run check` 或提交钩子时才触发。 |

### 3.2 官方写自定义规则与测试的标准做法（本次实测）

`typescript-eslint` 官方文档（[Custom Rules](https://typescript-eslint.io/developers/custom-rules/)）推荐的标准组合是 `@typescript-eslint/utils`（写规则）加 `@typescript-eslint/rule-tester`（测规则）：

- **依赖成本几乎为零**：因为本仓已经装了 `typescript-eslint@8.73.0`，这两个同版本的包在本地缓存里大部分依赖早已存在，实测安装只净增 2 个小包。
- **能拿到完整编译器类型信息**：在自定义规则里调 `ESLintUtils.getParserServices(context)` 就能拿到 TypeScript 的 `TypeChecker`——不仅能看代码表面长什么样，还能查某个变量到底是不是来自 Zod 清单的类型、某个返回值的真实类型里含不含未处理的错误分支。
- **测试跑得极快**：把 `@typescript-eslint/rule-tester` 的生命周期挂到 Vitest 上，只需列两组字符串：`valid`（应该放行的好代码）和 `invalid`（应该拦下的坏代码及预期报错编号）。**本次实测**写了一条「禁止在非语言包文件里写死中文文案（含普通字符串和 JSX 文字）」的规则并配 4 组正反例，在 Node `26.13.1` + ESLint `10.15.0` + Vitest `5.1.1` 下**全程仅耗时 23 毫秒**（含模块加载共 254 毫秒）。

### 3.3 给 AI 看的报错写法：把「怎么改」塞进报错文字

OpenAI 在 [Harness engineering](https://openai.com/index/harness-engineering/)（「Enforcing architecture and taste」节）里专门总结了一条经验：**自定义 lint 最大的威力，是报错文字由自己写，可以把修复步骤直接塞进 AI 的上下文里**。Noodle 仓库的架构检查脚本（[`poteto/noodle` commit `82d2921`，`scripts/lint-arch.sh` 第 11–21 行](https://github.com/poteto/noodle/blob/82d2921/scripts/lint-arch.sh#L11-L21)）也是每条报错固定输出三行：`Violation`（错在哪）、`Fix`（该怎么改）、`See`（对应哪页原则文件）。

对比两种报错对 AI 的效果：
- 普通报错：`Unexpected import from '../server/db.ts'.` —— AI 往往会试着换个相对路径、包一层动态 `import()`，白烧好几轮 token。
- 带改法的自定义报错：`看板代码不准直接引用后台内部文件（../server/db.ts）。需要的数据格式请放到 packages/contract 里定义，再通过后台接口获取（见 docs/adr/0006-one-interface-for-board-and-ai.md）。` —— AI 看一眼就知道正路在哪，一次改对。

---

## 四、TypeScript 多包项目（pnpm workspace）的目录排法与边界守法

### 4.1 两种主流多包目录排法对比

在 pnpm 多包仓库里，业界主要有两种排法（同时还要考虑 [decisions.md](../decisions.md) 第 27 条「以后给外面的人装和升级」怎么打包）：

| 排法 | 目录长什么样（结合 #39 初稿举例） | 优点 | 缺点与打包注意点 |
| :- | :- | :- | :- |
| **A. `apps/*` + `packages/*` 两层分法**（Turborepo、ccusage 等采用） | `apps/server`、`apps/board`、`apps/cli`（最终跑起来的程序）；`packages/contract`（被共用的库）；外加根部 `tools/`、`docs/`。 | **角色一眼分明**：`apps/` 下都是可运行终端产物、互相绝不许引用；`packages/` 下都是被依赖的底座。天然契合「三端只通过接口清单打交道」的星型结构，写边界规则只需一句「`apps/*` 只准引 `packages/*`」。 | 如果最终给外面的人装的是**一个合并后的 npm 包**（比如 `npm install -g orca-board` 一次装好后台、看板静态网页和 `orca` 命令），需要定清楚哪个包当对外发布的主壳（或加一个打包汇总步骤把三者收进去）。 |
| **B. 全放 `packages/*` 扁平分法**（Paseo、Vibe Kanban、Happy、Gemini CLI 等采用） | `packages/contract`、`packages/server`、`packages/board`、`packages/cli` 全部平级放在 `packages/` 下。 | 少一层目录；所有子包路径深度一致（都是两层 `packages/<名>`），配置脚本统一。 | 从文件夹名字看不出谁是底座库、谁是顶层应用，必须在边界检查配置里手动把每个包标上层级（谁在底、谁在上），否则容易引乱。 |

**与「给外面的人装」相关的工程事实**：
- 开发和测试期：本仓已开 Node 26 原生擦除类型模式（`erasableSyntaxOnly: true`）。**本次实测**在 pnpm workspace 里让 `@orca/server` 通过 `"@orca/contract": "workspace:*"` 引用子包，且 `@orca/contract` 的 `package.json` 直接写 `"exports": { ".": "./src/index.ts" }`，**不用跑任何构建步骤，Node 26 就能直接跑通跨包引用**。
- 对外分发期：Node 官方规范规定，哪怕是 Node 26，**对 `node_modules` 里装进来的外部包默认拒绝直接执行 `.ts` 文件**（防止慢和类型方言冲突）。因此给外面的人装的发布物，构建时仍需用 `tsc` 或打包器把 `.ts` 转成 `.js`（看板网页本身也要构建成静态资源由后台托管）。

### 4.2 开源同类项目的实际目录结构对照

以下均核对自各项目官方仓库源码（查询日期 2026-12-06）：

1. **Paseo**（[`getpaseo/paseo` commit `39fffe8`](https://github.com/getpaseo/paseo/tree/39fffe8)）：采用 `packages/*` 平铺 13 个包——其中 `packages/protocol` 放共用协议与校验（对应接口清单），`packages/client` 放客户端 SDK，`packages/server` 放本机常驻后台，`packages/cli` 放命令工具，`packages/app` 放电脑和手机界面；另配 `knip.json` 查死代码与依赖漂移。
2. **Agent Orchestrator**（[`OrchestratorInc/agent-orchestrator` commit `ea22ed3`](https://github.com/OrchestratorInc/agent-orchestrator/tree/ea22ed3)）：根部按职责拆成 `contracts/`（契约）、`backend/`（Go 后台）、`frontend/`（React 界面）、`packages/`（共用前端与云端客户端包）、`translations/`（多语言）、`scripts/`、`docs/`。用根脚本 `api:spec` + `api:ts` 从后台定义生成前端类型，并在 CI 跑 `git diff --exit-code` 严防手改生成文件（`package.json` 第 8 行）。
3. **Vibe Kanban**（[`BloopAI/vibe-kanban` commit `09576b3`](https://github.com/BloopAI/vibe-kanban/tree/09576b3)）：Rust 后台放 `crates/`，前端用 `pnpm-workspace.yaml` 管 `packages/web-core`、`packages/local-web`、`packages/remote-web`、`packages/ui`，外加对外安装壳 `npx-cli/`；`scripts/` 里放 `check-legacy-frontend-paths.sh`（拦旧路径回潮）和 `check-unused-i18n-keys.mjs`（拦废翻译键）。
4. **Happy**（[`slopus/happy` commit `ecbe32f`](https://github.com/slopus/happy/tree/ecbe32f)）：`packages/` 下拆成 `happy-wire`（共用通信协议与 Zod 消息格式）、`happy-server`（后台）、`happy-cli`（终端驱动命令工具）、`happy-app`（手机与网页端）——同样是「一个薄协议包居中，后台、命令工具、界面三方只认协议包」的结构。
5. **ccusage**（[`ryoppippi/ccusage` commit `6ba68ce`](https://github.com/ryoppippi/ccusage/tree/6ba68ce)）：标准 pnpm workspace，用 `apps/*` 放各个命令行与 MCP 入口，用 `packages/*` 放内部共用逻辑和终端展示组件，`pnpm-workspace.yaml` 用 `catalog:` 集中锁死所有子包共用的第三方依赖版本（避免一个子包升了 Zod 另一个没升）。

### 4.3 怎么用程序守住目录结构和包边界

要做到「AI 不准在根目录乱建文件夹、不准跨包偷引内部实现、生成的代码跟清单永远一致」，需要三道锁配合：

1. **包出口硬封锁（`package.json` 的 `exports` + 禁跨包相对路径）**：
   - **本次实测**：给 `@orca/contract` 设 `"exports": { ".": "./src/index.ts" }` 后，当 `apps/server` 试图写 `import { x } from "@orca/contract/src/secret-internal.ts"` 时，`tsc` 当场报 `TS2307` 编译失败，Node 26 运行时也当场抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`。
   - **必须补上的唯一绕过口**：正如 Nimbalyst 仓库边界脚本里的真实事故记录（[`nimbalyst/nimbalyst` commit `8356823d`，`scripts/check-runtime-host-boundary.mjs` 第 10–16 行](https://github.com/nimbalyst/nimbalyst/blob/8356823d/scripts/check-runtime-host-boundary.mjs#L10-L16)：AI 曾写出 `../../../../../electron/src/...` 的超长相对路径，直接跨过包名偷引了另一个包的 51 个内部文件），必须在 ESLint 或 `dependency-cruiser` 里再加一条：**任何子包里的代码一律不准用相对路径引到自己包目录之外**，跨包只能引 `@orca/*` 包名。两道合起来就没有死角。
2. **顶层目录白名单与文件命名检查**：
   - 现成工具 `@ls-lint/ls-lint`（`2.3.2`）可以查全仓文件名必须用烤肉串式小写（`kebab-case`，如 `parse-json.ts`）；但**本次实测发现它的 `.dir` 正则规则会对所有深层子目录递归生效**（除非逐层写配置并把 `node_modules`、`.git` 加入忽略），用来单查「仓库根目录只准放哪几个顶层文件夹和配置文件」反而不直观。
   - 查顶层目录白名单更稳的做法，是像本仓 `tools/check-*.ts` 一样扫一遍 `git ls-files` 的第一段路径：不在允许清单（如 `apps`、`packages`、`tools`、`docs`、`charters`、`.github`、`.githooks` 及登记过的根配置文件）里的任何新文件或新目录，CI 直接拦下并提示该放哪。
3. **pnpm 依赖一致性与生成物防漂移**：
   - 在 `pnpm-workspace.yaml` 里用 pnpm 原生的 `catalog:` 统一写 `zod`、`vitest`、`typescript` 等版本号，子包里只写 `"zod": "catalog:"`，从根上杜绝不同子包装了两个版本的库。
   - 从 `packages/contract` 自动生成的命令工具帮助、接口说明书等文件（[ADR 0010](../adr/0010-one-contract-cli-for-ai.md)），按 Agent Orchestrator 的做法在 `pnpm run check` 里重跑一遍生成器并比对内容（或 `git diff --exit-code`）：谁改了清单忘了重新生成，或者谁绕过清单手改了生成出来的文件，当场失败。

---

## 五、怎么防「临时补丁」（压症状的修法）

结合 [ADR 0004](../adr/0004-no-stopgaps-rules-enforced-by-programs.md) 对临时补丁的定义，行业里把防线分成两半：**能抓出客观特征的，用程序直接封死逃生门；没有固定语法特征的，写成简短核对表交给独立的验收和审计角色逐条过筛**。

### 5.1 程序能直接堵死的七类「逃生门」

| 常见的凑合 / 压症状手法 | 用什么程序手段直接拦下 |
| :- | :- |
| **1. 加行内注释把报错消音**（`eslint-disable`、`@ts-ignore`、`v8 ignore`） | `eslint.config.ts` 已开 `noInlineConfig: true` + `ban-ts-comment`；**还需补一条全仓禁 `v8 ignore` / `istanbul ignore` 注释检查**。 |
| **2. 用 `any` 或 `as` 强转糊弄编译器** | `eslint.config.ts` 已开 `no-explicit-any`、`no-unsafe-*`、`consistent-type-assertions: never`；还需防 `JSON.parse` 返回 `any`（本仓已有 `src/parse-json.ts` 返回 `unknown`，可用 ESLint `no-restricted-properties` 禁止业务代码直接调原生 `JSON.parse`，强制走带 Zod 校验的入口）。 |
| **3. 测试偶发不过就开自动重跑、加 `.skip`、或加 `setTimeout(500)` 硬等** | `vitest.config.ts` 锁死 `retry: 0`；开 `@vitest/eslint-plugin` 禁 `.skip` / `.only` / 空测试 / 条件断言；测试文件里用自定义规则禁固定毫秒数的 `sleep` / `setTimeout` 硬等（强制用事件或假时钟 `vi.useFakeTimers()`）。 |
| **4. 报错不知道怎么处理就 `catch {}` 吞掉或返回空值兜底** | 语法树规则禁 `CatchClause[body.body.length=0]`（连只写注释的空 `catch` 一起拦）+ `caughtErrors: "all"`。 |
| **5. 写句 `// TODO: 以后重做` 就交差** | ESLint 内置 `no-warning-comments`（禁未登记的 `TODO`、`FIXME`、`HACK`、`XXX`），配合本仓已有的 `tools/check-stopgap.ts`——真属于收不回来的事必须写 `STOPGAP(#工单号)` 绑到未关闭工单上，否则不许留尾巴。 |
| **6. 工人 AI 嫌规则严，自己去把 `eslint.config.ts`、`tsconfig.json`、`tools/check-*` 改松** | **权限与范围双锁**：① 提交差异检查（呼应 [ADR 0009](../adr/0009-work-group-per-task.md) 第 5 步和快车道规则）：凡是改动碰到根配置文件、`.githooks/`、`.github/workflows/`、`tools/` 的工单，非专门基建工单一律直接判失败；② 在 AI 运行端用钩子或文件权限把这些守护文件设为只读。 |
| **7. 不停往老函数里叠 `if (某特例)` 分支、到处复制粘贴** | 开 `sonarjs/cognitive-complexity`（分支嵌套一多直接超标报错，逼着重新理顺结构）+ `jscpd` 重复代码门禁。 |

### 5.2 程序查不出、只能靠判断拦下的部分（给验收和审计用）

下面四件事在语法上完全合法、测试也能全绿，机器分不出来，只能写进一页简短的判断标准，由每次新起的**验收**和**审计**（[ADR 0009](../adr/0009-work-group-per-task.md)，与写代码的工人不同家模型）对照工单和改动差异逐条核对：

1. **治标还是治根**：修 bug 时，改动是不是落在了产生错误状态的那一处（源头），还是在下游消费的地方加了一句「如果数据坏了就跳过」（压症状）？
2. **通用逻辑里混进特例（Ousterhout 红旗：Special-General Mixture）**：底层共用模块里有没有出现专门为某一个上层场景硬写的 `if (caller === ...)` 分支？
3. **浅包装与无意义间接层（Ousterhout 红旗：Pass-Through + 假想接缝）**：新加的类、接口或辅助函数，除了把参数原封不动传给下一层以外，有没有真正藏住复杂度？新抽的抽象接口是不是只有一个实现？
4. **顺手改（Paseo `coding-standards.md` 第 9 行：No "while I'm at it" cleanups）**：改动里有没有混进工单没要求的重命名、格式整理或「顺手加的小功能」？

---

## 六、让代码库方便 AI 读和改：Anthropic、OpenAI、Google 官方建议

### 6.1 三家一手资料里的硬数字与共识

1. **Anthropic（Claude Code 官方文档）**（[`code.claude.com/docs/en/best-practices`](https://code.claude.com/docs/en/best-practices)、[`code.claude.com/docs/en/memory`](https://code.claude.com/docs/en/memory)，查询日期 2026-12-06）：
   - **根说明文件长度目标：200 行以内**（`memory.md` 第 90 行）：官方明确指出，单份 `CLAUDE.md`（或 `AGENTS.md`，Claude Code 现已支持直接读 `AGENTS.md`）越长，占用上下文越多，AI 遵守每条指令的比例反而越低。注意用 `@文件名` 导入别的文档**不会**省上下文，因为导入的文件会一并在启动时塞进去。
   - **按路径局部加载（`.claude/rules/` 与子目录文件）**：只在改某一部分代码（如 `apps/board/**`）才用得上的规矩，放进带 `paths` 匹配的 `.claude/rules/*.md` 或对应子目录的说明文件里，平时不占额度，碰到那块文件时才自动读入（`memory.md` 第 66、90 行）。
   - **别在说明文件里抄目录树，也别全大写吼 AI**（`best-practices.md` 第 616–621 行）：官方专门列出「可以停止做的事」——AI 自己会扫目录读代码，在说明文件里手写架构目录树既占地方又容易过期；拼命写 `IMPORTANT` / 全大写只会让新模型过度僵化，**绝不能破的规矩应该做成钩子（Hook）或 lint，而不是把字放大**。

2. **OpenAI（Codex 源码与百万行全 AI 实验报告）**（[`openai/codex` commit `57a86aa`，`codex-rs/config/src/config_toml.rs` 第 76 行](https://github.com/openai/codex/blob/57a86aa/codex-rs/config/src/config_toml.rs#L76)、[`codex-rs/core/src/agents_md.rs` 第 1–65 行](https://github.com/openai/codex/blob/57a86aa/codex-rs/core/src/agents_md.rs#L1-L65)；[Harness engineering](https://openai.com/index/harness-engineering/)；开放规范 [agents.md](https://agents.md/)）：
   - **源码硬上限：默认 `32 KiB`（`32 * 1024` 字节）**：Codex 从仓库根目录（`.git` 所在处）一路往下扫到当前工作目录，把沿途找到的 `AGENTS.md` 按从上到下的顺序拼起来；一旦总字节数超过 `DEFAULT_PROJECT_DOC_MAX_BYTES`（32 KiB），后面的说明文件会被直接截断丢弃并打警告。
   - **根 `AGENTS.md` 只写约 100 行当「地图」，不写百科全书**（`harness-engineering`「We made repository knowledge the system of record」节）：OpenAI 团队在百万行项目里把根 `AGENTS.md` 控制在约 100 行，只放核心规矩、常用命令和指向 `docs/` 各专题文档的链接（渐进式披露）。
   - **仓库外的知识对 AI 等于不存在**：口头约定、聊天记录里的决定如果不落进仓库文件里，每次新起的 AI 都看不见；反过来，仓库里的过期文档会持续误导 AI，他们专门配了自动检查核对文档链接和索引最新。
   - **偏好稳定、「无聊」、易推理的技术与本仓可控的小工具**：接口稳定、训练语料丰富的库 AI 最不容易写错；有时与其引入一个行为黑盒的外部小包，不如在仓内写一个带完整测试的几十行函数，AI 反而看得清、改得准。

3. **Google（Gemini CLI 官方文档与源码）**（[`google-gemini/gemini-cli` commit `8ba1fdb`，`docs/cli/gemini-md.md` 第 15–45、85–102 行](https://github.com/google-gemini/gemini-cli/blob/8ba1fdb/docs/cli/gemini-md.md#L15-L102)）：
   - **三层按需加载（Just-in-time context）**：第一层全局、第二层项目根目录、第三层在 AI 调用工具读写某个子目录时，才即时扫描那个子目录下的说明文件拼进去。
   - **多工具共用一份 `AGENTS.md`**：Gemini CLI 支持把 `context.fileName` 配成 `["AGENTS.md", "GEMINI.md"]`；Claude Code 支持直接读 `AGENTS.md` 或像本仓现在这样在 `CLAUDE.md` 里写一行 `@AGENTS.md`。这意味着**全仓只维护一份简短的根 `AGENTS.md`（需要时在各子包下放简短的子包 `AGENTS.md`），就能同时喂给三家 AI，不用维护三份重复文件**。

### 6.2 让代码本身好读好改的四条实操结构特征

1. **源码和测试紧挨着放（同目录 `foo.ts` + `foo.test.ts`）**：本仓目前就是这个做法。AI 改 `foo.ts` 时不用跨半个仓库去 `tests/` 镜像目录找对应测试，一眼就能看到并顺手跑单文件测试 `vitest run path/to/foo.test.ts`。
2. **文件名字直接对应职责、全仓统一小写连字符（`kebab-case`）**：避免同一个目录里既有 `parseJson.ts` 又有 `parse-json.ts` 还有 `utils.ts` / `helpers.ts` 这种什么都往里塞的杂物桶名字（AI 搜索定位最怕满仓几十个重名的 `index.ts` 和 `utils.ts`）。
3. **子包导出边界强制写清返回类型（`explicit-module-boundary-types`）**：这样 AI 读一个调用方文件或被调模块入口时，光看函数头就知道进出数据长什么样，不用顺藤摸瓜把下面五层实现全读进上下文。
4. **一条总检查命令 + 可单文件秒跑的子命令**：像本仓 `pnpm run check` 兜全部门禁，同时保留按单文件跑 `vitest run <文件>` 和 `eslint <文件>` 的能力，让工人在修改循环里 1 秒内拿到反馈，不白等全量检查。

---

## 七、看板中英双语：文字放法、多语言库对比与防写死检查

### 7.1 界面文字在仓库里的三种常见放法

这里有一个跟 [ADR 0010](../adr/0010-one-contract-cli-for-ai.md)（「出错统一带：错误代码、给交办人看的中文说明、给 AI 的提示」）直接相关的结构取舍：

| 放法 | 目录示意 | 优点 | 缺点与注意点 |
| :- | :- | :- | :- |
| **1. 集中放在看板包内** | `apps/board/src/locales/zh-CN.ts`（或 `.json`）与 `en.ts` | 最简单；看板自己的按钮、标题、空状态都在一处，双语文件左右对照一目了然（Paseo 采用 `src/i18n/resources/en.json` + `zh-CN.json`）。 | 如果后台接口返回的错误说明、或者命令工具的 `--help` 说明也要支持中英两种语言，放在 `apps/board` 里后台就用不上。 |
| **2. 按界面功能模块就近放** | `apps/board/src/features/tasks/locales/{zh-CN,en}.ts` | 删改某个界面模块时，它的文案跟着一起删改，不容易留死键。 | 语言文件散在十几个子目录里，想通读检查用词统不统一（比如词汇表检查）要扫很多小文件。 |
| **3. 共享文字放 `packages/contract`（或 `packages/i18n`），纯界面装饰字放 `apps/board`** | 接口错误码对应的中英文说明跟着接口清单走（或者后台只回标准错误代码和参数，由看板按当前语言翻译展示）；看板自己的按钮标签放 `apps/board/src/locales/`。 | **跟 ADR 0010 不打架**：如果看板切到英文，后台报错显示在看板上也能跟着变英文（不会出现英文界面弹出中文报错）；词汇表「别说」检查只需重点盯这两处目录。 | 要提前约定清「后台接口到底直接回翻译好的文字，还是回错误代码 + 参数由看板查表渲染」（若后台也要直接给人看双语报错，查表数据就得放在共用包里）。 |

### 7.2 主流多语言方案对比（2026-12-06 查询与 React 19 实测）

在 `react@19.1.10` + `@types/react@19.3.0`（基础共 135 个包）之上，实测四套主流方案加一套「零依赖纯 TypeScript 字典」的对比：

| 方案 | 今天可装版本（最新日期） | 实测净增包数 | 跟 React 19 / TS 6 的配合与特点 | 取舍（重不重、复数与插值怎么管） |
| :- | :- | -: | :- | :- |
| **`i18next` + `react-i18next`** | `27.2.4`（11-22）+ `18.0.3`（11-19） | **+3** | 用得最广（Vibe Kanban、Paseo 均用它）；`i18next` 自身 0 运行时依赖，同伴依赖已正式支持 TS 5/6/7 和 React 18/19；配 10 行类型声明就能让写错键名或漏传 `{count}` 参数直接在 `tsc` 编译时报错。 | 极轻、稳、AI 训练语料最多最熟悉；支持英文单复数（`1 question` vs `2 questions`，中文不分单复数也能同键适配）。 |
| **`react-intl` + `@formatjs/cli`**（FormatJS） | `12.2.0`（11-18）+ `6.20.0`（11-17） | **+8** | 严格遵循国际标准 ICU MessageFormat 语法（如 `{count, plural, one {# question} other {# questions}}`），大厂国际化标准。 | ICU 复数/选择语法写起来略繁琐，但表达力强、无魔法编译宏。 |
| **`@inlang/paraglide-js`** | `3.2.2`（11-10；最新 `3.5.0` 在 14 天内） | **+30** | 构建时把每条翻译直接编译成独立的纯 TypeScript 函数（如 `m.status_running()`），浏览器端零运行时库、没用到的词条自动摇树剔除，参数和键名 100% 编译期类型安全。 | 需要在构建链路（Vite 插件或预构建命令）里挂编译器生成代码。 |
| **`@lingui/core` + `react` + `cli`** | `6.12.0`（11-03） | **+111** | 运行时极小，靠编译期宏抽取文字。 | 开发命令行依赖重（拉进整套 Babel 抽取链共多出 111 个包），且宏语法在纯 `tsc` 原生模式下需要额外插件配合。 |
| **零依赖：纯 TypeScript 类型字典 + `Intl`** | Node / 浏览器原生 | **0** | 以 `zh-CN.ts` 导出常量对象并推导出 `Messages` 类型，令 `en.ts satisfies Messages`——**只要英文漏翻一条、多写一条、或插值函数参数不对，`tsc` 当场报错**；单复数和日期数字格式直接调浏览器标准 `Intl.PluralRules` / `Intl.DateTimeFormat`。 | **中英两语、词条几百条规模下几乎零成本**；如果将来要扩到十几种语言、接外部专业翻译平台导 `.po`/JSON 文件，不如 `i18next` 或 `react-intl` 现成工具多。 |

*注：曾很流行的轻量库 `typesafe-i18n` 最新版停在 `5.27.1`（2026-02），更新明显放缓且同伴依赖声明还停在早期 TS，不建议新项目重度绑死。*

### 7.3 怎么用程序防止把界面文字写死在代码里

把界面文字写死在代码里有两类位置：**JSX 标签/属性里**（如 `<button>发送</button>`、`<input placeholder="Search..." />`）和 **普通逻辑代码里**（如弹窗提示 `toast("已保存")`、状态文字映射表 `{ idle: "空闲" }`）。

1. **现成 ESLint 多语言插件实测对比（ESLint 10.15.0 + `strictTypeChecked`）**：
   - `eslint-plugin-i18next`（`6.1.5`，净增 2 个包）：**实测可跑**，`i18next/no-literal-string` 能拦 JSX 文字和指定属性（如 `placeholder`、`aria-label`、`title`、`alt`）；即使不用 `i18next` 运行时，这条规则本身也只是扫 JSX 语法树，可独立借用。
   - `eslint-plugin-formatjs`（`8.1.4`，净增 36 个包）：**实测可跑**，正式声明支持 ESLint 10，`formatjs/no-literal-string-in-jsx` 专门拦 JSX 里的裸文字和可访问性属性。
   - `eslint-plugin-lingui`（`0.16.0`，净增 7 个包）：**实测可跑**，正式声明支持 ESLint 10 和 TS 6，但报错提示会引导人用 Lingui 的 `<Trans>` 标签。
2. **所有现成英文插件的共同盲区——不敢全拦普通 JS 字符串**：
   - 只要把规则设成「连普通 JS 字符串字面量也全拦」，代码里的 `"POST"`、`"application/json"`、`"keydown"`、CSS 类名全都会报警，误报多到没法用；所以各家默认都只拦 JSX 标签和少数属性。结果就是：**AI 在函数里写 `const tip = "连接断开"` 再传进组件变量 `{tip}`，纯靠现成 JSX 规则会漏过去**。
3. **中英双语项目特有的高准度组合拳（零误报闭环）**：
   - **第一道（拦所有写死的中文，含普通 JS 字符串）**：在 `apps/board/src/**`（排除 `locales/**` 和 `*.test.*`）开启一条约 30 行的本仓自定义 ESLint 规则（见三、3.2 实测）——凡是字符串字面量、模板字符串或 JSX 文字里含有中文字符（`[\u4e00-\u9fff]`），一律报错。因为技术标识符、HTTP 方法、事件名、CSS 类名全是英文，**代码里出现中文 100% 是漏放进语言包的界面文字，误报率为零**。
   - **第二道（拦 JSX 里写死的英文）**：对 `apps/board/src/**/*.tsx` 启用 `no-literal-string-in-jsx`（或 `i18next/no-literal-string` 的 `jsx-only` 档，配齐 `placeholder`、`title`、`aria-label`、`alt` 属性检查），防止 AI 在按钮里直接写英文 `<button>Submit</button>`。
   - **第三道（双语词条对齐与死键检查）**：像 Paseo（`docs/i18n.md` 第 97 行）和 Vibe Kanban（`scripts/check-unused-i18n-keys.mjs`）那样，在测试或 `check` 里核对四件事：① `zh-CN` 和 `en` 的键集合一模一样；② 值不准为空字符串，也不准在 `zh-CN` 里原样照抄英文（专有名词白名单除外）或在 `en` 里残留中文字符；③ 两边的插值占位符（如 `{name}`、`{{count}}`）完全一致；④ 没有代码里已经不用的僵尸键。

---

## 八、开发文档与外部中英使用说明怎么分开放，以及代码之外的「程序守规矩」

### 8.1 四类文档怎么分开放（对照开源项目与本仓现状）

按 #39 梳理，本仓一共有四类性质完全不同的文字资产。参考 Paseo（[`getpaseo/paseo` `docs/` 与 `public-docs/`](https://github.com/getpaseo/paseo/tree/39fffe8)）和 Agent Orchestrator（[`docs/documentation-map.md` 第 1–88 行](https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/docs/documentation-map.md#L1-L88)）的做法，外人在 GitHub 打开仓库第一眼找的是根目录 `README.md`，而开发期 AI 第一眼读的是 `AGENTS.md`：

| 文档类别 | 读者是谁 | 开源项目常见放法与本仓衔接情况 |
| :- | :- | :- |
| **1. 给外面装和用的人看的说明书（中英两份）** | 装这套工具的人（不关心内部 ADR 和调研） | **入口**：仓库根目录放 `README.md` 和 `README.zh-CN.md`（或主 `README.md` 用中文、配 `README.en.md`，第一行互放语言切换链接；注：若以后发布到 npm，npm 页面默认展示包里的 `README.md`，国际开源项目多以英文做 `README.md`、第一行链向中文版 `README.zh-CN.md`）。<br>**详细安装升级与使用手册**：单独放在一个专给外部读者看的目录，不跟 ADR 混在一起——常见有 **`docs/guide/`**（分 `zh-CN/` 和 `en/`，或同目录双后缀）或像 Paseo 那样在根部单列 **`public-docs/`**（彻底与对内的 `docs/` 物理隔开）。 |
| **2. 开发与工程治理文档** | 本仓干活的 AI 与维护者 | `AGENTS.md`（`CLAUDE.md` 指向它）、`GLOSSARY.md`、`docs/decisions.md`、`docs/adr/`、`docs/research/`、`docs/agents/`。<br>*现状事实*：本仓现有 10 篇 ADR、决定记录以及 `tools/check-adr.ts`、`tools/check-glossary.ts` 都已经按 `docs/adr/` 和 `docs/decisions.md` 写好了相对链接与扫描路径；**保持这几处原地不动、把新增的对外使用手册放进独立的 `docs/guide/`（或根部 `manual/` / `public-docs/`），不用重改现有全部链接和检查脚本**。另可学 Agent Orchestrator 在 `docs/README.md` 放一页短短的文档地图，写明哪类内容去哪找。 |
| **3. 自动生成的接口与命令参考书**（[ADR 0010](../adr/0010-one-contract-cli-for-ai.md)） | 调接口的人、AI 或排障查阅 | 放进专门标明「自动生成、勿手改」的子目录（如 `docs/reference/`），由脚本从 `packages/contract` 的 Zod 清单直接生成；CI 每次重跑生成并核对无差异，禁止手改。 |
| **4. AI 角色章程源文件**（[ADR 0008](../adr/0008-role-charters.md)） | 被中枢拉起的规划、工人、验收、审计等角色 | 它们不是给人读的说明文档，而是**程序运行时要读取并按各家格式安装出去的产品资产**（就像 Agent Orchestrator 把技能资产放在代码包下嵌进发布物一样）。放在独立的 `packages/charters/`（或顶层 `charters/`）比混在 `docs/` 里更清楚：既方便打包分发给外面装工具的人，也方便 `tools/check-glossary.ts` 和 150 行上限检查直接按目录精准扫描。 |

### 8.2 中英文两份外部说明怎么排、怎么防一边改了另一边忘改

开源项目排双语长文档主要有两种目录形式：

1. **分语言子目录（`docs/guide/zh-CN/install.md` 与 `docs/guide/en/install.md`）**（Vite、Rspack、Vue 等广泛采用）：
   - 好处：同一种语言内部的相对链接（如 `[升级](upgrade.md)`）不用带语言后缀，整套目录将来要挂静态文档站（如 VitePress / Starlight）是天然标准结构；也能直接用规则检查 `en/` 目录里不准混进中文字符。
2. **同目录双后缀（`public-docs/install.md` 与 `public-docs/install.zh-CN.md`）**（Paseo 采用，见 [`docs/website-i18n.md` 第 35–75 行](https://github.com/getpaseo/paseo/blob/39fffe8/docs/website-i18n.md#L35-L75)）：
   - 好处：`ls` 一眼就能看出哪篇缺了翻译，改一篇时旁边的翻译文件就在眼皮底下。

**怎么用程序防双语说明走样**（Paseo `src/content-translations.test.ts` 的实证做法）：
- **文件成对检查**：`zh-CN` 有的相对路径，`en` 必须一一对应存在，缺任何一边检查直接不过。
- **标题骨架与代码块对齐检查**：解析两边 Markdown 的标题层级和数量（如一级标题 1 个、二级标题 4 个），或者要求翻译标题带上相同的英文锚点 `{#install}`；甚至可以检查两边代码块（命令示例）的数量一致，防止英文版更新了安装命令、中文版还留着旧命令。
- **死链检查**：扫文档里所有相对路径链接和 `#锚点`，指向不存在的文件或标题当场报错。

### 8.3 代码之外：文档和 AI 的动作怎么「用程序守规矩」

除了扫仓库里的代码，行业和本仓已经在以下三个层面对文档和 AI 动作做硬拦截：

1. **AI 工具调用与本机命令出口拦截（Hooks vs 命令替身）**：
   - **各家 AI 自带的生命周期钩子**：例如 Claude Code 的 `PreToolUse` / `PostToolUse` / `Stop` 钩子（[`code.claude.com/docs/en/hooks`](https://code.claude.com/docs/en/hooks)）——在 AI 执行写文件或跑命令**之前**触发脚本，脚本以退出码 `2` 退出就能硬拦下该动作，并把标准错误输出直接喂回给 AI 让它重改（比如直接拦住工人修改受保护的配置文件或往禁止目录写东西）。
   - **各家钩子不一致时的通吃做法——PATH 命令替身（Shim）**：本仓 [ADR 0009](../adr/0009-work-group-per-task.md) 第 59 行已经查明不同家 AI 对未授权操作的脾气不同（有的支持钩子拦截，有的无人值守时会悄悄跳过），因此本仓在 `tools/check-outbound-github.ts` 和 `tools/check-git-push.ts` 采用的「在 `PATH` 前面放同名替身脚本」是跨所有 AI 厂家（Claude、Codex、agy）乃至人工敲命令都无法绕过的底层卡口。以后凡是收不回来的外部动作或高危 git 操作（如禁止工人在自己终端里直接敲 `git merge` 合入主干，见 [ADR 0010](../adr/0010-one-contract-cli-for-ai.md) 第 67 行），走命令替身或后台凭证鉴权比单靠某一家 AI 的钩子更稳。

2. **发工单、提 PR 与做计划的结构门禁**：
   - **GitHub 网页表单的盲区**：GitHub 虽然提供 `.github/ISSUE_TEMPLATE/*.yml` 必填项表单，但**只对人在网页上点按钮填单生效**；AI 在终端敲 `gh issue create --title ... --body ...` 或调 API 时，GitHub 服务器根本不校验表单必填项，空正文也能发出去。
   - **真正拦得住的做法**：① 在 AI 调的命令入口（以后的 `orca` 命令工具，或现在的 `gh` 替身 / GitHub Actions 工单检查任务）里按 [ADR 0009](../adr/0009-work-group-per-task.md) 第 38 行核对——功能工单正文缺了「目标」「不做什么」「怎么验证」任一小节，程序直接拒绝创建或拒绝流转派工；② 对 PR 改动文件列表跑自动核对，超出规划工单声明范围的改动不许合入。

3. **文档、章程与调研文件的自动检查**：
   - **格式与结构（`markdownlint-cli2` `0.24.2` 或自写 TS 检查）**：`markdownlint-cli2` 可查标题跳级、未标语言的代码块等通用格式；而针对项目特定体裁的硬规矩，自写 TS 小检查最准——例如本仓已有的 `check-adr.ts`（核对每篇 ADR 必含「考虑过的做法」）和 `check-glossary.ts`（核对禁用词）。
   - **可直接推广到章程和调研的同类检查**：
     - **角色章程检查**（落实 [ADR 0008](../adr/0008-role-charters.md) 第 10 行）：脚本核对每份章程行数 `<= 150`、必填头部字段（模型、推理强度、权限）齐全且符合枚举、没有未替换的占位符、所在目录内不含脚本文件、生成的各家角色定义文件与源文件完全一致。
     - **调研报告检查**：例如核对 `docs/research/*.md` 是否写明了 `查询日期：YYYY-MM-DD`、是否残留了未解析的搜索跳转短链或失效的仓内相对链接（隐私与本机路径已由 `gitleaks` 钩子兜底）。
