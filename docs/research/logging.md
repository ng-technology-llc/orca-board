# 记录怎么做到出错能查、又不把硬盘写爆

> 第 44 号工单调研结论。查询与实测日期：2026-12-06（本机实测环境：Linux x64、Node `26.13.1`、内置 SQLite `3.54.1`、`pnpm 12.22.0`）。只查事实、写取舍，注明一手出处，不替交办人定功能、不定方案（[ADR 0002][adr-0002]）。

## 最要紧的事实（一页看完）

1. **「出事能查细账」和「平时不写爆盘」不矛盾，矛盾来自把所有东西按同一种法子往一个文件里塞。** 业界通行做法是拆成三层：**操作记录**（谁因什么叫醒了谁、改了哪张工单、结果如何）条数少、绝不抽样、留几个月也才几 MB；**使用统计**（花了多少 token、耗时、打回几次）只存数字累加，一年不到几 MB；真正会暴涨的只有**诊断日志**，单独用硬上限关进笼子（[NIST SP 800-92][nist-800-92]、[OWASP 日志指南][owasp-log]、[OpenTelemetry 规范][otel-overview]）。
2. **「按天数清理」挡不住死循环，「单文件大小 × 份数（或总字节上限）」才锁得死硬盘。** Claude Code 默认留 30 天，仍因慢操作监控自激递归写日志在几天内写出 42～200 GB（[#16093][cc-16093]）；Codex 因追踪字段层层嵌套，24 小时写出 34～67 GB（[#23340][cx-23340]、[#23722][cx-23722]），迫使官方砍掉旧日志文件，改成 **64 MiB 总预算**数据库（超了自动把保留时间折半删旧行，[Codex 源码][cx-maint]）。
3. **「行车记录仪（内存环形缓冲）」加「一件事结账打一行」，能同时保住出事现场和平时安静。** 平时每个动作做完只写 1 行带齐字段的汇总（[Stripe 宽事件][stripe-cll]），细碎步骤只留在内存圆环里转圈覆盖、做完就扔；只有报错、超时或熔断那一下，才把出事前那段细账一起落盘（macOS 系统日志、[Go 1.25 FlightRecorder][go-fr]、[`@logtape/logtape`][lt-fc] 均内置此机制）。
4. **千万别把 AI 的对话原件和终端画面再抄一份进后台数据库或日志。** 三家 AI 自己已经在盘上存了完整对话，`herdr-core` 也在内存里给每个终端留了 5 MiB 屏幕缓冲（[`herdr-core` 源码][hc-hist]）。同类项目里，`vibe-kanban` 和 `nimbalyst` 把子进程输出抄进自有 SQLite，一个被迫写 64 并发迁移加全库重整（[`vibe-kanban` 源码][vk-mig]），一个把数据库卡死满 35 秒超时（[`nimbalyst` 源码][nb-freeze]）；稳妥派（[`symphony`][sy-log]、[`agent-orchestrator`][ao-life]）都只存文件路径和读到哪里的偏移量。
5. **用 SQLite 存记录有两个默认坑；写日志本身绝不能把主程序拖死。** Node 26 内置 SQLite 默认删了行也不缩小文件（`auto_vacuum=0`），等盘快满再做全库整理（`VACUUM`）反而要额外占最多两倍空闲空间而直接失败，必须在建空库时就开增量回收（`INCREMENTAL`）并限制 `-wal` 大小（[SQLite 文档][sq-vac]）。同时日志写满失败（`ENOSPC`）必须静默降级，像 [`herdr-core`][hc-full] 专门测 `/dev/full` 那样保证主流程不停（反例：Claude Code 写满盘后截断损坏登录配置，[#24207][cc-24207]）。
6. **防泄露必须在「唯一落盘出口」统一抹，单靠按字段名遮盖必漏。** 实测 `pino` 自带的 `redact` 通配符只认单层、看不见普通报错文字里的令牌，且默认每行自动写进本机真机器名（[`pino` 源码][pino-base]）；直接打印错误对象还会把请求头里的密钥整包抖出来（[`AxiosError` 源码][axios-err]、[`pino-std-serializers`][pino-err]）。OpenTelemetry JS 2026 年刚出过只遮盖发出请求、漏遮盖收到请求的漏洞（[CVE-2026-128080][cve-otel]），印证分散遮盖守不住。

---

## 一、常见控量做法、Node 日志库与系统自带方案

### 1. 五种经过验证的控量手段与各自死角

- **结构化单行 JSON + 宽事件汇总**：每条记录一行 JSON（含时间、级别、关联编号）。不在一件事半路零散打十几行「收到、准备、发出、完成」，而是在这件事结束时只写 **1 行带齐耗时、结果、重试次数的总账**，日常行数直接少掉九成（[Stripe 宽事件][stripe-cll]）。
- **大小 + 份数（或总字节）硬轮转 + 压缩**：按时间切分并按天数删（如 `winston-daily-rotate-file` 常见的 `maxFiles: '14d'`，[源码][fsr-days]）只删 N 天前的文件，当天死循环照样写爆盘；只有「单文件上限 × 最多几份」或「历史归档总字节上限」能算出铁打的最大占盘量。JSON 文本做 `gzip` 或 `zstd` 压缩通常能缩到原来的 1/5～1/10。
- **错误单独分流（或预留槽位）**：一旦设了总大小上限，高频普通记录会在几十分钟内翻滚一轮，把更早的报错冲掉（[NIST SP 800-92 第 4.3 节][nist-800-92]）。常见解法有两个：一是把 `error` 单独写一份独立配额的 `error.log`（[`winston` 文档][win-err]、[`pino` 多路输出][pino-trans]）；二是像 [`happy` 服务端][hp-res] 那样在有界队列最后预留 1024 个槽位只准 `warn`/`error` 进。
- **窗口限频与重复折叠**：同一类错在短时间内连刷时，前几条照记，后面按窗口拦下并在恢复时补记一句「刚才同款错省略了 N 次」——[`herdr-core`][hc-throt] 对连接错误按 5 秒窗口折叠，[Uber `zap`][zap-samp] 按每秒前 N 条加后续抽样，[`@logtape/logtape`][lt-throt] 按消息模板限流并补发省略计数，`systemd-journald` 默认每服务 30 秒最多 1 万条（[`journald.conf` 手册][jd-conf]）。**代价**：只能对诊断日志开，操作记录和计费统计绝不能抽样丢弃。
- **内存环形缓冲（平时不落盘，出错才连前因一起落盘）**：把琐碎的 `debug` 步骤以「已抹掉隐私、截断超长内容后的单行字符串」放进定长内存数组（不能直接存原始 JS 对象，否则会拽住大内存不释放或被后续改动篡改，[`@logtape/logtape` 源码][lt-snap]）。例如按每个活跃工作组留 200 条、每条限 2 KB，20 个组一共最多占约 8 MB 内存；顺利做完直接清空，遇到报错、卡死闹钟或捕获到未处理异常时同步刷进磁盘（[`sonic-boom` `flushSync`][sb-sync]）。**死角**：机器断电、系统强杀（`SIGKILL`）或底层崩溃时，还在内存里的细账必丢（[`pino` 异步说明][pino-async]），所以关键状态变化仍要先落盘。

### 2. Node 26 日志与轮转库实测对比（按本仓 14 天规定核查于 2026-12-06）

| 库名（满足 `<= 2026-11-22` 版本） | 连带依赖总数 | 许可证 | 怎么管文件大小 | 核实到的坑与限制 |
| :- | :-: | :-: | :- | :- |
| **`pino`** `10.4.0` | 12 | MIT | **核心完全不管轮转**，只管高速写和收信号重开文件（[文档][pino-help]）。 | 默认每行自动带本机真机器名 `os.hostname()`（[源码][pino-base]）；自带遮盖通配符只管单层深度（[源码][redact-wild]）。 |
| **`pino-roll`** `4.0.0` | 3 | MIT | 按单文件大小 + 时间切分，按 `limit.count` 删旧分片（[源码][pr-roll]）。 | ① **不支持压缩**；② **默认重启后不管旧文件**（`removeOtherLogFiles` 默认关，常驻后台每次重启都会漏留一批永不删的旧日志，[源码][pr-leak]）；③ 开软链接时名字写死 `current.log`，同目录配两个日志会互踩（[源码][pr-sym]）。 |
| **`rotating-file-stream`** `4.0.0` | **0** | MIT | 原生 ESM/TS 流，可接 `pino` 或自写 JSONL；支持单文件 `size`、时间 `interval`、份数 `maxFiles`、**跨文件总字节上限 `maxSize`** 与流式 `gzip`（[源码][rfs-max]）。 | 跨重启靠旁边的 `.txt` 账本文件记历史，启动即检查超限；注意压缩必须写 `compress: "gzip"`，**不能写 `compress: true`**（后者会调外部 shell 跑 `cat \| gzip`，跨平台与安全性都有隐患，[源码][rfs-sh]）；底层流报错后会停写，外层需兜底吞错。 |
| **`@logtape/logtape`** `2.4.2` + **`@logtape/file`** `2.4.2` | **0** | MIT | 原生 ESM/TS；`getRotatingFileSink` 按 `maxSize × maxFiles` 滚动改名覆盖，主干已支持强制 `0600` 权限（[源码][lt-file]）。 | 自带按任务隔离的「出错才刷盘」环形缓冲 `fingersCrossed`（[源码][lt-fc]）、模板限流器（[源码][lt-throt]）和任意深度字段遮盖（[源码][lt-red]）；但文件轮转**不支持内置压缩**，另一个按时间轮转的 Sink 则无大小上限（[源码][lt-time]）。 |
| **`winston`** `3.19.0` + **`daily-rotate-file`** `5.0.0` | 32 | MIT | 支持单文件大小、份数或天数、内置 `gzip`（[源码][wdrf-src]）。 | 连带包多且含已停更的 `moment`，轮转插件自 2024-02 起未再发版；官方示例设 `'14d'` 不限总份数，遇死循环当天可写爆盘（[源码][fsr-days]）。 |
| **`consola`** `3.4.2` | 0 | MIT | **无文件落盘与轮转能力**，只管终端彩色输出和相邻重复行折叠（[源码][cs-src]）。 | 不适合做常驻后台的落盘底座。 |

### 3. 系统自带日志与本地 SQLite 存储的边界

- **操作系统与守护工具自带方案为什么不能单靠它兜底**：
  - **Linux `systemd-journald`**：默认按磁盘总量的 10%（最高 4 GiB）和至少留空 15%（最高 4 GiB）实时淘汰旧归档，无需定时任务（[`journald.conf` 手册][jd-conf]）。但它存二进制格式；手册写明普通账号下的 `journalctl --user` 在系统未开持久化存储时不生效（[`journalctl` 手册][jc-user]），且在 macOS 或终端直接启动时根本不经过它。
  - **macOS `os_log` / `logd`**：自带内存环加报错落盘，但闭源守护进程按全机统一裁剪，不给单个应用设独立配额，Node 无原生接口，`log show` 全盘检索极慢（[Apple 文档][mac-log]）。
  - **系统 `logrotate` / `newsyslog`、Docker、PM2**：`logrotate` 靠定时任务触发，两次运行之间的几十分钟空档足够死循环写满盘，且 `copytruncate` 在复制与清空的夹缝里会丢日志（[`logrotate` 手册][lr-man]）；Docker 默认 `json-file` 至今 `max-size: -1` 不设限（[Docker 文档][dk-json]，逼得 Kubernetes 节点自带 `10Mi × 5` 轮转兜底，[K8s 文档][k8s-log]）；PM2 默认也不轮转（[PM2 文档][pm2-log]）。**共同教训：给外面的人装的工具，容量硬上限必须由程序自己开箱自带，不能指望外部环境。**
- **若用 Node 26 内置 `node:sqlite` 存记录，有两处必踩的物理机制**：
  1. **删行不缩文件**：实测默认 `PRAGMA auto_vacuum = 0`，`DELETE` 掉的数据页只挂在库内空闲链上复用，`.db` 文件永远停在历史最大体积；若等盘快满再跑全库 `VACUUM`，最多需要原库 **2 倍大小的额外空闲磁盘**而当场失败（[SQLite `VACUUM` 文档][sq-vac]）。长期做法是在**新建空库建表前**设 `PRAGMA auto_vacuum = INCREMENTAL`，删完旧数据调 `PRAGMA incremental_vacuum` 直接从尾部缩文件（[SQLite `PRAGMA` 文档][sq-auto]），也可像 [Codex `logs_2.sqlite`][cx-maint] 那样设 64 MiB 页数预算自动折半保留期。
  2. **`-wal` 预写日志无限长**：默认 `journal_size_limit = -1` 不会截断 `-wal` 文件；且只要有任何连接挂着没关的长读事务，检查点就无法回卷，新写入只能一直往 `-wal` 尾巴追加直至满盘（[SQLite WAL 文档][sq-wal]）。需设 `PRAGMA journal_size_limit`（如几 MiB）并保证所有查询短进短出。

---

## 二、分层记：四类记录要求完全不同，混在一起两头必死

对照 [NIST SP 800-92][nist-800-92]、[OWASP 日志指南][owasp-log]、[OpenTelemetry 规范][otel-overview] 与 [Kubernetes 审计设计][k8s-audit]，把四类记录混进同一个文本文件会掉进死局：**设小上限（如 50 MB）防爆盘，一次重试风暴几小时就把几周的操作账冲没了；按操作账留 90 天，细碎调试信息又会把硬盘撑爆、顺带把同分区的业务库卡死。** 四者拆开后的要求对比如下：

| 维度 | 1. 诊断日志（「出了错要查」） | 2. 操作记录 / 审计（「谁做了什么」） | 3. 使用统计（「用得怎么样」） | 4. AI 的对话与终端画面 |
| :- | :- | :- | :- | :- |
| **记什么、多细** | 内部步骤、重试、外部调用报错与堆栈；字段可随代码灵活增减（[OTel 日志模型][otel-log]）。 | 叫醒了谁、哪张工单流转、谁答了问题、合入与熔断；**固定事件名 + 带版本号的紧凑字段**，不塞大段正文（[K8s 审计 Metadata 级][k8s-audit]）。 | 每件活/每个角色的 token 花费、耗时、打回次数、闹钟触发数；纯数字累加（[OTel 指标模型][otel-met]）。 | 交办人或别的 AI 跟某个 AI 来回的全部内容与终端输出。 |
| **能不能丢或抽样** | **能**：平时关细账或只放内存圆环，重复错限频折叠，队列满可丢普通行（[OTel 日志 SDK][otel-lsdk]）。 | **绝不能随机抽样或静默漏记**：每步关键动作必记（[OWASP][owasp-log]、[K8s 审计默认阻塞写][k8s-audit]）。 | **不丢数、不重算**：用单调累计值高水位替换防漏算重算（[`symphony` 计费设计][sy-tok]）。 | 由各家 AI 和 `herdr-core` 自己管；**后台不重复抄存原件**，只记路径与偏移量（[`agent-orchestrator`][ao-usage]）。 |
| **增长形状与留多久** | 随「运行时间 × 报错频率」突发暴涨；只留几天或几十 MB。 | 无定时轮询叫醒（[ADR 0007][adr-0007]），空闲零增长，只随「工单数 × 步数」缓慢涨；可按重要度留 3～90 天（[`gastown` 分级保留][gt-krc]），仅几 MB。 | 随「工单数 × 角色数」涨，一行几十字节；本机留几个月到几年也仅几百 KB～几 MB，绝不外发。 | 单次对话可达几 MB～几十 MB，留在各家自己的目录里按各家规则清。 |
| **到了上限怎么办** | **直接覆盖最旧记录**（环形覆盖或删最老分片，[NIST 第 5.1.2 节][nist-800-92]）。 | **独立分片压缩归档 + 水位提醒**，绝不让调试日志挤占它的配额（[NIST][nist-800-92]、[`auditd` 手册][auditd-man]）。 | 异常高基数维度归入溢出桶，老明细按天/按项目归并成汇总行（[OTel 溢出桶规范][otel-over]）。 | 看板和命令工具读的时候强制分页、按字节截断（[ADR 0010][adr-0010]、[`claudecodeui`][ccui-trunc]）。 |

---

## 三、出了错怎么串起来、怎么让 AI 自己读日志查问题

### 1. 一件事跨六道程序怎么串起来

在 `orca-board` 里，一件活会跨过：**看板 → 后台中枢 → `herdr-core` → 终端里的 AI → AI 调 `orca` 命令 / `git`·`gh` 替身 / hooks → 回到后台**。

- **重型方案 vs 轻量标准方案的实测取舍**：
  - **全套 `@opentelemetry/sdk-node`（`0.302.0`）**：实测装入 **68 个包、占盘 42 MB**（是 Hono 后台外壳 4 MB 的 10 倍多），仍处 `0.x` 版本，主要本事是往外部监控服务器发网络流——而 `orca-board` 不能把记录发到别处，绝大部分包用不上；只装 `@opentelemetry/api`（1 个包，2 MB）又只是空壳接口。
  - **Node 26 原生 + W3C 标准环境变量 + 角色凭证（0 个第三方依赖）**：
    1. **后台内部自动传**：用 Node 内置稳定的 `AsyncLocalStorage`（在入口 `run()` 一次，里面所有异步函数写日志时自动拿到当前编号，不用层层传参；Node 24 起底层已换成 V8 原生 `AsyncContextFrame`，没有旧版钩子的性能包袱，[Node 文档][node-als]、[Node 24 变更记录][node-v24]）。
    2. **跨命令行与子进程传**：W3C 标准定义了 55 字符的 `traceparent` 头（含 32 位随机总编号 `trace-id` 和 16 位当前步编号 `parent-id`，[W3C 规范][w3c-tc]）；OpenTelemetry 已将**命令行子进程通过环境变量 `TRACEPARENT` 传递上下文**定为正式稳定规范（[OTel 环境变量载体规范][otel-env]）。核查 [`herdr-core` 源码][hc-run] 可见，`hc` 起终端时原生支持注入 `env` 环境变量（`--keep` 重启也会保留）和 `labels` 标签，并自动注入 `HC_TERMINAL_ID`。
    3. **靠已定的角色凭证防伪造**：[ADR 0010][adr-0010] 已定起角色时发凭证绑定「项目、工作组、工单、角色」。AI 调 `orca` 命令或触发 hooks 回后台时，后台直接从凭证反查出不可伪造的工作组和工单号，再加上 `wakeId`（哪次叫醒）和 `parentEventId`（哪个事件触发），就能把分散在后台、替身、hooks 里的记录严丝合缝串成一条因果链（同类项目 [`symphony`][sy-log]、[`agent-orchestrator`][ao-env]、[`gastown`][gt-sub] 均采用这种领域编号加环境变量的做法）。
    4. **必防的一个小坑**：如果在某个 AI 终端里手动重启后台守护进程，后台启动时必须像 [`agent-orchestrator`][ao-scrub] 和 [`herdr-core`][hc-scrub] 那样先洗掉外层壳里残留的 `TRACEPARENT`、`ORCA_*`、`HC_TERMINAL_ID` 等环境变量，否则新建的所有工作组都会串号。

### 2. 怎么让「诊断」AI 自己读日志查问题（对照 ADR 0009 第 7 步）

把几万行原始日志直接塞给大模型有四个后果：**撑爆上下文变贵变笨**（Anthropic 指出裸 `read_logs` 会耗尽预算，Claude Code 默认单次工具返回硬卡 2.5 万 token，[Anthropic 工具指南][ant-tools]）、**几百行重复重试把第一现场挤没了**、**把几天前的旧崩溃误判成今天的错**（[`agent-orchestrator` 源码注释][ao-stale]）、以及**把夹在堆栈里的密钥喂进云端模型**。经过验证的四招：

1. **只给按条件检索，不给全量通读**：按 `workGroupId`、`issueId`、`wakeId`、角色、级别（如只看 `warn` 以上）和出事前几分钟时间窗精确筛（[Anthropic 工具指南][ant-tools]、[`symphony`][sy-log]、[`agent-orchestrator` `ao search`][ao-search]）。
2. **首屏先给一页纸摘要，需要哪段再分页下钻**：[`symphony` 调试接口][sy-api] 首屏只回当前状态、重试次数、最近几条事件摘要、最后一条错和原件路径；[`agent-orchestrator` 诊断快照][ao-snap] 把总体积硬卡在 **64 KiB**（每个日志文件只从尾部取最后 16 KiB / 200 行，无异常就压成一句话）；翻历史默认只给最近 10 条并在末尾附上可直接复制的下一页命令（[源码][ao-page]）；单条超长报错按 [Codex 截断器][cx-trunc] 做法**保留一头一尾、折叠中间**，既留住开头的命令参数又留住末尾的报错栈。
3. **同款报错游程折叠**：把连续几十条同样的报错压成一行「某错误码在 T1～T2 间重复了 47 次」（[NIST 事件聚合][nist-800-92]、[`gastown` 聚合器][gt-cur]）。
4. **自描述错误**：日志里直接记下稳定的错误代码、能不能重试、给 AI 的下一步提示（与 [ADR 0010][adr-0010] 和 [`herdr-core` 的三元组错误][hc-err] 完全一致；[`agent-orchestrator`][ao-fault] 还在抹掉敏感报错原文后专门保留安全的原因枚举码供诊断读取）。

---

## 四、本机 AI 工具与同类项目怎么做，以及真实翻车事故

### 1. 三家 AI 编程工具、`herdr-core` 与同类开源项目的现状对比

| 工具 / 项目 | 日志与对话放哪、怎么管大小 | 踩过的真坑（「写爆硬盘」与「泄露密钥」一手记录） |
| :- | :- | :- |
| **Claude Code**<br>（[目录说明][cc-dir]） | 对话明文存 `~/.claude/projects/`，默认按 `cleanupPeriodDays: 30` 天后台清扫（[设置说明][cc-set]）；自 `v2.1.71` 起**默认不再写 `~/.claude/debug/` 调试日志**，除非手动开 `--debug`（[变更记录][cc-chg]）。 | **写爆盘**：① 慢操作监控发现写日志超 75ms 就再记一条慢日志，触发无限自激递归，单文件破 20 GB、7 天涨到 42～200 GB+（[#16093][cc-16093]）；② 文件快照误跟踪自身 36 MB 状态文件吃掉 300 GB（[#10107][cc-10107]）；③ `tool-results/`、`tasks/` 等多个子目录早期漏进 30 天清扫名单；④ 磁盘 0 字节可用时非原子覆写毁掉 `~/.claude.json` 登录态（[#24207][cc-24207]）。<br>**泄密**：早期调试日志漏出令牌，后连发多版补 URL 含 `@`/`%40` 密码、零宽字符键名、壳内嵌套 JSON 漏遮盖（[变更记录][cc-chg]）；官方安全插件曾读本地凭证文件原样贴进明文对话（[#90010][cc-90010]）。 |
| **Codex CLI**<br>（`openai/codex @ 57a86aa`） | 启动时主动删旧版无上限的 `codex-tui.log`（[源码][cx-rm]）；现默认写专用 `logs_2.sqlite`，设**单会话 10 MiB / 1000 行 + 10 天 + 全库 64 MiB 硬顶**（超了自动把保留时间折半删旧行，[源码][cx-maint]），另配 4 MiB 内存圆环供反馈导出（[源码][cx-ring]）；对话冷文件后台压成 `.jsonl.zst`（[源码][cx-zst]）。 | **写爆盘**：① 旧版 `codex-tui.log` 无轮转涨到 50 GB（[#13463][cx-13463]）；② 长任务自动续接时未关上一轮追踪跨度，每行日志叠了 691 层前缀（单行 480 KB），24 小时暴涨 34～67 GB（[#23340][cx-23340]、[PR #24809][cx-24809]）；③ 26.3 GB 历史记录被后台任务全量读入做正则遮盖，撑到 73.9 GB 内存崩溃（[#53842][cx-53842]）。<br>**泄密**：刷新登录原始返回带 `access_token` 进日志（[PR #39141][cx-39141]）；含 `github_pat_` 的仓库地址原样进对话记录（[#31588][cx-31588]）；内置正则漏匹配带连字符的新式 `sk-proj-` 密钥（[源码][cx-san]）。 |
| **Gemini CLI**<br>（`gemini-cli @ 8ba1fdb`） | 对话与 `logs.json` 存 `~/.gemini/tmp/<项目>/`，后台进程日志启动时清 7 天前的（[源码][gm-bg]）；调试与本地遥测文件只有显式开开关才追加写，无轮转（[源码][gm-dbg]）。 | **写爆盘**：① 影子 Git 检查点误把嵌套 `.git` 打进快照，涨到 3.8～168 GB（[#7328][gm-7328]）；② 对话 JSON 内联多模态 Base64，2500 次调用涨到 19～46 GB 并把启动扫描撑爆内存（[#21652][gm-21652]、[#24432][gm-24432]）；③ 源码中 `sessionRetention` 父对象默认值为空，未手动配时 30 天自动清理实际直接跳过（[源码][gm-ret]）。<br>**泄密**：工具读取的环境变量密钥未被对话记录器统一遮盖即落盘（[#22225][gm-22225]）。 |
| **`herdr-core`**<br>（`@ 23bae62`） | 每个终端屏幕回滚默认硬卡 **5 MiB**、holder 尾部环 **1 MiB**，重启交接快照读一次当场删（[源码][hc-hist]）；自身 `core.log` 追加写但只记极少进程异常，且专门用 `/dev/full` 测试保证日志写满绝不卡死主功能（[源码][hc-full]）。 | `core.log` / `holder.log` 自身无大小轮转（靠极少写日志加 5 秒错误限频规避）。 |
| **同类编排器正反例** | **正面**：[`symphony`][sy-log] 用 `10 MiB × 5` 环形文件锁死 50 MiB 且不抄存对话；[`agent-deck`][ad-log] 默认不写盘，开调试限 `10 MB × 5` 加 10 MB 内存环；[`ccmanager`][ccm-log] 限 `5 MB × 4`、目录权限 `0700`、吞掉一切写盘异常；[`gastown`][gt-rot] 给整个目录设 500 MB 总预算。 | **反面**：[`vibe-kanban`][vk-mig] 和 [`nimbalyst`][nb-freeze] 把子进程输出塞进自有 SQLite 导致严重膨胀和 35 秒卡死；[`nimbalyst`][nb-prod] 生产环境反倒漏关日志轮转并同步写盘；[`happy` 客户端][hp-cli] 每次启动新建带进程号的 `.log` 永不清理；旧参考 [`OrcBoard`][ob-send] 发话记录限 `512 KiB × 2`，但主服务日志靠系统重定向无内建轮转。 |

另有两起行业级通告印证同一规律：**npm CLI** 曾在报错时把网址里的账号密码明文写进本地 `~/.npm/_logs/`（[CVE-2020-15095][cve-npm]）；**OpenTelemetry JS** 的 HTTP 插件只遮盖了发出去的查询参数、漏了收进来的请求，导致云存储签名令牌落盘（[CVE-2026-128080][cve-otel]）。

---

## 五、隐私：写入前怎么抹干净，报 bug 时怎么安全导出

### 1. 写入前防泄露的四道防线（缺一不可）

1. **错误对象只按白名单摘字段，绝不整包打印**：实测 `AxiosError.toJSON()` 默认原样输出带 `Authorization` 和 `Cookie` 的整个请求配置（[源码][axios-err]），而 `pino` 官方错误序列化器既信任 `err.toJSON()` 又用 `for (const key in err)` 把错误对象上挂的所有属性全拷进日志（[源码][pino-err]）。安全做法是只按白名单摘取 `name`、`code`、`status`、清洗后的 `message` 与 `stack`（限制 `cause` 递归层数），其余一律丢弃。
2. **唯一落盘出口统一跑「快速规则 + 本机隐私词」**：不能散在各处靠人记得调，必须在写盘前的唯一汇聚口统一扫一遍——覆盖常见令牌前缀（含带连字符的 `sk-proj-`、`github_pat_`、`Bearer ` 等）、网址内嵌密码（含 `%40` 转义，防 Claude Code 与 npm 同款坑）、查询串敏感参数（`token=`/`key=`/`sig=`）、PEM 私钥块（用查找替代复杂正则防卡死，[`gemini-cli` 做法][gm-san]），以及被二次转义进引号里的键值（[`agent-orchestrator` 状态机做法][ao-red]）。
3. **本机身份信息零配置自动抹掉，避开短名字误伤**：进程启动时从系统直接拿到家目录 `os.homedir()` 和真机器名 `os.hostname()`——先把日志库默认自带的 `hostname` 字段关掉（[`pino` 源码][pino-base]），再把家目录路径（**连同报错栈里的 `file:///...` 网址形式和反斜杠变体**，[`Signal` 做法][sig-path]、[`secretlint` 做法][sl-home]）统一换成 `~`，把真机器名换成代号（如 `m1`，[ADR 0010][adr-0010]），抹掉内网地址但保留 `127.0.0.1`/`localhost` 以便查本机端口。注意系统登录名若是 `dev`、`app` 这类常见短词，不能全文硬替，只按家目录前缀和网址账密位置替才不会把正常字段抹坏。另外，本仓 [`privacy-words.md`][ob-priv] 里的 `(?i)` 是 Go 正则写法，实测 Node `26.13.1` 原生 `new RegExp("(?i)...")` 会直接报语法错，进程内复用该配置需先转成 JS 的 `'i'` 标志，或在导出时直接调 `gitleaks`。
4. **文件权限与内容隔离**：日志目录设 `0700`、文件设 `0600`（[`ccmanager`][ccm-log]、[`herdr-core`][hc-full]）；AI 的对话正文和终端原始画面绝不进后台诊断日志（[`agent-orchestrator` 铁律][ao-life]）。

### 2. 装的人要报 bug 时，怎么导出一份安全的日志

因为「不能把记录发到别处」，自动上报崩溃或像 `tailscale bugreport` 那样一键传回厂家服务器只给个编号的做法（[`tailscale` 源码][ts-bug]）都不符合条件。成熟本机工具的验证做法是三步组合：

- **只截故障前后的短窗口，不倒陈年老账**：可借鉴 `tailscale bugreport --record` 的交互思路但改成纯本地（[源码][ts-bug]）——让装的人点「开始记录 → 复现一下问题 → 结束导出」（或只按出事那张工单/最近几分钟截取内存圆环加日志切片），体积小且几乎不沾无关项目隐私。
- **导出时做第二道深度扫描 + 保留尾号假名化**：落盘前虽已做过日常清洗，导出成报障包时再跑一遍完整规则集（装了 `gitleaks` 和私人词配置的机器可顺带过一遍 `gitleaks stdin --redact`）。抹除项目名、工单号或会话编号时，借鉴 [`Signal Desktop`][sig-pseudo] 留末 3 位或映射成 `proj_1`、`ai_2`（注：Signal 为 `AGPL-3.0`，只借鉴思路不抄代码），这样既看不出真项目名，又能分清哪几行是同一个 AI 报的错。
- **先在本地画面预览，再由人自己存文件上传**：像 [`git bugreport`][git-bug] 和 [`Signal Desktop` 预览窗][sig-ui] 一样，把将要导出的全部文字摆在界面上或存成本地明文文件，让装的人亲眼看过、能手删任何不想公开的行之后，自己贴到 GitHub 工单里，程序绝不联网外发。

---

## 六、收束：来一条记录时，它该怎么处理？

把上面所有事实收束成「每产生一条记录时从头到尾怎么过筛」的判断流程（每步括号里是可选做法与一手依据，具体选哪档留给交办人拍板）：

```mermaid
flowchart TD
    A["新产生一条运行信息"] --> B{"1. 是 AI 对话正文或终端原始画面吗？"}
    B -- "是" --> B1["不进后台日志：留在各家 AI 原文件和 herdr-core 内存环里，后台只记路径和偏移量"]
    B -- "否" --> C["2. 进唯一出口先抹隐私：白名单摘错误字段 + 抹令牌/网址密码/家目录/真机器名/内网地址 + 单行限长"]
    C --> D{"3. 这条记录是干什么用的？"}
    D -- "用得怎么样（token/耗时/打回次数）" --> E1["使用统计道：只往本机统计表累加数字（单调高水位防重算），长留也不到几 MB，绝不外发"]
    D -- "谁做了什么（叫醒/工单流转/点头/合入/熔断）" --> E2["操作记录道：固定格式必记、不抽样；带项目/工作组/工单/叫醒编号落盘；独立配额按月归档"]
    D -- "出了错要查（内部步骤/重试/异常堆栈）" --> F{"4. 是日常细碎步骤，还是警告/报错？"}
    F -- "细碎步骤（debug/trace）" --> F1["平时不写盘：放进按工作组隔离的定长内存圆环，满了覆写最老条；顺利做完即丢弃"]
    F -- "普通动作完成（info）" --> F2["合并成一件事结束时写 1 行总账；写入受「单文件大小 × 份数/总字节上限 + 压缩」硬约束的日志"]
    F -- "警告或报错（warn/error）" --> F3["先过窗口限频折叠重复错；把内存圆环里出事前那段细账连同本次报错（带错误码与提示）一起刷进独立配额的错误日志"]
    E1 & E2 & F2 & F3 --> G["5. 兜底铁律：目录 0700 / 文件 0600；若遇磁盘写满或写盘报错，静默降级记丢包数，绝不卡死或撞崩主程序"]
```

| 关卡 | 要拍板的取舍点 | 一手出处 |
| :- | :- | :- |
| **1. 源头分流** | 对话和终端流不抄第二份，省掉几十 GB 膨胀和数据库卡死；代价是看对话要去读各家原文件（第 3 段本来就要做）。 | [`herdr-core`][hc-hist]、[`vibe-kanban`][vk-mig]、[`nimbalyst`][nb-freeze]、[`agent-orchestrator`][ao-life] |
| **2. 唯一出口抹除** | 写入时用进程内预编译规则（微秒级、盘上文件平时就干净），报障导出时再加跑重型扫描并留本地预览。 | [`AxiosError`][axios-err]、[`pino-std-serializers`][pino-err]、[CVE-2026-128080][cve-otel]、[`Signal`][sig-pseudo]、[`git bugreport`][git-bug] |
| **3. 三道分家** | 拆开后操作账不会被报错风暴冲掉，调试日志也不用跟着留几个月；跨进程靠 `TRACEPARENT` 加角色凭证和 `wakeId` 串回同一件事。 | [NIST SP 800-92][nist-800-92]、[OWASP][owasp-log]、[OTel 环境变量规范][otel-env]、[ADR 0010][adr-0010] |
| **4. 内存环 + 宽事件** | 平时几乎不写盘，出错又有前因可查；代价是断电或 `SIGKILL` 会丢内存里还没刷盘的那小段细账。 | [Stripe 宽事件][stripe-cll]、[Go 1.25 FlightRecorder][go-fr]、[`@logtape/logtape`][lt-fc]、[`pino` 异步说明][pino-async] |
| **5. 容量硬顶与底座** | 文件轮转（如 `rotating-file-stream` 总字节硬顶 + `gzip`，或 `@logtape/file` 定量滚动）简单直观；SQLite（如 Codex 的 64 MiB 预算表）好按工单号精确查供「诊断」AI 读，但建库必须开 `INCREMENTAL` 回收并限 `-wal`。 | [`rotating-file-stream`][rfs-max]、[`@logtape/file`][lt-file]、[Codex 源码][cx-maint]、[SQLite 文档][sq-vac] |
| **6. 写满兜底与给 AI 读** | 写盘失败静默吞掉保主业存活；给「诊断」AI 暴露按工单筛的「一页摘要 + 分页下钻 + 重复错折叠」，不喂原始大文件。 | [`herdr-core` `/dev/full` 测试][hc-full]、[Claude Code #16093][cc-16093] / [#24207][cc-24207]、[Anthropic 工具指南][ant-tools]、[`symphony`][sy-api] |

---

[adr-0002]: ../adr/0002-new-project-orcboard-as-reference.md
[adr-0007]: ../adr/0007-wake-roles-by-events-only.md
[adr-0010]: ../adr/0010-one-contract-cli-for-ai.md
[ob-priv]: ../privacy-words.md
[nist-800-92]: https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-92.pdf
[owasp-log]: https://github.com/OWASP/CheatSheetSeries/blob/83c625b/cheatsheets/Logging_Cheat_Sheet.md#L39-L221
[otel-overview]: https://github.com/open-telemetry/opentelemetry-specification/blob/7394f21/specification/overview.md#L50-L314
[otel-log]: https://github.com/open-telemetry/opentelemetry-specification/blob/7394f21/specification/logs/data-model.md#L104-L452
[otel-lsdk]: https://github.com/open-telemetry/opentelemetry-specification/blob/7394f21/specification/logs/sdk.md#L192-L672
[otel-met]: https://github.com/open-telemetry/opentelemetry-specification/blob/7394f21/specification/metrics/data-model.md#L120-L370
[otel-over]: https://github.com/open-telemetry/opentelemetry-specification/blob/7394f21/specification/metrics/sdk.md#L904-L961
[otel-env]: https://github.com/open-telemetry/opentelemetry-specification/blob/7394f21/specification/context/env-carriers.md#L1-L152
[w3c-tc]: https://www.w3.org/TR/trace-context/#traceparent-header
[k8s-audit]: https://github.com/kubernetes/website/blob/ee8a16e/content/en/docs/tasks/debug/debug-cluster/audit.md#L15-L233
[k8s-log]: https://kubernetes.io/docs/concepts/cluster-administration/logging/
[auditd-man]: https://github.com/linux-audit/audit-userspace/blob/31fb9ae/docs/auditd.conf.5#L126-L528
[stripe-cll]: https://stripe.com/blog/canonical-log-lines
[go-fr]: https://github.com/golang/go/blob/eb0f49b/src/runtime/trace/flightrecorder.go#L15-L176
[zap-samp]: https://github.com/uber-go/zap/blob/4892335/zapcore/sampler.go#L28-L229
[ant-tools]: https://www.anthropic.com/engineering/writing-tools-for-agents
[node-als]: https://github.com/nodejs/node/blob/261e0c8/doc/api/async_context.md#L11-L348
[node-v24]: https://github.com/nodejs/node/blob/261e0c8/doc/changelogs/CHANGELOG_V24.md#L4797-L4838
[pino-help]: https://github.com/pinojs/pino/blob/8faeddc/docs/help.md#L20-L90
[pino-trans]: https://github.com/pinojs/pino/blob/8faeddc/docs/transports.md#L87-L148
[pino-async]: https://github.com/pinojs/pino/blob/8faeddc/docs/asynchronous.md#L31-L51
[pino-base]: https://github.com/pinojs/pino/blob/8faeddc/pino.js#L51-L61
[redact-wild]: https://github.com/pinojs/redact/blob/55d24eb/index.js#L280-L347
[pino-err]: https://github.com/pinojs/pino-std-serializers/blob/ecb1732/lib/err.js#L17-L76
[sb-sync]: https://github.com/pinojs/sonic-boom/blob/8595727/index.js#L183-L191
[pr-roll]: https://github.com/mcollina/pino-roll/blob/a256be5/pino-roll.js#L120-L167
[pr-leak]: https://github.com/mcollina/pino-roll/blob/a256be5/lib/utils.js#L223-L248
[pr-sym]: https://github.com/mcollina/pino-roll/blob/a256be5/lib/utils.js#L265-L293
[rfs-max]: https://github.com/iccicci/rotating-file-stream/blob/f12e475/packages/rotating-file-stream/index.ts#L716-L836
[rfs-sh]: https://github.com/iccicci/rotating-file-stream/blob/f12e475/packages/rotating-file-stream/index.ts#L583-L623
[lt-fc]: https://github.com/dahlia/logtape/blob/c6e41d6/packages/logtape/src/sink.ts#L1180-L1482
[lt-snap]: https://github.com/dahlia/logtape/blob/c6e41d6/packages/logtape/src/sink.ts#L1248-L1266
[lt-throt]: https://github.com/dahlia/logtape/blob/c6e41d6/packages/logtape/src/filter.ts#L20-L160
[lt-file]: https://github.com/dahlia/logtape/blob/c6e41d6/packages/file/src/filesink.base.ts#L670-L825
[lt-time]: https://github.com/dahlia/logtape/blob/c6e41d6/packages/file/src/timefilesink.ts#L22-L65
[lt-red]: https://github.com/dahlia/logtape/blob/c6e41d6/packages/redaction/src/field.ts
[win-err]: https://github.com/winstonjs/winston/blob/ff0b79d/README.md#L59-L63
[wdrf-src]: https://github.com/winstonjs/winston-daily-rotate-file/blob/a1a4668/daily-rotate-file.js#L89-L176
[fsr-days]: https://github.com/rogerc/file-stream-rotator/blob/e3ad414/src/AuditManager.ts#L70-L91
[cs-src]: https://github.com/unjs/consola/blob/c47faac/src/consola.ts#L398-L446
[axios-err]: https://github.com/axios/axios/blob/1ac7a18/lib/core/AxiosError.js#L230-L259
[sl-home]: https://github.com/secretlint/secretlint/blob/1ef7689/packages/%40secretlint/secretlint-rule-no-homedir/src/index.ts#L11-L19
[jd-conf]: https://www.freedesktop.org/software/systemd/man/latest/journald.conf.html
[jc-user]: https://www.freedesktop.org/software/systemd/man/latest/journalctl.html
[mac-log]: https://developer.apple.com/documentation/os/logging
[lr-man]: https://github.com/logrotate/logrotate
[dk-json]: https://docs.docker.com/engine/logging/drivers/json-file/
[pm2-log]: https://pm2.keymetrics.io/docs/usage/log-management/
[sq-vac]: https://www.sqlite.org/lang_vacuum.html
[sq-auto]: https://www.sqlite.org/pragma.html#pragma_auto_vacuum
[sq-wal]: https://www.sqlite.org/wal.html#avoiding_excessively_large_wal_files
[cc-dir]: https://code.claude.com/docs/en/claude-directory.md
[cc-set]: https://code.claude.com/docs/en/settings-reference.md#cleanupperioddays
[cc-chg]: https://github.com/anthropics/claude-code/blob/2bc9f90/CHANGELOG.md#L4176-L11659
[cc-10107]: https://github.com/anthropics/claude-code/issues/10107
[cc-16093]: https://github.com/anthropics/claude-code/issues/16093
[cc-24207]: https://github.com/anthropics/claude-code/issues/24207
[cc-90010]: https://github.com/anthropics/claude-code/issues/90010
[cx-rm]: https://github.com/openai/codex/blob/57a86aa/codex-rs/tui/src/lib.rs#L447-L451
[cx-maint]: https://github.com/openai/codex/blob/57a86aa/codex-rs/state/src/runtime/logs_maintenance.rs#L11-L96
[cx-ring]: https://github.com/openai/codex/blob/57a86aa/codex-rs/feedback/src/lib.rs#L63-L318
[cx-zst]: https://github.com/openai/codex/blob/57a86aa/codex-rs/rollout/src/compression.rs#L26-L53
[cx-san]: https://github.com/openai/codex/blob/57a86aa/codex-rs/secrets/src/sanitizer.rs#L4-L22
[cx-trunc]: https://github.com/openai/codex/blob/57a86aa/codex-rs/utils/output-truncation/src/lib.rs#L23-L79
[cx-13463]: https://github.com/openai/codex/issues/13463
[cx-23340]: https://github.com/openai/codex/issues/23340
[cx-23722]: https://github.com/openai/codex/issues/23722
[cx-24809]: https://github.com/openai/codex/pull/24809
[cx-31588]: https://github.com/openai/codex/issues/31588
[cx-39141]: https://github.com/openai/codex/pull/39141
[cx-53842]: https://github.com/openai/codex/issues/53842
[gm-bg]: https://github.com/google-gemini/gemini-cli/blob/8ba1fdb/packages/cli/src/utils/logCleanup.ts#L11-L46
[gm-dbg]: https://github.com/google-gemini/gemini-cli/blob/8ba1fdb/packages/core/src/utils/debugLogger.ts#L25-L47
[gm-ret]: https://github.com/google-gemini/gemini-cli/blob/8ba1fdb/packages/cli/src/utils/sessionCleanup.ts#L115-L118
[gm-san]: https://github.com/google-gemini/gemini-cli/blob/8ba1fdb/packages/core/src/utils/agent-sanitization-utils.ts#L10-L154
[gm-7328]: https://github.com/google-gemini/gemini-cli/issues/7328
[gm-21652]: https://github.com/google-gemini/gemini-cli/issues/21652
[gm-22225]: https://github.com/google-gemini/gemini-cli/issues/22225
[gm-24432]: https://github.com/google-gemini/gemini-cli/issues/24432
[hc-hist]: https://github.com/herdrdev/herdr-core/blob/23bae62/crates/herdr-core/src/config.rs#L73-L75
[hc-throt]: https://github.com/herdrdev/herdr-core/blob/23bae62/crates/herdr-core/src/home/service/daemon.rs#L10-L37
[hc-full]: https://github.com/herdrdev/herdr-core/blob/23bae62/crates/herdr-core/tests/persistence.rs#L44-L110
[hc-run]: https://github.com/herdrdev/herdr-core/blob/23bae62/crates/herdr-core/src/api/run.rs#L136-L253
[hc-scrub]: https://github.com/herdrdev/herdr-core/blob/23bae62/crates/herdr-core/src/api/run.rs#L266-L275
[hc-err]: https://github.com/herdrdev/herdr-core/blob/23bae62/crates/herdr-core/src/api/run.rs#L121-L125
[sy-log]: https://github.com/openai/symphony/blob/be10a1b/elixir/lib/symphony_elixir/log_file.ex#L8-L79
[sy-tok]: https://github.com/openai/symphony/blob/be10a1b/elixir/docs/token_accounting.md#L167-L264
[sy-api]: https://github.com/openai/symphony/blob/be10a1b/SPEC.md#L1553-L1604
[ao-life]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/lifecyclelog/lifecyclelog.go#L14-L200
[ao-usage]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/storage/sqlite/queries/usage.sql#L63-L70
[ao-env]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/agentlaunch/env.go#L19-L40
[ao-scrub]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/sessionenv/sessionenv.go#L141-L180
[ao-search]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/cli/search.go#L76-L200
[ao-snap]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/cli/triage_snapshot.go#L25-L285
[ao-stale]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/cli/triage_snapshot.go#L222-L249
[ao-page]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/cli/session_history.go#L47-L95
[ao-red]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/cli/triage_redact.go#L8-L80
[ao-fault]: https://github.com/OrchestratorInc/agent-orchestrator/blob/ea22ed3/backend/internal/agentlaunch/env.go#L58-L94
[ad-log]: https://github.com/asheshgoplani/agent-deck/blob/a594a49/internal/logging/logger.go#L86-L139
[ccm-log]: https://github.com/kbwo/ccmanager/blob/b0948dd/src/utils/logger.ts#L48-L170
[gt-rot]: https://github.com/gastownhall/gastown/blob/94cc822/internal/daemon/log_rotation.go#L15-L160
[gt-krc]: https://github.com/gastownhall/gastown/blob/94cc822/internal/krc/krc.go#L50-L85
[gt-sub]: https://github.com/gastownhall/gastown/blob/94cc822/internal/telemetry/subprocess.go#L11-L100
[gt-cur]: https://github.com/gastownhall/gastown/blob/94cc822/internal/feed/curator.go#L89-L373
[hp-res]: https://github.com/slopus/happy/blob/ecbe32f/packages/happy-server-rs/src/logwriter.rs#L1-L114
[hp-cli]: https://github.com/slopus/happy/blob/ecbe32f/packages/happy-cli/src/ui/logger.ts#L20-L71
[ccui-trunc]: https://github.com/siteboon/claudecodeui/blob/747a8e2/server/shared/message-unification.ts#L306-L315
[vk-mig]: https://github.com/BloopAI/vibe-kanban/blob/09576b3/crates/services/src/services/execution_process.rs#L107-L191
[nb-freeze]: https://github.com/nimbalyst/nimbalyst/blob/8356823d/packages/electron/src/main/database/toolOutputRetentionPass.ts#L8-L50
[nb-prod]: https://github.com/nimbalyst/nimbalyst/blob/8356823d/packages/electron/src/main/index.ts#L700-L729
[ob-send]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a/act/sendlog.py#L18-L23
[sig-path]: https://github.com/signalapp/Signal-Desktop/blob/c1bd1e3/ts/util/privacy.node.ts#L54-L118
[sig-pseudo]: https://github.com/signalapp/Signal-Desktop/blob/c1bd1e3/ts/util/privacy.node.ts#L16-L25
[sig-ui]: https://github.com/signalapp/Signal-Desktop/blob/c1bd1e3/ts/components/DebugLogWindow.dom.tsx#L61-L223
[ts-bug]: https://github.com/tailscale/tailscale/blob/1daa21f/cmd/tailscale/cli/bugreport.go#L16-L83
[git-bug]: https://git-scm.com/docs/git-bugreport
[cve-npm]: https://github.com/advisories/GHSA-93f3-23rq-pjfp
[cve-otel]: https://github.com/advisories/GHSA-3v2p-hm54-8qcq
