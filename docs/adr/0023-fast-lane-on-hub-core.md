# 快车道怎么建在中枢内核上，以及内核先补哪些能力

快车道（ADR 0009、0020，decisions 第 56 条）不再在中枢外面另写一套多步异步接力服务，而是完整落回 ADR 0021 的「外部输入先落库 → 一个同步事务推进状态与业务表 → 执行器按期望状态幂等对账」内核之上。为此先把两轮设计盲审和草稿盲审收敛出的中枢内核缺口补齐，同时砍掉眼下用不上的过度设计：角色槽位换代与退役分离（重连对齐只停掉带 `orca.role_slot_key` 且三者对不上的中枢槽位终端后重起，不碰 `orca run` 与交办人起的角色，不做意图表和孤儿认领）、规则按轨道显式隔离并支持声明式计数组与同事务规则效果（主干现有规则显式标 `full` 轨道，小工单规则按需声明顺带推进工作组层，对现有完整工作组行为不变）、`headSha` 单一来源与已知事实按提交哈希分格、新增完全分类出口的 `merging` 状态与非熔断终态、执行器可插动作并入全局唯一定时器、先撤凭证停机再按实例换行分块做最后一次增量记账、token 超预算直接进 `stopped_for_owner` 找交办人，以及经前台窄能力口执行 rebase 合入。交办人 2026-12-07 定了快车道超预算直接停下和练习项目在交办人的 GitHub 组织下单独建私有仓库、2026-12-08 确认超预算直接停下扩到所有工作组（连同第 56 条③的合入先要交办人点头，见 decisions 第 56、58、59 条）；技术做法由本 ADR 定（2026-12-07～08），经两轮独立审查。（2026-12-09 已被取代：本页中枢、快车道、合入门与每件活记账部分不再做，见 decisions 第 69、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；第 50 条③与第 59 条照旧，原文保留作历史。）

## 为什么要定这个

（2026-12-09 已被取代：本节为中枢与快车道背景，中枢与快车道不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

工单 #112（PR #165）第一版在 `HubService` 外面另起了一套顺序调异步接口的编排：先改部分表、再起停角色或调 GitHub 合入、再补写状态和记账，第一轮代码审查当场复现出并发满永久砖化、合入失败卡死在 `awaiting_merge`、同提交绑定被可变接口绕过、撤掉 6 处真实守卫测试照样全绿等 5 类严重问题。

工人随后写出重构设计准备把快车道收回 ADR 0021 内核，经两路独立审查后一致判定「设计要改」——现有中枢内核本身还缺几块关键地基，不补内核硬往上接会在六处重新露出两步间断层：

- 现有 `hub_roles` 一个槽位只有「该跑 / 该停」两栏且停完不清空 `agent_id`，表达不了「先停旧实例、再起新实例」（第二轮验收判卷会复用第一轮写测试的旧实例，或套用重起把第一轮验收对话带进第二轮，违反 ADR 0009）；`isSlotReadyForAction` 在重试 3 次（约 7 秒）后就永久放弃并发 `action_failed`，起角色在「起终端 → 登记凭证 → 写实例表 → 写槽位并挂闹钟」之间被杀还会留下占名额的残余终端或无闹钟实例。
- 现有规则行只能表达改单层状态、叫谁和按单条规则计数熔断（`hub-types.ts`），既不认轨道（`track`），也表达不了「五种打回共用一个计数、到上限升级而非熔断」以及「同一事务里顺带换代、挂撤闹钟、设外部动作、放锁、推进工作组层」；若做成通用双层自动推进，反而会破坏主干 `DEFAULT_HUB_RULES` 中已有的 6 个双层同名事件与完整工作组模拟。
- 现有 `syncSubTaskRefInTx` 收到任何 CI 事件都会无条件改写 `sub_task.headSha`，`hub_known_facts` 每类只存一格且把交办人点头也当已知事实跨轮重放，导致旧提交乱序 CI 倒退 SHA、旧批准能自动套到新提交上。
- `awaiting_merge` 没有独立的 `merging` 状态，在飞的 `PUT /merge` 会被第 7 步或升级抢走状态，外部手合会绕过合入门混成正常完成；而加了 `merging` 若不把分支保护拒绝、PR 被关、权限不足、重试耗尽等结局做成完全分类出口，又会永久卡在 `merging` 占死范围锁。
- 合入调 GitHub 写接口按 ADR 0018 只准走前台模块，而验收预写测试若套用受保护的 `*.acceptance.test.*` / `x.acceptance.<种类>.test.*` 命名又会让主干必需检查 `guard` 直接变红（`packages/leak-scan/src/leak-guard/protected-paths.ts`）。
- 角色停机时若未持久化对话文件路径，终端退出后经进程树再也定位不到文件；反过来若为了读文件退避重试而拖延停机，又会让超预算或升级的角色继续烧 token。第 7 步若复用熔断专用的 `halted` 则破坏 `INV3`，且第 3 阶停机不叫醒任何人时需同步更新 `INV6` 的「已处理」定义。

按 ADR 0004 不打临时补丁的规矩，先把内核缺的最小能力集合一次定清、拆成小单并用确定性模拟锁住，再由新工人在稳固的内核上重写快车道。

## 做法

### 1. 角色槽位换代、退役队列、重连清未匹配终端与并发满冷却报警

（2026-12-09 已被取代：本节中枢角色槽位换代与退役不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；其中第③点按 decisions 第 50 条③「只装一家 AI 时退到同家别的模型并提醒」照旧，原文保留作历史。）

- **槽位换代与退役分离**：`hub_roles` 增加 `instance_generation`、`spawn_reason`（`initial | fresh_generation | stuck_restart | quota_failover`）和 `allow_unisolated_fallback`；另建 `hub_retiring_role_instances` 退役表（记 `role_instance_id`、`agent_id`、`terminal_id`、`role_slot_key`、`work_group_id`、`stop_reason`、`stop_completed`、`token_sync_done`、`retry_count`、`next_retry_at`）。当同一槽位要换新实例（第一轮验收写完测试停下后 `ci_passed` 起第二轮新验收，或第 7 步第 1 阶重起工人）时，在**同一个同步事务**内把旧实例移入 `hub_retiring_role_instances`、将 `hub_roles` 当前槽位重置为 `agent_id = null, terminal_id = null, confirmed_state = 'stopped'`、给 `instance_generation + 1` 并写明新的 `desired_state` 与 `spawn_reason`。执行器在该槽位仍有 `stop_completed = 0` 的退役实例前绝不起新实例；第二轮验收固定用 `spawn_reason = 'fresh_generation'`，**不拼接任何旧实例的接上用摘要**（守住 ADR 0009「验收每次新起，不被前面的解释带偏」），只有工人或规划的 `stuck_restart` / `quota_failover` 才带接上用摘要。
- **不做孤儿认领，重连只清未匹配的带槽位标签终端后重起，起好同事务挂闹钟**：中枢经槽位调 `herdrDispatch.runTerminal` 时补写 `orca.role_slot_key` 终端标签（配合已有的 `orca.managed`、`orca.role_instance_id`），省去起角色意图表。启动和断线重连对齐时，**只扫描带 `orca.role_slot_key` 标签的存活终端**（绝不碰交办人用 `orca run` 起的 AI 和交办人经 `owner-role-spawn-service` 起的角色——这两类虽带 `orca.managed = "1"`，但不写 `hub_roles` 也不带 `orca.role_slot_key`）：只有与当前 `hub_roles` 行（`desired_state = 'running'` 且 `agent_id`、`terminal_id` 一致）、`hub_role_instances` 的 `running` 记录（满足主干隔离状态权威校验）及已登记有效凭证三者全部对得上的槽位终端才保留，并在同一对齐事务内确保其卡死闹钟处于武装状态；**其余任何对不上的带 `orca.role_slot_key` 终端**（含起终端后、登记凭证或写实例表前被杀留下的半成品终端、旧代终端、已入终态工作组的终端）一律立即停掉并清理目录、释放并发名额，再由执行器按 `hub_roles` 从头干净补起。正常起角色或换代补起成功时，执行器在把新 `agent_id`、`confirmed_state = 'running'` 写回 `hub_roles` 的**同一个短事务**内挂好该槽位的卡死闹钟，消灭「写完槽位、挂闹钟前被杀导致新实例永久无闹钟」的断层。名额按工作组（工人 `wg:<id>:worker`，默认 3）或小工单（验收 `wg:<id>:verifier:<issue>`，1）计，退役实例停妥当场触发 `drain()` 补起。
- **并发满或等旧实例停妥冷却等待（记告警、等太久走第 7 步）与真失败分开**：`HubRoleRuntimePort` 起角色返回明确分类：① `deferred_concurrency`（撞并发上限）只写 `next_action_retry_at` 退避冷却，**不累加** `action_retry_count`、不受 `maxRetries` 永久排除、不发 `action_failed`；无论槽位是因 `deferred_concurrency` 等待并发名额，还是因换代等退役表里旧实例 `stop_completed = 1` 而暂不起新实例，均记录槽位首次等待时间 `waiting_since`——连续等待超过 `concurrency_wait_warn_ms`（默认 10 分钟）时写一条去重告警 `concurrency_wait_prolonged` 记入库并在看板上可见（不直接打扰交办人），等太久跨过卡死超时阈值时按 ADR 0009 第 7 步卡死的路走（先重起一次、再叫诊断，再不行才找交办人）；② `transient_error`（通信超时等）累加 `action_retry_count` 指数退避，超上限发 `action_failed`；③ `permanent_failure`：只装了一家 AI 时按 decisions 第 50 条③ 与 ADR 0020 退到同家别的模型、记 `single_provider_fallback` 在看板上一直醒目提醒并照常跑，**不算** `permanent_failure`；只有这家缺角色所需能力，或已装多家却仍配成同家、只装一家却配成同一模型这类真配置硬错，才判 `permanent_failure` 立即落确定性失败事件进入 `stopped_for_owner` 并报警。

### 2. 规则按轨道隔离、声明式计数组与同事务规则效果（完整工作组行为不变）

（2026-12-09 已被取代：本节中枢规则表与快车道轨道不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- **规则按轨道显式隔离**：`work_group` 与 `sub_task` 层的 `HubTransitionRule` 必填非空 `tracks: readonly WorkGroupTrack[]`（禁止省略默算全轨道，防完整工作组规则串入快车道；主干 `DEFAULT_HUB_RULES` 中现有的工作组与小工单规则全部显式标 `tracks: ["full"]`，快车道规则显式标 `tracks: ["fast_track"]`，仅项目级的 `liaison` 层规则不区分轨道）。四处同步按轨道生效：① 处理器取工作组 `track`（`sub_task` 层反查所属工作组）传入 `matchHubRules`；② 模拟影子模型走完全同一个 `matchHubRules`；③ 启动校验按 `(track, layer, triggerEvent, fromState, targetRole)` 查重复分派键，并强制**同一轨道内、同一个 `(layer, triggerEvent, fromState)` 至多只有一条规则改状态**（无论 `targetRole` 是否相同，禁止同事件两条规则竞态写状态）；④ Tarjan 强连通分量无上限唤醒环与清计数检查按每条轨道分别建图校验。
- **小工单规则按需声明顺带推进工作组层（不做通用双层自动推进）**：只在 `layer: "sub_task"` 的 `HubTransitionRule` 上增加可选声明 `alsoTransitionWorkGroupTo?: WorkGroupState`（仅快车道规则使用，在同一个 `runSingleEventTx` 内顺带更新所属工作组状态与 `state_epoch`，不产生第二条叫醒消息）。`validateHubRuleTable` 的跨层冲突检查**只管带 `alsoTransitionWorkGroupTo` 的规则**（断言同一轨道、同一 `triggerEvent` 下不存在会同时命中的 `work_group` 层规则），主干 `DEFAULT_HUB_RULES` 里原有的 6 个双层事件标上 `tracks: ["full"]` 后行为不变，完整工作组模拟原样通过。
- **声明式共享计数组与同事务规则效果**：为让查环检查和影子模型只看同一张规则表、不另起隐藏状态机，在 `HubTransitionRule` 上补齐两项声明式内核能力：
  1. **共享计数组（`counterGroup`）**：允许几条同轨规则共享 `{ groupKey, scope: "sub_task" | "work_group", maxTriggers, onCapReached }`；`onCapReached` 既可设为 `"trip_breaker"`（兼容既有熔断），也可指定转入目标状态并附带工作组层推进与效果（如快车道的 `ci_failed`、`verification_rejected`、`owner_merge_rejected`、`merge_gate_blocked`、`merge_gate_conflict_rework` 五条规则共享 `fast_track_rework` 计数组，默认 `maxTriggers = 1`，超限时直接转 `escalated_to_full_track` 并顺带推工作组到 `escalated`，不走熔断；查环检查直接识别 `maxTriggers` 为有界环，影子模型按同一声明推演）。
  2. **同事务规则效果（`effects`）与登记式业务事务钩子**：规则行可声明内核原生效果——目标槽位换代退役并设新 `desired_state`/`spawn_reason`、挂或撤槽位/全组闹钟、设置子任务 `desired_action`（`poll_ci | inspect_for_merge | execute_rebase_merge | null`）、释放范围锁并按序晋升下一个排队工作组发 `scope_lock_acquired`。快车道专有业务列（如锁死 `approved_commit_sha`、记账收尾、写升级原因与告警）只通过创建 `HubService` 时登记的单个同步事务回调 `onRuleAppliedInTx`（定义在 `hub-types.ts`，由 `hub-service.ts` 传入 `processor/index.ts` 在同一 `runSyncTx` 内调用）写入，不准在 `processor/` 里反向引用业务模块，也不准在钩子里私改中枢状态列；若依赖边界清单需同步登记，走 `check-adjustment`。

### 3. 提交哈希唯一来源、按 SHA 存已知事实与钉死验收目标

（2026-12-09 已被取代：本节中枢状态机字段与已知事实分格不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- **`headSha` 只准由 `worker_completed` 写入**：收紧 `syncSubTaskRefInTx`，只有 `worker_completed` 在合法工作态（`working` 或 `rework_required`）且通过边界预检时才更新 `sub_task.headSha` 与 `sub_task.prNumber`；`ci_passed`、`ci_failed`、`pr_merged` 绝不覆盖 `sub_task.headSha`，堵死乱序旧提交 CI 把 SHA 倒退回去的漏洞。
- **已知事实按提交哈希分格且不丢先到 CI**：`hub_known_facts` 主键改为 `(scope_key, fact_category, commit_sha)`（与提交无关的事实 `commit_sha` 置空串），晚到的旧 SHA 结果不会覆写新 SHA 的事实；`isKnownFactValidForEntity` 对所有提交相关事实强制要求 `fact.commitSha === sub_task.headSha`。任何渠道观测到的 CI 结论（回调、重连快照、按需探查）进门都先写入对应 `commit_sha` 的已知事实而不丢弃：子任务已在 `awaiting_ci` 且 `headSha` 匹配则立即迁移；若 CI 比 `worker_completed` 先到，子任务随后进入 `awaiting_ci` 并写下 `headSha` 的同一事务即按该 SHA 自动重放推进。
- **中枢钉死验收 SHA，交办人决定与合入门结论绝不跨轮重放**：`ci_passed` 换代起第二轮验收时，由中枢把当前 `sub_task.headSha` 钉入待验记录和叫醒载荷，`verification_completed` 汇报的 `commitSha` 与之不等即拒绝。`merge_gate_passed_awaiting_owner`、`merge_gate_auto_approved`、`owner_merge_approved`、`owner_merge_rejected` 一律固定 `recordAsKnownFact: false`，永不写进 `hub_known_facts`；`approved_commit_sha` 只从当轮批准事件经状态、状态纪元与 `expectedCommitSha === sub_task.headSha` 校验后的载荷写入，杜绝旧提交上的点头在打回重做后自动套到新提交上。

### 4. `merging` 完全分类出口、固定核验顺序与快车道外部合入拦截

（2026-12-09 已被取代：本节中枢与快车道合入状态机不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- **独立 `merging` 状态与开关双路径汇合**：`SUB_TASK_STATES` 新增 `merging`。自动合入开关关着（默认，decisions 第 56 条③）时，`inspect_for_merge` 全过发 `merge_gate_passed_awaiting_owner` 迁 `awaiting_owner_merge_approval`，交办人带 `expectedCommitSha` 点头后经 `owner_merge_approved` 迁入 `merging`；开关打开时，`inspect_for_merge` 跑完同一套合入门后只追加带 `commitSha` 的 `merge_gate_auto_approved` 事件，由处理器在同步事务内核对子任务仍处 `awaiting_merge`、开关仍开且 `sub_task.headSha === commitSha` 后迁入 `merging`。进入 `merging` 同事务锁死 `approved_commit_sha` 并置 `desired_action = 'execute_rebase_merge'`。`resolveGitHubItemLayer` 对 `fast_track` 且处于 `merging` 的子任务按 `sub_task` 层路由 `pr_merged`。
- **执行器固定三步顺序与 `merging` 五类完全分类出口（绝不卡死占锁）**：第 7 步、超预算和升级规则均不匹配 `merging`。`execute_rebase_merge` 严格按**「① 先查 `pulls/{pr}` 是否已合入 → ② 未合入才按 `approved_commit_sha` 复核合入门 → ③ 经前台窄合入能力口调 `PUT /pulls/{pr}/merge`（固定 `merge_method: "rebase"` + `sha: approved_commit_sha`）」**的固定顺序执行（防止被杀重启后对已 rebase 合入的 PR 重跑 `compare` 误判阻断），并将所有可能结局做成完全分类：
  1. **已授权合入**（`pr.merged === true` 且合入前 `head.sha === approved_commit_sha`，或第 ③ 步 `PUT` 当场返回合入成功）：发 `pr_merged`，单事务完成 `st -> merged`、顺带推 `wg -> disbanded`、记账收尾、释放范围锁并晋升下一个排队工作组；
  2. **未授权合入**（`pr.merged === true` 但 `head.sha !== approved_commit_sha`）：发 `external_unverified_merge`，单事务进 `stopped_for_owner`、放锁、退役所涉角色并记严重告警；
  3. **冲突或批准后新推提交漂移**（`pr.merged === false`，且当前 `pulls/{pr}.head.sha !== approved_commit_sha` 或 GitHub 返回冲突/可重基失败；同步接口 `PUT /pulls/{pr}/merge` 遇到代码冲突与分支保护拒绝一样都回 `405`，要再读一次 PR 的 `mergeable`、`mergeable_state` 区分「冲突返工」和「硬拒」）：发 `merge_gate_conflict_rework`（计入 `fast_track_rework` 计数组：未超上限退回 `rework_required` 并在同事务重检当前累计 token 是否已超 `budget_limit_tokens`——已超预算则当场直进 `stopped_for_owner` 放锁报警而不漏事件，未超则起/叫醒工人并挂新闹钟；超打回上限则直接转 `escalated_to_full_track` / `wg -> escalated` 并放锁）；
  4. **瞬时网络 / 5xx / 二级限流**：指数退避重试，最多 `max_merge_transient_retries` 次（默认 5 次），耗尽即归入第 5 类；
  5. **其余一切拒绝或硬错**（分支保护要求人工审查或额外状态检查、签名或线性历史规则拒绝、PR 已关闭未合、403 权限不足、复核合入门出现非冲突不通过、或瞬时重试耗尽）：一律发 `merge_failed`，单事务将子任务与工作组迁入 `stopped_for_owner`、**释放范围锁并晋升排队组**、退役所涉角色并写严重告警交由交办人处理。
- **快车道外部未授权合入拦截（不影响完整工作组）**：仅对 `track === 'fast_track'` 的工作组，无论在 `inspect_for_merge`、`execute_rebase_merge` 还是重连 `fetchGitHubSnapshot` 中发现 GitHub 上 `pr.merged === true`，只要子任务不在 `merging` 或 `head.sha !== approved_commit_sha`，一律发 `external_unverified_merge` 进 `stopped_for_owner` 放锁报警；`full` 轨道工作组保持既有 `executing -> pr_merged -> wr:merged-audit` 行为不变。
- **`inspect_for_merge` 有界重试与确定性阻断出口**：`inspect_for_merge` 遇瞬时读取失败最多指数退避重试 `max_inspect_transient_retries` 次（默认 5 次），超限发 `merge_failed` 进 `stopped_for_owner` 放锁报警；遇确定性门禁不通过必发 `merge_gate_blocked` 离开 `awaiting_merge`——凡属越出冻结范围、触碰受保护/关键路径或超 `fast_track_max_files` 直接转 `escalated_to_full_track`（`wg -> escalated`），其余阻断原因计入 `fast_track_rework` 计数组走退回返工或超限升级。

### 5. 合入门同提交取证、验收测试命名落盘与前台窄合入口

（2026-12-09 已被取代：本节快车道后台封存与前台合入门不再做，改由验收核对预写测试未改后由负责人自己核 CI 合入，见 decisions 第 69、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- **验收测试用普通紧邻测试命名、后台封存哈希、工人随分支原样提交**：因 `*.acceptance.test.*`、`x.acceptance.<种类>.test.*` 与 `acceptance/**.test.*` 属受保护路径会让普通 PR 的 `guard` 必红（`packages/leak-scan/src/leak-guard/protected-paths.ts`），快车道第一轮验收按 ADR 0012「程序内部」写成普通紧邻测试文件名（`xxx.test.ts` 或 `xxx.某场景.test.ts`），经 `orca` 提交相对路径与全文（`acceptance_tests_staged`）。后台当场做封存预检：① 路径匹配仓库测试运行器包含规则且不命中排除项；② 不触碰任何受保护路径；③ 与工作组冻结 `allowedPaths` 合并去重后的总文件数 `<= fast_track_max_files`（默认 3）。预检通过后，后台计算并封存每个测试文件的 `(path, mode: "100644", blobOid, sha256)` 入库，将文件以只读权限（`0444`，防工人误改）写入任务工作目录，由工人随实现代码一并原样提交进分支与 PR；防篡改由合入门在 GitHub 目标提交树上逐文件核对封存的 `(path, mode, blobOid, sha256)` 守住（同步在 ADR 0012 第 45 行补一句说明）。
- **Git 树哈希、全分页接口与必需检查核对（不在交办人账号跑 AI 代码）**：只读合入门取证模块先读 `pulls/{pr}` 取 `base.sha` 与 `head.sha`（要求等于 `expectedCommitSha`），再按不可变 `expectedCommitSha` 查 `git/commits/{expectedCommitSha}` → `git/trees/{treeSha}?recursive=1`（若 `truncated: true` 则按封存路径逐级查子树）→ `git/blobs/{blobOid}` 核对每个封存验收测试的 `(path, mode, blobOid, sha256)`；同时分页拉全 `compare/{baseSha}...{expectedCommitSha}`、`pulls/{pr}/commits`、`pulls/{pr}/files`、`commits/{expectedCommitSha}/check-runs` 与 `actions/runs?head_sha={expectedCommitSha}`（强制核对拉取条数等于总数、末次提交 `sha === expectedCommitSha`、结束前重读 `pulls/{pr}` 确认 HEAD 未漂移）。CI 核验要求 `expectedCommitSha` 上无任何未完成或非成功 `check-run`，且主干防改松守卫 `guard`（`pull_request_target`，守住 `.github/`、`tools/`、`vitest.config.*`、`package.json` 脚本等）、**由 `pull_request` 事件触发的那条 `check`**（因 `ci.yml` 对 `push` 与 `pull_request` 产出两条同名 `check`，必须经 `actions/runs` 的 `event === "pull_request"` 与 `check_suite_id` 关联核对，修 bug 单的「旧代码上失败」只在那条里跑）、密钥检查 `gitleaks` 全部存在且 `completed/success`（外部项目由项目配置显式列出必需检查名及触发事件要求，彻底删除按 `/test|check|ci/` 模糊匹配或缺守卫放行的逻辑）。
- **前台逐提交核对与前台窄合入能力口（守住 ADR 0018 / 0022）**：① `frontGate.pushCode` 放行时把 `prepared.commits` 中的**全部提交 SHA** 及各提交 noreply 校验结果逐条写入 `front_gate_pushed_commits`，合入门核对 PR 提交列表里的每一个提交均已登记且 `all_noreply = 1`；② `PUT /pulls/{pr}/merge`（使用交办人侧后台的 `gh` 登录）按 ADR 0018「往外发的代码只准写在前台模块」做成 `apps/server/src/adapters/front-gate/` 下的窄合入能力对象 `FrontGateMergePort`（只暴露带固定 `merge_method: "rebase"` 与必填 `expectedHeadSha` 的单方法，绝不挂进给 AI 角色调的 `front-gate-route.ts`），仅在服务端组合根注入快车道合入动作提供者。

### 6. 执行器可插动作并入唯一定时器、先停机再按实例换行做末次增量记账

（2026-12-09 已被取代：本节中枢执行器与每件活增量记账不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- **可插动作提供者并入唯一定时器（不破 ADR 0007 / 0021 / 0022）**：`HubExecutor` 增加可插的 `HubExecutorActionProvider` 接口（暴露 `getEarliestDueIso()` 与受重连闸门、`waitForIdle()` 及 `SimulatedProcessKillError` 传播约束的 `runDueActions()`），执行器取 `hubStore.getEarliestWakeupDueIso()` 与各提供者最早到点时间的最小值挂**全进程唯一一个单次定时器**。`awaiting_ci` 期间的 `poll_ci`、`inspect_for_merge`、`execute_rebase_merge` 与增量 token 同步全部作为持久化动作提供者接入，不另开内存轮询器，也不把业务表写进 `sqlite-hub-alarms-repo.ts`。
- **真实事件源与事实探针接线**：`assembleFastLane` 向 `createHubService` 接入 `boardService.onAgentLifecycleChange`（忙闲与轮次推进转 `onHerdrSignal`，角色首次进入 `working` 或首轮完成时定位并持久化对话文件 `file_path` 与 `inode`，每轮结束同事务标 `sync_needed = 1`；断线重连新快照触发 `reconcileAfterReconnect()`）、`fetchGitHubSnapshot`（重连时只读扫描带活跃 `prNumber` 的未终态子任务）以及真实事实探针（核对终端存活、取终端末屏算 SHA-256、经 `FileSliceReaderPort.statFile` 读对话文件真实 `mtimeMs`）。
- **先撤凭证停机、再按持久化路径做末次换行增量同步**：`hub_task_token_cursors` 按 `(work_group_id, role_instance_id)` 建主键（换代新实例游标从 `0` 读起）。当角色进入 `hub_retiring_role_instances` 待停时，执行器严格按**「① 立即调用 `revokeCredentialsForAgent` 撤掉凭证 → ② 若该实例 `file_path` 仍为空且终端仍存活，趁进程树还在做最多 1 次无重试的快速 `sessionLocator.locate` 记下 `file_path` → ③ 立即调用 `interruptTerminal` 停掉终端并置 `stop_completed = 1`（绝不为读文件重试拖延停机、放任失控角色继续烧 token） → ④ 终端停下后，按已记下的 `file_path` 跑最后一次增量读取并置 `token_sync_done = 1`」**执行；若进程在首轮落盘前就被杀或停机后有限次重试仍读不到对话文件，落库递增 `transcript_unreadable_count` 并置 `usage_incomplete = 1` 后立即结清退役行，既不静默记 0 也不卡死。`readTranscriptDelta` 每次按 `byte_offset` 最多读 `REMOTE_SLICE_MAX_BYTES`（2 MiB），只切到缓冲区**最后一个 `\n`（`0x0A`）之后**解析完整行，单事务更新 `byte_offset`、累计 token 与 `seen_message_ids_json`；未读到文件末尾则保持 `sync_needed = 1` 续读下一块。本轮提供单任务记账落库、合入后问题补记与按 `workGroupId` 读取单任务账目的接口（跨任务按轨道、结局过滤并下推汇总的查询接口随 #115 统计页一起实现）；`hub_events` 只记结构化标识、枚举与哈希，正文只存业务表。

### 7. 非熔断终态、超预算直停与卡死三阶恢复、全连接安全/活性不变式

（2026-12-09 已被取代：本节中枢终态、超预算直停、打回熔断与快车道不变式不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- **独立非熔断终态与 `INV6` 终态告警扩展**：`halted` 专留给 ADR 0021 熔断器（带 `preHaltState`、挂起收件箱、可经 `owner_breaker_reset` 恢复）。新增两类非熔断终态：工作组 `escalated`（配子任务 `escalated_to_full_track`，供 #158 完整工作组直接接手，无熔断挂起包袱）与工作组/子任务 `stopped_for_owner`（token 超预算直停、第 7 步卡死第 3 阶停机、外部未授权合入、`merge_failed` 或起角色配置硬错）；进入任一终态同事务将组内活跃角色移入退役待停、丢弃待送收件箱（记审计原因）、完成记账、写持久化告警、释放范围锁并晋升排队组。同步更新 `hub-sim-drop-check.ts` 的 `INV6`（`isFiredAlarmHandled`）：已触发闹钟除「已叫醒角色、已触发熔断、工作组被阻塞」外，**工作组已进入非熔断终态（`stopped_for_owner` 或 `escalated`）且落库对应告警记录**同样判定为已处理（闹钟触发事件继续保留 `${alarm.alarmKey}:${alarm.dueAt}` 作 `subjectKey`）。
- **超预算直接停下找交办人，卡死仍走第 7 步三阶恢复**：按交办人定的规矩（2026-12-07 先定快车道、2026-12-08 扩到所有工作组，见 decisions 第 58 条，改写 ADR 0009 第 7 步中超预算那一种），所有工作组（快车道和完整工作组）里一件活花的 token 超了预算，都不再重起、不叫诊断，直接停下找交办人；疑似卡死、打回两次还不过照旧走三阶恢复。落到本 ADR 的技术做法与快车道接线上：预算不设按阶递增余量，只保留单一上限字段 `budget_limit_tokens`（所有角色的 token 照常如实记入总账）；快车道任务累计消耗的 token 超过 `budget_limit_tokens` 时，由 `token_budget_exceeded` 单事务直接迁入 `stopped_for_owner`（退役在跑角色、释放范围锁并写告警找交办人）；疑似卡死照旧走「第 1 阶换代重起工人 → 第 2 阶起并叫醒异家诊断 → 第 3 阶 `stopped_for_owner` 找交办人」（快车道打回超 1 次按 ADR 0009 快车道规则升 `escalated`，完整工作组打回两次还不过照旧走三阶）。
- **共享 `txDepth` 全连接崩溃模拟与 6 条快车道安全不变式**：底层单连接事务执行器提供 `SharedTxCrashTracker`，把 `store.hub`、`stateWriter`、`store.fastLane`、`store.taskAccounting`、`store.roleRuntime`、`frontGateStore` 及凭证写操作全部挂在**同一个** `txDepth` 计数器上（`runSyncTx` 算 1 次原子提交，任何事务外散写在 `txDepth === 0` 处单独触发被杀）。故障清除并跑完退避时钟后，必须同时满足 `hub-sim-liveness.ts` 全部内核不变式（含更新后的 `INV6`）以及以下 **6 条快车道安全不变式**：
  1. **`FL-INV1`（同提交合入绑定）**：凡处于 `merging` 或 `merged` 的子任务，`approved_commit_sha` 必非空，且封存验收测试树哈希、全量必需检查（`guard`、`check`、`gitleaks`）成功、改动范围不越界与逐提交前台放行记录全部锚定在该同一 `approved_commit_sha`；`auto_merge_enabled = false` 时必存在匹配该 `approved_commit_sha` 与当轮状态纪元的 `owner_merge_approved` 事件。
  2. **`FL-INV2`（合入调用幂等上限）**：对任意 `(prNumber, approved_commit_sha)`，除前次 `PUT /pulls/{pr}/merge` 因崩溃或超时处于结果未知且重查 `pr.merged` 仍为 `false` 外，`PUT /pulls/{pr}/merge` 至多调用 1 次，且参数恒为 `merge_method: "rebase"` 与 `sha: approved_commit_sha`。
  3. **`FL-INV3`（角色代数隔离与零无凭证槽位终端）**：对齐收敛后，每个槽位带 `orca.role_slot_key` 的存活终端 `<= 1`，带 `orca.role_slot_key` 的存活终端总数严格等于中枢槽位并发计数，其中缺少有效凭证或缺少 `hub_role_instances` `running` 记录的为 `0` 个，且不带 `orca.role_slot_key` 的受管终端（`orca run` 与交办人起的角色）零误停；第二轮验收的 `role_instance_id` 必异于同工单首轮验收且未注入首轮验收摘要。
  4. **`FL-INV4`（终态、范围锁与收件箱收口）**：子任务处于 `merged`、`escalated_to_full_track`、`stopped_for_owner` 之一时，所属工作组必处于对应终态（`disbanded`、`escalated`、`stopped_for_owner`），其 `scope_locks` 必已释放，组内所有槽位 `desired_state = 'stopped'` 且收件箱无 `pending`/`parked`/`dispatching` 残留。
  5. **`FL-INV5`（未授权合入零漏放）**：快车道关联 PR 在 GitHub 上 `merged === true`，但合入发生时子任务不在 `merging` 或合入 `head.sha !== approved_commit_sha` 的，工作组必处于 `stopped_for_owner` 且存在 `external_unverified_merge` 严重告警，绝不处于 `completed` 或 `disbanded`。
  6. **`FL-INV6`（记账单调与不可读显式留痕）**：任意任务与角色实例的累计 token、用时、打回轮数、交办人介入次数在崩溃恢复前后单调不减；凡退役结清时仍未读到对话文件的实例，`transcript_unreadable_count >= 1` 且所属任务 `usage_incomplete = 1`。

## 留着的口子

（2026-12-09 已被取代：本节针对快车道、中枢与合入门的边界分析已不再适用，见 decisions 第 69、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- **同一个 CI 任务内的蓄意测试运行器篡改**：GitHub Actions 的 `pull_request` `check` 任务在同一个容器账号里运行 `pnpm run test`（执行 PR 分支里的工人代码）。`guard`（主干 `pull_request_target`）与目标提交 Git 树哈希能挡住改检查配置、改 `tools/`、改或删封存验收测试文件、漏配测试路径，但挡不住蓄意对抗的工人在测试进程内存里劫持断言或伪造标准输出（即使在同任务末尾打印结构化日志证据行也同样能被伪造，故本轮不做该证据行）。现阶段靠默认开启的「交办人一键同意」（decisions 第 56 条③）只在角色隔离时算兜底；角色没隔离在交办人账号里跑时（decisions 第 55 条），交办人账号内不分辨交办人和 AI（decisions 第 61 条），一键同意只防诚实的失误、防不了存心使坏，那时的墙只有 AI 系统账号（decisions 第 52 条①）；若后续要把自动合入开关长期打开，需另行评估把封存验收测试放到隔离检出步骤或独立工作流里跑。
- **远端机器断连期间的旧终端停机与并发名额等待**：若某台远端电脑上的旧终端因断网暂时停不掉，换代等旧实例 `stop_completed = 1` 以及同作用域的 `deferred_concurrency` 都会持续冷却等待而不硬抢名额（避免双起超限或新旧并存）；超过 `concurrency_wait_warn_ms` 后先记下 `concurrency_wait_prolonged` 告警供看板展示，若一直恢复不了、等太久跨过卡死超时阈值，则按 ADR 0009 第 7 步卡死的路走（重起、诊断，再不行才找交办人）。
- **CI 跑完到真合入之间主干前进**：GitHub Actions 的 `pull_request` 事件默认检出 PR 头合到当时主干上的那份（`refs/pull/<pr>/merge`），所以 PR 上的 `check` 测的是以触发时主干为准合进去的样子，但 CI 跑完到真合入之间主干可能又合进了别的东西。快车道接受这个口子，不要求分支跟上主干；理由是同项目快车道组之间已有范围锁、一组最多 3 个文件，合进去以后主干的 `push` CI 照跑，红了记成「合入后又发现的问题」（decisions 第 56 条④）观察。比过的做法（见 #237 调研）：① **要求基于最新主干再合** 或 **开分支保护「Require branches to be up to date before merging」**（[About protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)）——只要主干有别的 PR 先合，就要更新分支并重跑 CI，在默认先点头再合的流程里交办人要等完再重新点头，每件快车道会多打扰交办人一到两次（且免费版私有练习仓库没有分支保护）；② **启用 GitHub merge queue**（[Managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)）——工作流须挂 `merge_group` 事件（否则必需检查不报、合不进去），同步合入接口不支持 merge queue，免费版私有仓库也不可用，且同样增加临时分支队列等待与重跑延迟，当前单组限 3 文件加范围锁的规模用不上。

## 考虑过的做法

- **不改中枢内核，继续在业务接力层打补丁绕过内核限制**：第一版代码与工人首轮重构设计已证明，单行 `hub_roles`、3 次重试封顶、无轨道规则匹配、无条件覆盖 `headSha` 和单格已知事实是内核结构限制，在外面包多少层都会在合入、起角色、等 CI 三处重新露出两步间死锁和竞态。
- **做「一条事件自动推两层」的通用机制加全轨道跨层单次叫醒启动检查**：主干 `DEFAULT_HUB_RULES` 已有 6 个事件在工作组层和小工单层同时配有叫醒规则，且完整工作组模拟靠不带层级的事件驱动工作组层；通用双层推进会让主干现有规则表启动即报错、模拟双发叫醒。改为仅允许快车道小工单规则显式声明 `alsoTransitionWorkGroupTo`，对完整工作组零影响。
- **落起角色意图表并在重连时认领孤儿终端**：`role-spawn-executor.ts` 先起终端（`:178`），后登记落库凭证（`:184`）再写 `hub_role_instances`（`:186`），且主干要求有权威 `hub_role_instances` 记录才算隔离角色；认领中途被杀的终端会救活一个既无落库凭证、又过不了隔离核验的残废实例。改为重连对齐时只对带 `orca.role_slot_key` 且三者对不上的中枢槽位终端一律停掉重起，既不碰交办人自己的终端，又无无凭证死角。
- **在 `pull_request` 的 `check` 任务日志里打印 `ORCA_CI_EVIDENCE_V1` 结构化证据行（单开检查调整单）**：由于 `pnpm run test` 在同一任务里执行工人代码，恶意代码既能往标准输出伪造同名证据行，也能在打印步骤前改写容器磁盘上的脚本，花一张检查调整单、日志解析器和练习项目模板耦合换不来防蓄意伪造的保证；改用目标提交 Git 树 blob 哈希 + 封存路径预检 + `guard` + `check` 组合，并把同任务内存篡改坦白列进「留着的口子」。
- **先等增量 token 同步（含失败退避重试）跑完再调 `stopRole` 关终端**：会让因超预算或升级待停的失控角色在重试期间继续烧 token，且正在一轮输出中的角色在读完到停下之间刷出的内容照样会丢；改为先撤凭证、必要时做 1 次无重试路径定位、立即打断停终端，停稳后再按记下的路径做末次增量读取。
- **快车道升级和第 7 步停机继续复用 `halted` 状态，或在 `subscribeLiveSources` 另开内存定时器轮询 CI**：前者把可恢复熔断与终态混为一谈并破坏 `INV3`；后者违反 ADR 0007 与 ADR 0021 单一定时器规矩且逃出 `SimClock` 与 `waitForIdle()` 控制。
- **改用 GitHub 异步合入接口 `PUT /pulls/{pull_number}/merge-async`**（[Merge a pull request](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)）：GitHub 文档建议改用异步接口（仅针对不支持 stacked PR 与 merge queue 作建议，并未弃用同步接口）。异步接口回 `202` 加 UUID，需再用 `GET .../merge-async/{uuid}` 查结果且结果只留 24 小时（过期 404）；默认 `merge_action` 有合入队列就进队列（`enqueued` 不代表已合入）；它的 `409` 意思是「已有合入请求在排」，与同步接口的 `409`（「传入 `sha` 与 PR 头对不上」）语义不同；且请求后 PR 被推新提交会取消合入。快车道用不上它多出来的合入队列与 stacked PR，换异步还会多一个在飞状态与 24 小时结果过期口子，因此照旧用同步接口 `PUT /pulls/{pr}/merge`。

## 后果

- 砍掉了起角色意图表、孤儿认领、通用双层引擎、按阶递增恢复预算余量（本 ADR 做法只留单一预算上限字段 `budget_limit_tokens`）和 `ORCA_CI_EVIDENCE_V1` 检查调整单；内核只补最小声明式底座（槽位换代退役、轨道与计数组/规则效果、按 SHA 已知事实、`merging` 与非熔断终态、可插动作提供者），后续 #158 完整工作组可直接复用。（2026-12-09 已被取代：中枢底座与快车道不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- `packages/contract` 新增 `awaiting_owner_merge_approval`、`merging`、`escalated`、`stopped_for_owner` 状态、快车道新触发事件枚举与记账的 `usageIncomplete` / `transcriptUnreadableCount` 字段；ADR 0012 第 45 行在单 4b 同步补注快车道验收预写测试的命名与 Git 树哈希保护方式。（2026-12-09 已被取代：快车道、中枢与每件活记账不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- **交办人已定的两件事（见 decisions 第 58、59 条）**：① **所有工作组超预算一律直接停下找交办人（2026-12-07 晚定快车道，2026-12-08 早扩到所有工作组）**：无论是快车道还是完整工作组，一件活花的 token 超了预算，不再重起、不叫诊断，直接停下找交办人；疑似卡死、打回两次还不过照旧走三阶恢复（同步改写 ADR 0009 第 7 步里超预算这一种）（2026-12-09 已被取代：其中的第 58 条超预算停下与中枢三阶恢复不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）；② **练习项目在交办人的 GitHub 组织下单独建私有仓库（2026-12-07 晚定）**：建在交办人的 GitHub 组织下（免费版，私有仓库没有分支保护，必需检查由合入门自己核），具体位置放本机配置、不写进仓库，跟 `orca-board` 仓库分开，每次验收前用脚本重置、不放任何真数据；按本 ADR 拆单由单 5b 创建该私有仓库并跑通端到端真跑验收。
- PR #165 关闭或重置分支，前序小单可并行推进，合入后由新工人完成快车道收口与练习项目真跑。（2026-12-09 已被取代：快车道不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

## 拆单

（2026-12-09 已被取代：本节中枢、快车道、前台合入门与每件活记账拆单不再做，见 decisions 第 69、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；其中涉及的第 50 条③与第 59 条练习项目独立私有仓库决定照旧，原文保留作历史。）

拆成 10 张边界清晰的小单；**单 1、单 4a、单 4b、单 4c 互不阻塞可同时开工**，单 1 合入后 **单 2、单 3a、单 3b 可三路并行**，每张单的验收均为动手前可直接写成自动化测试的量化断言：

1. **内核重构（行为不变）：执行器可插动作提供者与同连接共享事务崩溃追踪**
   - 范围：`HubExecutor` 抽出 `HubExecutorActionProvider` 并入进程唯一定时器与重连闸门（不改 `sqlite-hub-alarms-repo.ts`）；`hub-sim-crash-store.ts` 抽出多存储端口共用同一 `txDepth` 的 `SharedTxCrashTracker`。
   - 依赖：无（基于 `main`，立即开工）。
   - 验收：① 既有 `hub-core` 与 `hub-simulation` 测试零修改全绿；② 注册 2 个外部 `HubExecutorActionProvider` 时，进程活跃定时器句柄数恒 `<= 1`，最早触发时刻等于 `min(hubAlarmDue, provider1Due, provider2Due)`，且 `reconciling === true` 期间 `runDueActions` 调用次数为 `0`；③ 在同一 `runSyncTx` 内连续写 3 个不同存储端口时 `SharedTxCrashTracker` 提交计数仅 `+1`，而在事务外任一端口执行单条写语句时立即在 `txDepth === 0` 处抛出 `SimulatedProcessKillError`。
2. **内核新能力 A：角色槽位换代退役、重连清未匹配槽位终端、同事务挂闹钟与冷却等待处理**
   - 范围：`hub_roles` 加 `instance_generation`/`spawn_reason`/`allow_unisolated_fallback` 与 `hub_retiring_role_instances`，补 `orca.role_slot_key` 终端标签；对齐时只扫描带 `orca.role_slot_key` 的终端并停掉三者不匹配者后重起（不碰 `orca run` 与交办人起的角色）；写回 `agent_id` 同事务挂闹钟；`fresh_generation` 禁带旧摘要；`deferred_concurrency` 与等旧实例 `stop_completed = 1` 均计入 `waiting_since`，超告警阈值记 `concurrency_wait_prolonged` 供看板展示、等太久超卡死阈值走 ADR 0009 第 7 步卡死路径；只装一家 AI 时按 decisions 第 50 条③ 退到同家别的模型提醒并照常跑，仅多家配同家或缺能力等真配置错算 `permanent_failure`。
   - 依赖：单 1。
   - 验收：① 同时存在 `orca run` 终端、交办人经 `owner-role-spawn-service` 起的角色终端，以及在「`runTerminal` 后、`registerSpawnCredentials` 前」「写凭证后、`upsertRoleInstance` 前」「写实例表后、更新 `hub_roles` 前」三个注入点分别杀进程的中枢槽位终端，跑一轮对齐后：`orca run` 与交办人起的角色终端存活数及目录 `100%` 原样保留，每个槽位带 `orca.role_slot_key` 的存活终端数 `<= 1`、中枢并发占用数严格等于带 `orca.role_slot_key` 的实际存活终端数、其中缺有效凭证或缺 `hub_role_instances` `running` 记录的为 `0`；② 存活槽位写回 `agent_id` 后立刻杀进程，库内对应槽位的 `active` 卡死闹钟条数恒为 `1`；③ 旧实例 `stop_completed = 0` 期间触发换代，新 `runTerminal` 调用次数为 `0`，旧实例停妥后新实例 `role_instance_id !== oldId` 且 `spawn_reason = 'fresh_generation'` 时 `sendToTerminal` 注入旧摘要次数为 `0`；④ 并发满连续冷却与换代卡在 `stop_completed = 0` 两类等待各自超过 `maxRetries + 5` 轮期间 `action_failed` 事件数均为 `0`，虚拟时钟跨过 `concurrency_wait_warn_ms` 后各自落库恰好 `1` 条供看板展示的 `concurrency_wait_prolonged` 告警（不直跳 `stopped_for_owner`），名额释放或旧实例停妥后 `drain()` 自动起成 `1` 个实例，若持续不释放直至跨过卡死超时阈值则按 ADR 0009 第 7 步进入重起与诊断阶梯；⑤ 只装一家可用 AI 且查人角色与被查角色配成同家不同模型时，起角色成功、落 `single_provider_fallback` 告警且 `permanent_failure` 次数为 `0`；装了两家可用 AI 却配成同家（或只装一家却配成同一模型）时，判 `permanent_failure` 迁入 `stopped_for_owner`。
3. **内核新能力 B（拆为 3a / 3b / 3c 三张小单）：**
   - **3a. 规则引擎轨道显式隔离、共享计数组、声明式规则效果与顺带推工作组层**
     - 范围：`work_group`/`sub_task` 层 `HubTransitionRule` 必填 `tracks`（主干 `DEFAULT_HUB_RULES` 中既有工作组与小工单规则显式标 `tracks: ["full"]`），`validateHubRuleTable` 增加「同一轨道内同 `(layer, triggerEvent, fromState)` 至多一条规则改状态」校验；支持 `counterGroup`（含到上限转指定状态）、声明式 `effects`（换代、闹钟、设动作、放锁晋升）、`sub_task` 层 `alsoTransitionWorkGroupTo`，以及 `HubService` 传入 `processor/` 的登记式 `onRuleAppliedInTx` 同步钩子（若改边界白名单则挂 `check-adjustment`）。
     - 依赖：单 1（可与单 2、3b 并行）。
     - 验收：① 主干既有 `DEFAULT_HUB_RULES` 标上 `tracks: ["full"]` 后通过 `validateHubRuleTable`，既有完整工作组 18 处反例种子与随机模拟行为逐项不变；同一轨道同 `(layer, triggerEvent, fromState)` 配两条改状态规则时 `validateHubRuleTable` 必报错；② 同时加载 `DEFAULT_HUB_RULES`（`full`）与 `fast_track` 夹具规则（含 3 条共享 `counterGroup.maxTriggers = 1` 且声明 `alsoTransitionWorkGroupTo` 与 `effects` 的规则），向 `fast_track` 工作组投放全部触发事件时命中规则 `100%` 带 `fast_track`（命中 `full` 规则次数为 `0`）；Tarjan 环检查在有 `counterGroup` 时放行、删掉时必报错；前 1 次命中进返工态、第 2 次转上限目标态且 `halted` 计数为 `0`；任意事务提交点注入崩溃恢复后，`sub_task` 状态、`work_group` 状态、闹钟、范围锁与 `onRuleAppliedInTx` 业务行零撕裂，同事件收件箱消息数 `<= 1` 且与影子模型 `100%` 一致。
   - **3b. `headSha` 唯一写入源、已知事实按提交哈希分格与禁重放标记**
     - 范围：收紧 `syncSubTaskRefInTx` 仅许合法态下的 `worker_completed` 写 `headSha`/`prNumber`；`hub_known_facts` 主键改为 `(scope_key, fact_category, commit_sha)` 并在校验与进入状态自动重放时强制匹配 `sub_task.headSha`；支持 `recordAsKnownFact: false`。
     - 依赖：单 1（可与单 2、3a 并行）。
     - 验收：① 随机乱序交错投放 50 组带 `sha_A`/`sha_B` 的 `worker_completed`、`ci_passed`、`ci_failed`、`pr_merged` 事件，`sub_task.headSha` 恒等于最后一次合法 `worker_completed` 的 SHA，乱序旧 SHA 的 CI 事件改写 `headSha` 或覆写新 SHA 已知事实的次数为 `0`；② `ci_passed(sha_B)` 先于 `worker_completed(sha_B)` 到达时，在 `worker_completed(sha_B)` 落库同一事务后子任务立即推进到 `ci_passed` 目标态；③ 标记 `recordAsKnownFact: false` 的事件在 `hub_known_facts` 中行数为 `0`，状态往返一轮进入新 SHA 后自动重放次数为 `0`。
   - **3c. 快车道新状态与事件契约登记、重连层级路由及 `INV6` 终态告警判定**
     - 范围：`packages/contract` 与中英双语词典条目补齐 `awaiting_owner_merge_approval`、`merging`、`escalated`/`escalated_to_full_track`、`stopped_for_owner` 状态，并在 `HUB_TRIGGER_EVENTS` 登记快车道新事件（`merge_gate_passed_awaiting_owner`、`merge_gate_auto_approved`、`merge_gate_blocked`、`merge_gate_conflict_rework`、`owner_merge_approved`、`owner_merge_rejected`、`merge_failed`、`external_unverified_merge`、`token_budget_exceeded`；看板界面展示留归 #115）；进入非熔断终态同事务退役全组角色、清收件箱、放范围锁晋升下一组；`resolveGitHubItemLayer` 按轨道将快车道 `merging` 路由到 `sub_task` 层；更新 `hub-sim-drop-check.ts` 的 `INV6` 认领「进入非熔断终态且有持久化告警」。
     - 依赖：单 3a、单 3b。
     - 验收：① `packages/contract` 快照与中英双语词典校验全绿；② 用内核夹具规则触发闹钟直接迁入 `stopped_for_owner` 并写告警后，`checkLivenessInvariants`（含 `INV3` 与 `INV6`）违规数为 `0`，若删掉告警写入则 `INV6` 必报错，若不经熔断器把状态写成 `halted` 则 `INV3` 必报错；③ 进入 `escalated` 或 `stopped_for_owner` 同一事务后，该组 `scope_locks` 残留行数为 `0`、组内 `pending`/`parked` 收件箱行数为 `0`、排队中的重叠范围工作组同事务获锁并收到 `1` 条 `scope_lock_acquired`。
4. **外围适配与后台记账（拆为 4a / 4b / 4c 三张独立小单，均可与单 1 同时开工）：**
   - **4a. 前台 `pushCode` 逐提交登记与窄合入能力口**
     - 范围：`frontGate.pushCode` 把 `prepared.commits` 全部提交 SHA 及 noreply 核验结果写入 `front_gate_pushed_commits`；在 `adapters/front-gate/` 新增仅供组合根注入的 `FrontGateMergePort`（封装 `PUT /pulls/{pr}/merge`，固定 `rebase` + `expectedHeadSha`，不挂 `front-gate-route.ts`；若改 `tools/hub-boundary/` 白名单则挂 `check-adjustment`）。
     - 依赖：无（与第 6 段前台模块对齐，立即开工）。
     - 验收：① 一次推送含 3 个连续提交的 bundle 后，`front_gate_pushed_commits` 新增恰好 `3` 行且每行 SHA 与 noreply 标记精确对应；② 角色凭证调用前台全部公开路由均无法触达 `FrontGateMergePort`，业务层直接 import `adapters/front-gate/` 非类型文件时 `dependency-cruiser` 必报错。
   - **4b. GitHub 合入门只读取证适配与封存预检纯模块**
     - 范围：实现封存测试路径/3 文件上限预检与按 `expectedCommitSha` 的只读取证判定（Git 树与 blob 算 SHA-256、全分页拉 `compare`/`commits`/`files`/`check-runs`/`actions/runs` 并校验 `total_count` 与前后 `pulls/{pr}.head.sha` 一致、核对 `guard` + `pull_request` 事件触发的 `check` + `gitleaks` 全绿且零未完成检查、核对逐提交前台放行表；同步在 ADR 0012 第 45 行补注一句说明，若碰受保护文档规则按规矩走）。
     - 依赖：单 4a 的 `front_gate_pushed_commits` 只读查询口（接口定好即可并行）。
     - 验收：只替底层 `runApi` 构造假响应，以下 8 类输入每类断言必返回对应拒绝码（撤掉任一处守卫对应测试必红）：① 封存测试在 Git 树上被改 1 字节、改 `100755` 模式或被删；② `check-runs` 或 `files` 超过 1 页（如 105 条）且第 2 页含失败检查或越界文件；③ `guard` 缺失/非 `success`，或仅 `push` 触发的 `check` 成功而 `pull_request` 触发的 `check` 缺失/非 `success`；④ 存在任一 `in_progress`/`queued` 检查；⑤ PR 含 2 个提交，仅末个提交在 `front_gate_pushed_commits` 中、首个提交不在；⑥ 取证前后二次读 `pulls/{pr}` 发现 `head.sha` 漂移；⑦ 封存测试路径与 `allowedPaths` 合并去重超 3 个文件或命中受保护路径；⑧ 全程 `0` 次在交办人侧工作目录执行 git/测试子进程。
   - **4c. 后台单任务记账读取器与单任务落库接口（跨任务汇总查询与统计页归 #115）**
     - 范围：`(work_group_id, role_instance_id)` 游标表、`readTranscriptDelta` 2 MiB 按末个 `\n` 分块解析累加 token 与去重消息 ID、`transcript_unreadable_count` 与 `usage_incomplete` 落库、交办人介入/用时/打回轮数/合入后问题登记，以及按 `workGroupId` 读取单条任务账目的接口。
     - 依赖：无（立即开工）。
     - 验收：① 构造大于 `4.5 MiB` 且 2 MiB 边界恰好切在一行 JSON 中间的对话文件，连续增量读取后解析错误数为 `0`、累计 token 精确等于全文件逐行总和；② 先写入无 `\n` 的半行再补齐后半行，半行阶段 `byte_offset` 不越过上一个 `\n`，补齐后只计 `1` 次且不丢；③ 同槽位换代第 2 个 `role_instance_id` 从偏移 `0` 独立累计，不覆盖第 1 个实例账目；④ 对话文件不存在时 `transcript_unreadable_count` 递增且 `usage_incomplete === true`（绝不返回 `usageIncomplete: false, tokens: 0`）；⑤ 按 `workGroupId` 调用单任务记账接口精确返回累计 token、介入次数、用时、打回轮数、合入后问题数与不可读标记，且库表与 `hub_events` 中零处包含对话原文。
5. **快车道重写收口（拆为 5a / 5b 两张单，完成工单 #112）：**
   - **5a. 快车道规则表、执行器动作、交办人同意合入接口与超预算直停/卡死三阶接线**
     - 范围：在 `service/hub/` 功能子目录下装配快车道完整规则表、`poll_ci`/`inspect_for_merge`/`execute_rebase_merge`（五类完全分类出口）、**交办人专用的合入决定接口（强制携带 `expectedCommitSha` 并发 `owner_merge_approved` / `owner_merge_rejected`）**（从 `packages/contract` 自动生成对应 `orca` 命令子命令，看板上的同意按钮归 #115）、**`[hub]` 里的 `auto_merge_enabled` 配置项（照决定第 40 条三层配置，不另做接口）**、快车道外部未授权合入停机、先撤凭证停机再做末次 token 同步，以及 token 超 `budget_limit_tokens` 直接进 `stopped_for_owner`（单一上限字段，无按阶预算余量）与疑似卡死第 7 步三阶恢复。
     - 依赖：单 2、3a、3b、3c、4a、4b、4c。
     - 验收：① `merging` 下分别注入「已合入且 SHA 匹配」「已合入但 SHA 不匹配」「409 冲突或批准后推新提交」「5xx 连续超过 `max_merge_transient_retries`」「分支保护 405 拒绝 / PR 已关闭 / 403 权限不足」五类响应，100% 落在对应终态或返工态，滞留 `merging` 数为 `0` 且终态 `scope_locks` 残留数为 `0`；② 被杀重启且 PR 已在杀前合入时，`execute_rebase_merge` 先命中 `pr.merged === true` 发 `pr_merged`，重跑 `compare` 与二次 `PUT /merge` 次数均为 `0`；③ `auto_merge_enabled = false` 时未经 `owner_merge_approved` 触发 `PUT /merge` 的次数为 `0`，且交办人同意合入接口在角色凭证调用、`expectedCommitSha !== sub_task.headSha` 或子任务非 `awaiting_owner_merge_approval` 时 `100%` 拒绝；④ 超预算停角色时，`revokeCredentialsForAgent` 与 `interruptTerminal` 调用必先于末次文件读取发生，失控角色在文件读取重试期间额外获权调用 `orca` 的成功次数为 `0`；⑤ 累计 token 超过 `budget_limit_tokens` 时单步直接迁入 `stopped_for_owner` 并放锁退役（重起工人与起诊断次数均为 `0`），而卡死闹钟触发后严格按第 1 阶换代重起工人 → 第 2 阶起异家诊断 → 第 3 阶 `stopped_for_owner` 逐阶推进。
   - **5b. 实时组装、全连接确定性崩溃模拟、破坏自检与独立私有练习仓库真跑**
     - 范围：`assembleFastLane` 接入真实 `onAgentLifecycleChange`、`fetchGitHubSnapshot` 与事实探针；接入全连接 `SharedTxCrashTracker` 跑随机故障加每提交点崩溃注入模拟（固定随机种子集与单次运行耗时上限）及真实层破坏自检；在交办人的 GitHub 组织下单独创建一个跟 `orca-board` 分开的私有练习仓库（免费版，私有仓库没有分支保护，必需检查由合入门自己核；具体位置放本机配置、不写进仓库；每次验收前用脚本重置生成、不放任何真数据），并执行端到端真跑验收。
     - 依赖：单 5a。
     - 验收：① 固定 `100` 个随机种子叠加全提交点逐点杀进程恢复后，故障清除并跑完退避时钟，每个快车道工作组 100% 收敛在 `disbanded`（已合入）、`escalated`、`stopped_for_owner` 或 `awaiting_owner_merge_approval` 四态之一，`hub-sim-liveness.ts` 全部不变式与 `FL-INV1`..`FL-INV6` 违规数均为 `0`，整套模拟在 CI 内耗时 `<= 60s`；② 穿透真实合入门适配、真实角色运行时与真实处理器的破坏自检中，逐一注释掉「Git 树测试哈希核对」「`guard` 与 `pull_request` `check` 必绿核对」「逐提交前台记录核对」「`expectedCommitSha` 同提交比较」「`auto_merge_enabled` 开关守卫」「第二轮验收 `fresh_generation` 换代」六处守卫中的任一处，测试套件必红；③ 在本单于交办人的 GitHub 组织下新建的独立私有练习仓库（验收前脚本重置、零真数据）上真跑通过「正常快车道经 `orca` 命令工具调交办人同意合入接口（看板按钮归 #115）完成一键点头并 rebase 合入」「工人偷改封存验收测试被拦」「打回超 1 次自动升 `escalated`」「制造卡死触发第 7 步重起及制造超预算直接进 `stopped_for_owner`」实测（decisions 第 45、58、59 条，ADR 0020）。

## 挑毛病的处理

（2026-12-09 已被取代：本节涉及中枢记账、超预算与快车道自动合入开关，已不再做，见 decisions 第 69 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

对照独立审查（`critique.md`）的 10 条意见与 9 项必改清单：第 1、2、3、4、5、6、7 条以及瘦身砍掉「起角色意图表 + 孤儿认领」「通用双层引擎」「三比例恢复配置表」「第 4 张单 `ORCA_CI_EVIDENCE_V1`」和重拆单量化验收均已全盘采纳并改入正文。以下 4 处细节未照原建议照搬，列出查过的代码与决策依据：

1. **对话文件定位时机（第 8 条后半句「起好角色时就定位对话文件记下路径和 inode」）**：同意「先撤凭证停终端、再按记下的路径做最后一次同步，绝不为读文件重试拖住失控角色」并已照改；但核对主干 `apps/server/src/adapters/session-locator.ts:97-181`，Claude Code 靠子进程启动后写出的 `<claudeHomeDir>/sessions/<pid>.json` 定位，agy 靠扫描存活子进程打开的 `<dataDir>/presence/<sessionId>.lock` 文件描述符定位。`spawnRole` 刚调完 `runTerminal` 返回的那一刻，外壳才刚拉起，AI 进程往往还没建好 `.json`/`.lock` 和磁盘上的 `.jsonl` 文件（此时既定位不到路径，文件也还没有 `inode`）。因此正文定为：角色首次进入 `working` 或完成首轮时主动定位并落库 `file_path` 与 `inode`；若在首轮半途就要停机且 `file_path` 仍为空，则在 `revokeCredentialsForAgent` 之后、`interruptTerminal` 之前趁进程树还活着做**最多 1 次无重试**的快速定位，随即立刻打断终端（零重试拖延），停稳后再读文件；若进程连文件都还没建就被杀，则走 `transcript_unreadable_count` 与 `usage_incomplete = 1` 显式留痕。
2. **超预算是否直接停下找交办人（第 9 条第 3 点）**：审查建议超预算跳过重起与诊断直接停下；起草阶段因涉及改写 ADR 0009 第 7 步，先报请交办人拍板。交办人 2026-12-07 晚拍板定下快车道超预算直接停下，2026-12-08 早确认扩到所有工作组（快车道和完整工作组），卡死与打回两次还不过照旧走三阶（同步改写 ADR 0009 第 7 步）；据此，本 ADR 的做法同步去掉按阶 `+20%` 预算余量、只留单一上限字段 `budget_limit_tokens`，快车道直接迁入 `stopped_for_owner`。
3. **保留自动合入开关与 `merge_gate_auto_approved` 单条规则（第 9 条第 4 点）**：不同意在本轮删掉自动合入开关路径。查 `docs/decisions.md` 第 56 条③（「合入先要交办人点头：检查全过以后推给交办人一键同意，跑一段看准不准再改回第 22 条的自动合入（一个开关）」）：这个开关是对接提议、交办人同意的第 56 条③里的一部分（2026-12-08 交办人又确认了一次「先点头再合」）。本 ADR 把它放在 #112 交付，好让跑顺一批活以后只改配置就能切回第 22 条。在统一汇入 `merging` 后，开着开关与关着开关跑的是完全同一套 `inspect_for_merge` 和 `execute_rebase_merge`，只多一条受 `auto_merge_enabled === true && sub_task.headSha === commitSha` 双重守卫的 `awaiting_merge -> merging` 规则行（约 15 行代码），默认严格关闭且由单 5a/5b 的破坏自检锁死「开关关闭时零自动合入」，保留成本极低。
4. **记账拆单不混入看板统计页及跨任务汇总查询接口（第 10 条建议 `5c` 与复查第 4 节）**：同意把后台记账读取器拆成可与单 1 并行的独立小单（现单 `4c`），但排除了「统计页」看板界面，并采纳复查第 4 节把仅供统计页消费的跨任务按轨道/结局筛选与汇总查询接口一并挪归工单 #115（由 #115 按统计页实际筛选维度定接口并在 SQL `WHERE` 层下推全量汇总），单 `4c` 只保留单任务记账落库、合入后问题登记与按 `workGroupId` 读单条账目的最小接口。
