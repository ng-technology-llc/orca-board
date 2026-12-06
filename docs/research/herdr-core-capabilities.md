# herdr-core 能给 orca-board 提供什么

> 第 7 号工单的调研。只查事实、摆取舍，不推荐功能、不定方案。

- 调研日期：2026-12-06
- 对照版本：本机 `hc 0.1.23`；上游 [herdrdev/herdr-core](https://github.com/herdrdev/herdr-core) 的 tag `v0.1.23`，提交 `d21484342a1431b018f41e753b328ad049983649`（2026-12-01 发布）。
- 上游 master 当天是 `f3add5ce398b95eaf4fc84f7413bf8faa14a26dd`，比 0.1.23 多 10 个提交。正文以 0.1.23 为准，master 不一样的地方标「master 才有」。
- 本机 `hc schema` 的输出和 tag 里的 `schema/hc.openrpc.json` 逐字相同，所以下文说的接口就是本机这台核心的接口。
- 出处写法：链接都指向上游仓库固定提交的具体行。「本机实测」指在本机 `hc 0.1.23` 上起临时终端 `rc-test` 做的试验（做完已结束并删除）；贴出来的输出只留结构，具体值换成了示例值。

## 总结

herdr-core 是一个常驻后台的程序（下称「核心」），只管把程序跑在终端里、让终端没人看也一直活着，自己不画任何界面；它的全部本事都通过本机的一个 socket（本机进程之间的连接点）对外，说 JSON-RPC（一种一问一答、全用 JSON 的通用格式），`hc` 命令行只是「一条命令调一次这个接口」。后台接它有三条路：每次起一个 `hc` 进程、直接连 socket、或者用 `hc connect`（可以经 ssh 连到别的机器上的核心），三条路说的是同一套接口。实时事件有序号和心跳，但没有「从第几条接着推」，断线或者来不及读，都要重新拿一份全量快照。终端画面能接进网页：核心给「当前屏幕 + 之后的原始输出字节」，输入和改大小走同一条通道，但只能在一种「分帧」连接模式里用，而且核心不提供浏览器能直接连的接口，要后台转一手。AI 的状态（`idle`、`working`、`done`、`blocked`、`error`）完全靠 AI 程序自己用 OSC 7501 这种终端控制序列报上来，核心不看屏幕、不认 AI 品牌，不报的程序就没有状态；本机实测从程序写出到事件送到，大约 0–1 毫秒。

## 先认识几个词

- **核心（core）**：每个「会话」一个常驻进程，管所有终端的记录、屏幕内容和事件。一台机器默认只有一个会话。
- **holder**：真正持有终端、当程序父进程的另一个进程。核心重启或升级时，程序不停。出处：[holder.rs#L1-L4](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/holder.rs#L1-L4)
- **查看端（viewer）**：连上某个终端、实时看它输出的客户端。`hc attach` 是一个；将来看板里的网页终端也会是一个。
- **OSC 7501**：程序往自己终端输出里写的一段看不见的控制序列，用来说「我在干活 / 干完了 / 等人」。
- **地址**：核心给每个终端的编号，形如 `t7`；别的机器上的终端写成 `box/t7`。

---

## 一、后台怎么接它

**结论**：三条路说的都是同一套 JSON-RPC 接口。命令行最省事、每次一个进程但很便宜；直接连 socket 不用起进程，还能用「分帧模式」做并发调用和终端画面；`hc connect` 是把同一协议搬到标准输入输出上，主要用来经 ssh 连远端。没有任何密码或权限检查，谁能连上 socket 谁就能控制全部终端。接口标着「预览版」，但有「只增不减」的自动检查。

### 基本结构

- 每个会话一个核心进程，只监听本机 Unix socket（Windows 上是命名管道），**不开 TCP 端口**。出处：[docs/security.md#L20-L31](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/security.md#L20-L31)
- 只有一套接口，命令行「一条命令调一次」，接口说明由同一张方法表生成。出处：上游 [AGENTS.md#L38-L41](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/AGENTS.md#L38-L41)；命令和方法的对照表 [cli.rs#L820-L862](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/cli.rs#L820-L862)
- 一共 36 个方法，分几类：终端（起、列、查、杀、删、读、看、发字、按键、打断、等、传文件、标签、保活）、无终端执行（`machine.exec`、`file.read/write/edit`）、多机器（`machine.*`）、文档存储（`doc.get/set`）、事件（`events.subscribe`）、核心自身（`hello`、`server.*`、`rpc.discover`）。出处：方法表 [api.rs#L69-L177](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L69-L177)；本机 `hc 0.1.23` 的 `hc schema` 输出

### 路 A：每次起一个 `hc` 进程，加 `--json`

- **每次一个新进程**：连 socket、调一个方法、退出。本机实测（各跑 20 次）：`hc ls --json` 中位数约 1.1 毫秒，`hc get` 约 0.6 毫秒。
- **输出格式**：输出被管道接走时默认就是 JSON；`run`、`exec`、`read`、`file read` 例外，默认是文本，加 `--json` 才是 JSON。出处：[SKILL.md#L13](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/SKILL.md#L13)
- **`ls` 和 `run` 的 JSON 是删减版**：只留 `address`、`name`、`template`、`parent`、`state`、`turn`、`exit_code`、`signal`、`reason`、`cwd`，外加状态单词 `status`、程序名 `agent`、位置 `where`；完整记录要用 `hc get`。出处：[cli/output.rs#L146-L160](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/cli/output.rs#L146-L160)、[cli.rs#L429-L452](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/cli.rs#L429-L452)；本机 `hc ls --json` 输出也只有这些字段
- **出错**：错误写在 stderr，形如 `{error: {kind, message, hint}}`；退出码有 3 `not_found`、7 `needs_target`、9 `blocked`、10 `status_mismatch`、11 `finished`。出处：[SKILL.md#L376-L377](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/SKILL.md#L376-L377)
- **长连接只有一个**：`hc events --json` 是常驻进程，先打一行快照，再一行一条原样转出核心的通知；核心一断，它就退出。出处：[cli.rs#L682-L716](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/cli.rs#L682-L716)
- `hc attach` 是给真终端窗口用的（Ctrl+\ 脱离），接不了网页。
- **两个副作用**：
  - 核心没在跑时，命令行会自动把它启动起来，新核心的环境变量规则见上游 README。出处：[client.rs#L77-L79](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/client.rs#L77-L79)、[README.md#L26-L32](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/README.md#L26-L32)
  - 在某个终端里面执行 `hc run`，新终端默认挂成那个终端的「子终端」，父终端结束时它也跟着结束（除非 `--no-parent` 或 `--outlive-parent`）。走接口不传 `caller` 就没有父终端。出处：[api/run.rs#L115-L124](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/run.rs#L115-L124)、[cli.rs#L677-L679](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/cli.rs#L677-L679)、[README.md#L127-L131](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/README.md#L127-L131)
- 推测：命令行删减过的 JSON 不受下面说的「只增不减」检查保护，那个检查只比对接口说明文件（见「版本和兼容」）。

### 路 B：直接连 socket

- **普通模式**：连上就是普通模式，一行一条 JSON-RPC 2.0，任何语言都能写。出处：[schema/README.md#L21-L40](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L21-L40)
- **普通模式一次只处理一条**：一条连接上，上一条请求答完才读下一条。所以 `terminal.wait` 这种会等很久（默认最长 180 秒）的调用会占住整条连接。出处：[server.rs#L178-L247](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/server.rs#L178-L247)
- **订阅了事件，普通连接就只剩通知**：在普通模式里调 `events.subscribe` 以后，这条连接不能再发请求。出处：[server.rs#L240-L243](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/server.rs#L240-L243)、[schema/README.md#L117-L119](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L117-L119)
- **分帧模式**：发 `hello {"framed": true}`，收到回复后这条连接改成「帧」：每帧 9 字节头（通道号 4 字节、类型 1 字节、长度 4 字节，都是小端），后面跟内容，单帧最多 16 MiB。通道 0 走 JSON-RPC，**多个调用并行处理**；别的通道是终端画面流或事件流。`terminal.attach`（看终端画面）和分块传文件只能在分帧模式用。出处：[schema/README.md#L42-L62](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L42-L62)、[wire.rs#L1-L31](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/wire.rs#L1-L31)、[server.rs#L366-L420](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/server.rs#L366-L420)
- 分帧模式能用 `$/cancelRequest` 取消正在跑的 `machine.exec`、`terminal.put`、`terminal.send`。出处：[server.rs#L386-L391](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/server.rs#L386-L391)
- **鉴权**：没有 API 密码，也不检查每个客户端的权限；只靠 socket 所在目录的权限（0700，只有本账号能进）。同一个系统账号下的任何程序都在信任范围内。上游明说：不要把 socket 或原始接口转给你不愿给 shell 权限的人。出处：[docs/security.md#L20-L31](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/security.md#L20-L31)
- **会话不是安全边界**：`HC_SESSION` 能另起一套核心和终端，但同账号的进程照样能选它。出处：[docs/security.md#L42-L43](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/security.md#L42-L43)
- **核心对慢客户端的处理**：分帧连接积压的回复超过 64 MiB 就断开；普通模式的事件订阅者 30 秒写不进去就断开。出处：[wire.rs#L29-L30](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/wire.rs#L29-L30)、[server.rs#L295-L328](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/server.rs#L295-L328)
- 直接连 socket **不会**自动启动核心（自动启动是命令行做的事，见路 A）。
- 本机实测：用一个小脚本直接连 socket，`hello` → 切分帧 → `terminal.attach` → 收画面、发输入、改大小，全部走通（细节见第三节）。

### 路 C：`hc connect`

- 把同一套协议原样搬到标准输入输出上，普通模式和分帧模式都行；`ssh 某机器 hc connect` 就等于连上了那台机器的核心。每条连接对应一个 `hc connect` 子进程。出处：[schema/README.md#L23-L26](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L23-L26)、[cli.rs#L721-L758](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/cli.rs#L721-L758)
- 它和命令行一样，核心没在跑时会把核心拉起来。出处：[platform/mod.rs#L247-L254](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/platform/mod.rs#L247-L254)
- 本机实测：往 `hc connect` 里写几行 JSON-RPC，按顺序拿到回复；查不存在的终端得到 `{"code":-32000,"data":{"kind":"not_found","hint":"..."},"message":"..."}`。

### `hc schema`：接口说明

- 输出一份 OpenRPC 文档（一种描述 JSON-RPC 接口的标准格式），里面每个方法的参数、结果、错误都用 JSON Schema（描述 JSON 长什么样的标准格式）写明；从源码类型自动生成，过期会让测试失败；`rpc.discover` 方法返回同样内容。本机：36 个方法、39 个类型定义，`info.version` 是 `0.1.23`。出处：[schema/README.md#L1-L10](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L1-L10)；本机 `hc 0.1.23` 的 `hc schema` 输出
- **它不覆盖的**：分帧格式、终端画面流、事件通知（`event`、`heartbeat`、`missed` 的形状，以及每种事件的 `data`）。这些只在 `schema/README.md` 里用文字和表格写。本机 `hc schema` 输出里确实没有 `heartbeat`、`missed`。出处：[schema/README.md#L9-L10](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L9-L10)
- 推测：可以用现成的「JSON Schema 转 TypeScript」工具从它生成后台的类型定义；没实测。

### 能不能跨机器

- 核心不开网络端口，跨机器有两种方式：
  1. **让本机核心去连远端**：`hc machine add`（走 ssh，或用 `--via` 换成任意能原样传字节的命令）。远端的终端并进本机的列表和事件流，地址写成 `box/t3`；看画面、发字、读、等都能经本机核心转过去。远端的程序、历史、文件留在远端。出处：[docs/machines.md#L113-L124](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/machines.md#L113-L124)、[schema/README.md#L144-L148](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L144-L148)
  2. **后台自己 `ssh 机器 hc connect`**，直接和远端核心说话。
- 加密和登录全交给 SSH（或 `--via` 那条命令），核心自己不加密、不认证。出处：[docs/security.md#L49-L51](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/security.md#L49-L51)
- 远端断线后核心自动重连；ssh 认证失败时显示 `needs_login`，按 2 分钟、5 分钟、之后每 10 分钟重试。出处：[docs/machines.md#L165-L166](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/machines.md#L165-L166)
- master 才有：一个叫「Home」的新机制，用 iroh/QUIC 网络在多台机器间建立成员关系，多了 `home.status`、`home.leave`、`home.block` 三个方法；命令行帮助里把它藏起来了，提交说明写的是「未发布」。出处：[master 的 home/service.rs#L30](https://github.com/herdrdev/herdr-core/blob/f3add5ce398b95eaf4fc84f7413bf8faa14a26dd/crates/herdr-core/src/home/service.rs#L30)、[master 的 api.rs#L88-L96](https://github.com/herdrdev/herdr-core/blob/f3add5ce398b95eaf4fc84f7413bf8faa14a26dd/crates/herdr-core/src/api.rs#L88-L96)；master 提交 `f3add5c` 的说明「omit unreleased home commands from help and docs」

### 版本和兼容

- 接口状态写的是「preview（协议第 1 代，版本 0.x）」。出处：[schema/README.md#L12](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L12)
- **「接口只增不减」有自动检查**：仓库里存一份上次发布的接口说明 `released.openrpc.json`，测试会拦下任何会让旧客户端出错的改动：删方法、删参数或结果字段、新增必填输入、输入接受的范围变窄、回答里出现新类型的值或丢了类型。真要破坏，得另开一代协议。出处：[schema/README.md#L14-L19](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L14-L19)、[tests/compat.rs#L1-L3](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/tests/compat.rs#L1-L3)
- 上游规矩：改已写进文档的行为需要维护者同意。出处：上游 [AGENTS.md#L53-L54](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/AGENTS.md#L53-L54)
- `hello` 可以带上自己说的协议代数；对不上返回 `unsupported_generation`（本机实测：发 `generation: 2` 得到 `"this core speaks generation 1"`）。回复里的 `features` 用来协商可选能力，0.1.23 是：`framed`、`attach`、`events`、`status`、`shell`、`resize_notifications`、`automatic_input`、`restart_environment`、`put_chunks`。出处：[api.rs#L16-L27](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L16-L27)、[api.rs#L194-L214](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L194-L214)
- `hc update` 换版本时终端不停；默认不许降级、不许跨代，要 `--force`。出处：本机 `hc 0.1.23` 的 `hc update --help`；[docs/commands.md 的 hc update 一节](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/commands.md)
- 发布节奏：0.1.20 到 0.1.23 之间相隔大约三周（11-10、11-12、11-22、12-01）。出处：[CHANGELOG.md](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/CHANGELOG.md)

### 对 orca-board 的取舍

| 路 | 好处 | 代价 | 限制 |
|---|---|---|---|
| A 命令行 + `--json` | 最省事；每次一个进程但实测约 1 毫秒；交办人能在终端里照着同样的命令复现；错误有稳定的退出码 | 后台要管子进程；`ls`/`run` 的 JSON 是删减版，要完整信息得再 `get` | 看不了终端画面；事件要靠一个常驻的 `hc events` 进程；会自动拉起核心；在终端里调用时新终端默认成为子终端 |
| B 直接连 socket | 不起进程；分帧模式能并发调用、能看终端画面、能取消调用；直接拿到接口原样结果 | 要自己写分帧编解码和额度回执（见第三节）；普通模式一次只处理一条，订阅后连接只剩通知，往往要开多条连接 | 只能本机；不自动拉起核心；`hc schema` 不描述分帧和事件格式，只能照文字说明写 |
| C `hc connect` | 和 B 一样的协议，但能经 ssh 连远端核心；不用知道 socket 路径 | 每条连接一个子进程；远端要另管 ssh 登录 | 鉴权和加密全靠 ssh；会自动拉起核心 |
| 共同 | 一套接口、有只增不减的自动检查 | 版本仍标 preview | 没有任何鉴权：谁能连上谁能控制全部终端，任何对外暴露（比如网页）的守门都得 orca-board 自己做 |

---

## 二、实时事件

**结论**：`events.subscribe` 先回一份快照（当前符合条件的终端 + 一个序号 `seq`），然后按顺序推 13 种变化；每 15 秒一次心跳。没有游标、没有重放：断线重连、或者读得太慢被判「跟不上」，都只能拿一份新的全量快照再接着收。程序的输出内容本身不是事件。

### 怎么订阅

- 可以按 `terminal`（某一个终端）、`children_of`（某终端的子终端）、`labels`（标签，全部满足）、`docs`（文档名，可前缀匹配）过滤。出处：[api/types.rs#L445-L475](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/types.rs#L445-L475)
- 快照和登记订阅在同一把锁里完成，中间不会漏事件。出处：[api.rs#L580-L614](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L580-L614)
- 普通模式：订阅后这条连接只收通知。分帧模式：单独给一个通道，**要像画面流一样回额度**，否则积压超过 4 MiB 会被判跟不上。出处：[api/types.rs#L465-L475](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/types.rs#L465-L475)、[wire.rs#L285-L297](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/wire.rs#L285-L297)
- 通知长这样（JSON-RPC 不带 `id` 的消息）：

```json
{"jsonrpc":"2.0","method":"event","params":{"seq":42,"type":"status","terminal":"t7","data":{"...":"..."}}}
{"jsonrpc":"2.0","method":"heartbeat","params":{"seq":42}}
{"jsonrpc":"2.0","method":"missed","params":{"seq":57,"terminals":["..."]}}
```

出处：[schema/README.md#L115-L125](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L115-L125)

### 推哪些变化、每种带什么

| 类型 | `data` 里有什么 | 什么时候来 |
|---|---|---|
| `created` | 整条终端记录 | 新终端；远端重连后有变化的终端也以它重发 |
| `restarted` | 整条终端记录 | 「保活」终端丢了程序后换上新 shell，需要重新看画面 |
| `lost` | `reason`、`exit_code`、`signal`、`finished_ms: null` | 保活终端的程序丢了，记录仍算活着 |
| `finished` | `reason`、`exit_code`、`signal`、`finished_ms` | 程序结束；紧前面会先来一条把状态清空的 `status` |
| `removed` | `{}` | 记录被删 |
| `keep` | `keep` | 保活开关变了 |
| `status` | `status`（根状态，清空时为 null）、`records`（全部子记录）、`reported`、`status_ms` | 程序报了状态，或核心清了状态（见第四节） |
| `turn` | `turn`（轮次计数）、`state`（这一轮结束在哪个词） | 根状态离开 `working` |
| `title` | `title` | 程序改了终端标题 |
| `labels` | `labels`；新符合过滤条件时还带整条记录 `record` | 标签变了 |
| `size` | `cols`、`rows` | 终端行列变了 |
| `foreground` | `pid`、`name`、`argv`、`cwd`，或 null | 终端里当前运行的进程变了（每 500 毫秒查一次） |
| `doc` | `name`、`version`（不带内容）；远端的还带 `machine` | 文档被写 |

出处：[schema/README.md#L127-L142](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L127-L142)、[schema/README.md#L197-L211](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L197-L211)；源码里发事件的地方：[runtime.rs#L771](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/runtime.rs#L771)、[runtime.rs#L828](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/runtime.rs#L828)、[runtime.rs#L884](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/runtime.rs#L884)、[viewers.rs#L231-L281](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L231-L281)、[viewers.rs#L416](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L416)、[foreground.rs#L207](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/foreground.rs#L207)、[api.rs#L367](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L367)、[api.rs#L387](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L387)、[api/doc.rs#L38](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/doc.rs#L38)

补充：

- 接口说明里 `events.subscribe` 的描述只列了 12 种，漏了 `foreground`；但文字说明的表格里有，源码会发，本机实测也收到了。出处：[api.rs#L156-L158](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L156-L158)
- 整条终端记录的主要字段：地址、名字、标签、启动命令和目录、`state`（`live`/`finished`）、进程号、退出码和原因、行列、标题、状态和子记录、轮次、父终端、模板、当前进程等。出处：[terminals.rs#L13-L144](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/terminals.rs#L13-L144)
- **不是事件的东西**：程序输出的内容（要看得用画面流或 `terminal.read`）；远端机器连线状态的变化（源码和文档里没找到这类事件，推测要轮询 `machine.list`）；已打印行数、父终端看没看过等内部计数。

### 本机实测

做法：起临时终端 `rc-test`，里面跑一个小脚本，按时写 OSC 7501 和标题，并把每次写出的时间记下来；同时用 `timeout 22 hc events --json --label probe=rc` 订阅，给收到的每一行打时间戳。

- 7 次状态上报，每次的 `status` 事件都在写出后 **0–1 毫秒**内收到；`turn` 事件和对应的 `status` 同一毫秒或晚 1 毫秒；改标题的 `title` 事件同样 0 毫秒。
- `foreground` 事件在当前进程变化后大约 40–130 毫秒收到，符合「每 500 毫秒查一次」。
- 订阅后第 15 秒整收到 `heartbeat`；这期间有事件，心跳照发。
- 时间戳经过了 `hc events` 进程和一个 shell 读行循环，真实延迟只会更小。

收到的事件形状（值已换成示例）：

```json
{"jsonrpc":"2.0","method":"event","params":{"seq":101,"terminal":"t7","type":"status","data":{"status":{"app":"rc-probe","state":"blocked","kind":"question","msg":"Proceed?"},"records":{},"reported":true,"status_ms":1700000000000}}}
{"jsonrpc":"2.0","method":"event","params":{"seq":102,"terminal":"t7","type":"turn","data":{"turn":1,"state":"blocked"}}}
```

### 断了怎么续、丢了怎么办

- **序号**：`seq` 每个事件加一、按顺序。但它是整个核心共用的一个计数，**在筛选订阅者之前就加了**，所以带过滤条件的订阅者会看到跳号，跳号不代表丢了。出处：[events.rs#L187-L189](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/events.rs#L187-L189)、[schema/README.md#L175](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L175)
- **心跳**：每 15 秒一条，带当前 `seq`，可以用来判断连接还活着。分帧模式只在这个订阅者没有排队事件时才发；普通模式按固定间隔发，不管有没有事件。出处：[server.rs#L290-L328](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/server.rs#L290-L328)、[server.rs#L330-L349](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/server.rs#L330-L349)
- **跟不上**：普通模式最多排 1024 条；分帧模式积压超过 4 MiB。超了就丢掉积压，改发一条 `missed`，里面是一份新的全量快照；之后 `seq` 不大于快照 `seq` 的事件要丢掉。出处：[events.rs#L13-L14](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/events.rs#L13-L14)、[events.rs#L219-L236](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/events.rs#L219-L236)、[schema/README.md#L176-L179](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L176-L179)
- **没有游标、没有重放**：不能说「从 seq 500 接着给我」。断线后只能重新订阅、拿全量快照、自己比对差异。
- **核心重启序号归零**：`seq` 随核心进程从头算，升级或重启核心之后都要拿新快照。出处：[schema/README.md#L178-L179](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L178-L179)
- **文档不在快照里**：订阅或重连后、收到 `missed` 后、远端机器重连后，要自己重新 `doc.get`；断线期间的文档变化不重放。出处：[schema/README.md#L213-L219](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L213-L219)
- **远端机器**：线路恢复后，期间变了的终端以 `created` 重发（当替换处理），没了的以 `removed` 发；忘掉一台机器会把它的终端都 `removed`。出处：[schema/README.md#L144-L148](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L144-L148)

### 对 orca-board 的取舍

- **用命令行 `hc events --json`**：好处是不用写协议代码，输出就是原样通知；代价是要守着一个常驻子进程，它退出就得重启并重新拿快照；限制是只能普通模式。
- **直接连 socket 订阅**：好处是不起进程、能和其他调用共用一条分帧连接；代价是分帧模式要回额度、普通模式要单开一条连接。
- **共同的代价**：重连只能全量重来。快照的大小和终端数成正比，推测在一个人管一群 AI 的规模下不大，但没实测。
- **共同的限制**：输出内容不推事件，看板上要显示「最近在输出什么」只能接画面流或定时 `terminal.read`；远端机器的连线状态没有事件。

---

## 三、终端画面接到网页

**结论**：能接。`terminal.attach` 在分帧连接上开一条流：先发「首屏」（核心按当前屏幕重新生成的一段终端控制字节），然后是程序的原始输出字节；网页终端（比如 xterm.js 这类在浏览器里模拟终端的库）可以直接吃这些字节。输入就是往同一条流里写原始字节，改大小发一个帧。核心本身不提供 HTTP 或 WebSocket，浏览器连不上它，得由后台转。另外有 `terminal.read` 拿纯文本快照（没有颜色、不实时）。

### 拿到的是什么

- **首屏**：以 CAN 字节（`0x18`，用来打断半截的控制序列）开头，重置各种模式、重画当前屏幕，可选带若干行历史（只限主屏），再补上标题、最新的 OSC 7501 状态、以及 Windows 用的 9001 输入模式开关。出处：[schema/README.md#L64-L71](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L64-L71)、[viewers.rs#L493-L519](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L493-L519)
- **之后**：程序的原始输出，减掉核心已经替程序回答了的终端查询。不是截图，也不是一帧一帧的屏幕快照。核心内部用 libghostty-vt（Ghostty 终端的解析库）维护一份屏幕，用来生成首屏、回答查询和 `read`。出处：[viewers.rs#L147-L236](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L147-L236)
- **结束**：程序退出时核心发 CLOSE 帧，带 `{"reason":"exited","exit_code":0,"signal":null}` 这样的原因。保活终端「丢了」也会关流，要等 `restarted` 事件再重新 attach。已经结束的终端不能 attach（报 `finished`），只能 `read`。出处：[schema/README.md#L110-L113](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L110-L113)、[viewers.rs#L71-L82](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L71-L82)
- 一个终端可以同时有多个查看端。
- 本机实测（直接连 socket，attach 一个 100×30 的查看端）：
  - attach 回复字段：`channel`、`terminal`（整条记录）、`resize_notifications`、`automatic_input`。
  - 首屏 331 字节，开头是 `\x18\x1b[!p\x1b[?2026l...`，结尾是标题序列、`\x1b[?9001l` 和 `\x1b]7501;state=idle:app=rc-probe\x1b\\`。
  - 程序被 Ctrl+C 结束后，先收到一条把状态清空的 `status` 事件，再收到 `finished` 事件，流上收到 CLOSE，内容是 `{"exit_code":null,"finished_ms":...,"reason":"exited","signal":2}`。

### 输入怎么送

- **走画面流（原样字节）**：键盘、粘贴、控制键都写成 DATA 帧，核心原样交给程序。核心不替查看端编码按键，查看端得自己按程序当前的模式编码（xterm.js 这类库本来就会）。出处：[schema/README.md#L70-L74](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L70-L74)
  - 本机实测：写 `hi there\r`，1 毫秒内看到回显；写 `0x03` 等于按 Ctrl+C。
  - 推测：粘贴时，程序打开了「括号粘贴」模式的话，要由查看端给粘贴内容包上 `ESC[200~ … ESC[201~`；这个模式开关在字节流里，xterm.js 会自己处理。
- **终端自动回的话要单独打标**：浏览器里的终端会自动回答某些查询（颜色、图片支持等），这些回答应该用 AUTOMATIC_INPUT 帧（类型 6）发，否则会被当成人在打字，影响「谁决定尺寸」和下面说的「人刚打过字要等一会儿」。核心在 `hello.features` 和 attach 回复里都确认支持时才能用类型 6。出处：[schema/README.md#L75-L85](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L75-L85)
  - 推测：xterm.js 的自动回答和键盘输入从同一个回调出来，不容易分开打标；没实测。
- **不走画面流，用接口方法**：
  - `terminal.send`：粘贴一段文字再按回车。如果有人刚在查看端打过字，要先等 3 秒安静；有没发出去的草稿，最多等 60 秒；状态是 `blocked` 时拒绝（除非 `force`）；可以加 `if` 条件，只在状态正好是 `idle` 或 `working` 时才发。粘贴和回车之间隔 200 毫秒。出处：[input.rs#L473-L549](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L473-L549)、[input.rs#L330-L346](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L330-L346)
  - `terminal.keys`：按名字按键（`enter`、`esc`、`up`、`ctrl+c`、`alt+x`、`f5`、单个字母……），按程序当前的键盘模式编码；同样先等 3 秒安静，但不等草稿；键与键之间隔 30 毫秒。出处：[keys.rs#L1-L71](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/keys.rs#L1-L71)、[input.rs#L581-L596](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L581-L596)
  - `terminal.interrupt`：报过状态的程序发 esc，没报过的发 ctrl+c，然后报告结果：`stopped`、`exited`、`still_working` 或 `unknown`。出处：[api/types.rs#L582-L588](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/types.rs#L582-L588)
  - 这几个方法和人在查看端打字共用一个排队，不会交错。「3 秒安静」只在有人通过查看端打过字时才生效，没人打过字就直接发。出处：[input.rs#L1-L2](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L1-L2)、[input.rs#L102-L109](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L102-L109)
  - 本机实测：对一个交互 bash 终端 `hc send`，约 200 毫秒返回 `{"started":null,"status":null,"turn":0}`（`started` 为 null 是因为这个程序从没报过状态，核心没法判断它开没开始干活）。

### 大小（行列）怎么改

- 查看端 attach 时报自己的行列，之后变了就发 RESIZE 帧。**最近一个「活跃」的打字查看端说了算**：attach、打字、改尺寸、获得焦点都算活跃。`observe`（只看）查看端永远不能打字、不改尺寸。出处：[schema/README.md#L72-L74](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L72-L74)、[viewers.rs#L389-L417](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L389-L417)
- 没有打字查看端时，终端回到「无人尺寸」，默认 200×120，可在配置里用 `headless` 改。出处：[config.rs#L26-L27](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/config.rs#L26-L27)
- 每次尺寸变化都会发 `size` 事件。
- 本机实测：attach 时报 100×30，`size` 事件 1 毫秒内到；发 RESIZE 90×25，`size` 事件 1 毫秒内到；查看端断开后尺寸回到 200×120。
- 0.1.23 里，只有 `observe` 查看端能选 `resize_notifications`：尺寸变了先收 RESIZE 帧，再收一次整屏重画。**打字查看端被别的查看端抢走尺寸时，流里没有任何通知**，只能靠 `size` 事件自己发现。出处：[schema/README.md#L86-L103](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L86-L103)、[viewers.rs#L89](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L89)
- master 才有：新帧 SIZE_CONTROL（类型 7），协商过的查看端都会在字节流的正确位置收到「现在多大、是不是你在主导」的通知；FACTS 帧里可以带 `size` 表达偏好但不抢主导；attach 带 `resumed: true` 可以被动加入。出处：[master 的 schema/README.md#L61](https://github.com/herdrdev/herdr-core/blob/f3add5ce398b95eaf4fc84f7413bf8faa14a26dd/schema/README.md#L61)、[master 的 schema/README.md#L87-L110](https://github.com/herdrdev/herdr-core/blob/f3add5ce398b95eaf4fc84f7413bf8faa14a26dd/schema/README.md#L87-L110)
- 起终端时 `terminal.run` 可以带 `size` 和 `display`（颜色、字符格大小），程序启动前就定好。出处：[api/types.rs#L232-L241](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/types.rs#L232-L241)

### 流量控制

- 每条流起步有 256 KiB 额度；查看端把收到的字节写出去以后要回 CREDIT 帧；落后超过 4 MiB，核心丢掉积压，改发一次整屏重画。一条流卡住不影响通道 0 和别的流。出处：[schema/README.md#L105-L108](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L105-L108)、[wire.rs#L25-L28](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/wire.rs#L25-L28)

### 事后读文本：`terminal.read`

- 返回「当前屏幕 + 指定行数历史」的纯文本（没有颜色），外加 `complete`（是否完整）、`how`（`screen`、`history` 或 `stitched`）、`why`。出处：[api/types.rs#L383-L393](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/types.rs#L383-L393)
- **读全屏程序的历史会动它的画面**：核心会给它发滚动输入、拼出历史、再恢复原来的视图（`stitched`）；程序状态是 `working`、`blocked` 或 `error` 时不滚，只返回当前屏幕，并标 `complete: false`、`why`。出处：[api.rs#L394-L447](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L394-L447)、[SKILL.md#L74-L77](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/SKILL.md#L74-L77)
- 活着的终端默认每个保留 5 MB 历史（配置 `history_mb`）；结束的终端最多读 1000 行。出处：[config.rs#L28-L29](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/config.rs#L28-L29)、[api.rs#L28](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L28)
- 本机实测：`hc read rc-test --json` 返回 `{"text":"...","complete":true,"how":"screen","why":null}`。

### 对 orca-board 的取舍

- **画面流 + 网页终端**：好处是实时、能交互，和在真终端里看到的一样；代价是后台要实现分帧编解码、回额度、通过 WebSocket 一类的通道转给浏览器、断线和「保活重启」后重新 attach；限制是核心没有鉴权，网页那一层的守门全靠 orca-board，多个查看端会互相抢尺寸（0.1.23 里打字查看端被抢时没有流内通知），推测 xterm.js 和核心假定的 Ghostty 终端在少数特性上不一致（比如图片协议），没实测。
- **`observe` 查看端（只看不碰）**：好处是不抢尺寸、不会误输入，适合看板上的缩略视图；代价是终端尺寸和自己的显示区不一致时要自己处理，或者打开 `resize_notifications`。
- **定时 `terminal.read`**：好处是简单、一次一问、不用写分帧；代价是不实时、没颜色；限制是读全屏程序的历史会给它发滚动输入。
- **输入走画面流 vs 走 `send`/`keys`**：画面流是人打字的原样效果；`send`/`keys` 自带「等人打完」「blocked 时拒绝」这些保护，但每次有 3 秒安静期的可能等待。

---

## 四、AI 的状态

**结论**：状态只来自程序自己在输出里写的 OSC 7501 序列。核心不看屏幕文字、不看进程名、不装钩子、不维护 AI 品牌名单，这是上游明文规定的原则。状态词是 `idle`、`working`、`done`、`blocked`、`error` 五个（另有 `clear` 用来删记录）。准不准完全看程序报得对不对；核心自己只在两种情况下动状态：程序结束时清空，以及（Unix 上）根交互 shell 重新成为终端里的当前进程时清空。延迟很小：状态随输出即时处理，没有轮询也没有去抖，本机实测 0–1 毫秒。

### 怎么判出来的

- **上游原则**：状态只来自 OSC 7501，不做屏幕识别、不做 AI 名单、不写某家厂商专用逻辑。出处：上游 [AGENTS.md#L34-L36](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/AGENTS.md#L34-L36)、[README.md#L151-L157](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/README.md#L151-L157)、[schema/README.md#L221-L226](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L221-L226)
- **序列格式**：`ESC ] 7501 ; state=working:app=cargo:progress=40 ESC \`，冒号分隔的 `键=值`。字段：
  - `state`：`idle`、`working`、`done`、`blocked`、`error`，或 `clear`（删掉一条记录及其下级）。
  - `kind`：只在 `blocked` 时有，`permission`（要权限）、`question`（有问题）、`auth`（要登录）。
  - `progress`：0–100，`working` 或 `blocked` 时可带。
  - `id`：不带是「根记录」；带了是子记录，可以分层，如 `build/test`。
  - `app`、`title`、`msg`：程序名、标题、说明（后两个用 base64 编码）。
  - 出处：[status.rs#L12-L29](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/status.rs#L12-L29)、[ghostty-vt/src/lib.rs#L286-L300](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/ghostty-vt/src/lib.rs#L286-L300)、[ghostty-vt/src/lib.rs#L333-L345](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/ghostty-vt/src/lib.rs#L333-L345)
- **长度限制**（解析在 herdr-core 用的 Ghostty 版本里）：整条最多 4096 字节，`msg` 解码后最多 2048 字节，`title` 192 字节，`app` 32 字节，`id` 128 字节、最多 8 层；超限整条丢弃。出处：[Ghostty 的 program_status.zig#L54-L84](https://github.com/ghostty-org/ghostty/blob/1e5cdb865807abc990181efb8ebfa9122955cce2/src/terminal/osc/parsers/program_status.zig#L54-L84)（herdr-core v0.1.23 引用的 Ghostty 提交）
- **核心怎么存**：
  - 根记录放 `status`，子记录放 `records`（最多 256 条，满了删最早的）；`reported` 表示这个程序报没报过；`status_ms` 是状态词最后一次变化的时间。出处：[terminals.rs#L57-L75](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/terminals.rs#L57-L75)、[status.rs#L10](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/status.rs#L10)
  - `turn`（轮次）：根记录**每离开一次** `working` 就加 1，不管原因：干完（`done`）、被打断（`idle`）、要权限（`blocked`）、清空、程序退出都算；子记录不算。出处：[status.rs#L1-L3](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/status.rs#L1-L3)、[status.rs#L98-L127](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/status.rs#L98-L127)、[status.rs#L175-L192](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/status.rs#L175-L192)
  - 处理时机：程序每次有输出，核心解析完马上取出其中的 7501 报告、更新、发事件，没有定时器。出处：[viewers.rs#L180](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L180)、[viewers.rs#L228-L252](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L228-L252)
- **核心自己动状态的两种情况**：
  1. 程序结束：状态和子记录清空。出处：[status.rs#L129-L137](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/status.rs#L129-L137)
  2. Unix 上，终端的根交互 shell（`sh`、`bash`、`zsh`、`fish`、`nu`、`dash`、`ksh`、`tcsh`，且不是 `-c` 跑命令的那种）重新成为当前进程时清空。核心每 500 毫秒查一次每个终端的当前进程。出处：[foreground.rs#L159-L211](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/foreground.rs#L159-L211)
- 本机实测：
  - 在 `rc-test` 里按顺序报 `working` → `blocked`（带 `kind=question`）→ `working`（带 `progress=40`）→ 子记录 `sub` 为 `working` → `done` → 清掉 `sub` → `idle`：每一步都有对应的 `status` 事件；`working`→`blocked` 和 `working`→`done` 各让 `turn` 加 1 并发 `turn` 事件；子记录变化不动 `turn`，也不动 `status_ms`。
  - 在一个交互 bash 终端里报 `working`，接着跑 `sleep 3`；`sleep` 结束、bash 回到当前进程约 127 毫秒后，状态被清成 null，`turn` 加 1。

### 谁会报

- herdr-core 的源码和文档里**没写哪些 AI 会报**。模板文档写明「模板不安装 AI，也不替它配置状态上报」。出处：[docs/templates.md#L3-L4](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/templates.md#L3-L4)
- 本机观察：跑 Claude Code 的终端都带状态，`app` 是 `claude-code`，有的还带子记录。是谁让它报的，herdr-core 源码和文档里没找到；推测是 Claude Code 本身或它装的某个集成。
- 不报状态的程序：`status` 是 null；`terminal.wait` 把它当成一直在干活，直到退出；模板可以写 `ready: quiet`，用「输出静止 800 毫秒」代替「第一次报状态」来判断能不能发第一条任务，但它不会因此有状态。出处：[docs/templates.md#L51](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/templates.md#L51)、[docs/templates.md#L69-L84](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/templates.md#L69-L84)、[api.rs#L114-L116](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L114-L116)、[input.rs#L16-L17](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L16-L17)

### 准不准、已知误判

1. **全看程序报得对不对**。推测：程序卡住了、又没报新状态，会一直停在上一个词；源码和文档里没找到「状态超时自动清除」的逻辑。
2. **根 shell 回来就清**（Unix）：嵌套的 shell 回到当前进程时检测不到；shell 自己报的状态、以及被放到后台的 AI 报的状态都会被清掉；Windows 和 Unix 上的 PowerShell 暂时不会清。出处：[SKILL.md#L244-L250](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/SKILL.md#L244-L250)
3. **包装器不算根 shell**：`bash -c ...`、脚本包装器跑着的时候状态保留。出处：[foreground.rs#L159-L172](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/foreground.rs#L159-L172)
4. **核心崩溃后的歧义**：核心不在的时候，如果最后一个词和轮次没变（比如又报了一次 `done`，或 `done` 之后转 `idle`），回来后没法证明任务完成，可能要等下一次上报或退出。出处：[SKILL.md#L104-L107](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/SKILL.md#L104-L107)
5. **`blocked` 不是安全边界**：它只让普通的 `send` 拒绝，别的客户端照样能 `--force` 或直接 attach 打字。出处：[docs/security.md#L16](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/security.md#L16)
6. **文档和代码对不上的一处**：模板文档说「默认等第一次状态 30 秒」，代码默认是 60 秒（环境变量 `HC_READY_MS` 可改）。出处：[docs/templates.md#L65](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/templates.md#L65)、[templates.rs#L127-L130](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/templates.rs#L127-L130)

### 延迟和相关的时间常量

| 项 | 数值 | 出处 |
|---|---|---|
| 状态解析 | 随输出即时处理，无轮询、无去抖；本机实测 0–1 毫秒 | [viewers.rs#L180](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/viewers.rs#L180)；本机实测 |
| 查当前进程（也决定「根 shell 回来清状态」的延迟） | 每 500 毫秒（`HC_FOREGROUND_MS`） | [foreground.rs#L177](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/foreground.rs#L177) |
| 事件心跳 | 15 秒（`HC_HEARTBEAT_MS`） | [server.rs#L290-L293](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/server.rs#L290-L293) |
| 人刚打过字，`send`/`keys` 要等的安静期 | 3 秒（`HC_QUIET_MS`） | [input.rs#L330-L333](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L330-L333) |
| 没发出的草稿最多挡住 `send` 多久 | 60 秒（配置 `draft_wait`） | [input.rs#L335-L341](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L335-L341) |
| `send` 之后观察它开没开始干活 | 5 秒（结果里的 `started`） | [input.rs#L343-L346](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L343-L346) |
| 新终端头 10 秒内 `send` 先等输出静止 | 静止 800 毫秒，最多等 5 秒 | [input.rs#L18-L21](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L18-L21)、[input.rs#L548-L579](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/input.rs#L548-L579) |
| 模板等第一次状态 | 60 秒（代码） | [templates.rs#L127-L130](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/templates.rs#L127-L130) |
| 给父终端打通知前的安静期 | 3 秒（配置 `notes_quiet`） | [config.rs#L20-L22](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/config.rs#L20-L22) |
| `wait` 多久回来报一次平安 | 180 秒（配置 `wait_timeout`） | [config.rs#L15-L16](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/config.rs#L15-L16) |

### 对 orca-board 的取舍

- **只用核心给的状态**：好处是和 AI 品牌无关、毫秒级、和 `wait`、通知、`send` 的保护用的是同一份事实；代价是不报状态的 AI 在看板上没有状态；限制是准确度完全取决于各家 AI 自己的上报。
- **自己另加判断（看屏幕、看进程）**：好处是能覆盖不报状态的程序；代价是要维护按品牌写的规则、会误判；限制是和 herdr-core 自己的 `wait`、`send` 用的状态对不上，而且上游明确不做这件事。
- **辅助事实 `foreground`**：核心每 500 毫秒给出终端里当前进程的名字、命令行和目录。它是事实不是状态，可以拿来显示「在跑什么」；代价是有最多半秒的滞后。
- **让 AI 自己报**：好处是状态最准；代价是每种 AI 要各自有支持或集成，herdr-core 不管这件事。

---

## 其他能力

每条一句话。

- **起终端**：`terminal.run` 可指定命令或 shell 命令行、目录、环境变量、名字、标签、父终端、启动尺寸和颜色、跑在哪台机器上；不给命令就开那台机器的默认 shell。出处：[api/types.rs#L220-L307](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/types.rs#L220-L307)
- **等它干完**：`terminal.wait` 等到不再 `working` 或退出；`--output X` 等到打印出某段文字；`--children all|any` 等子终端；`send --wait` 等这次发送开启的那一轮结束；超时只是「回来报个平安」。出处：[docs/commands.md 的 hc wait 一节](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/commands.md)、[api/types.rs#L526-L552](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/types.rs#L526-L552)
- **上下级和通知**：在终端里起的终端默认是它的子终端，父结束子跟着结束（除非 `--outlive-parent`）；子终端一轮结束、卡住、出错、退出时，核心把一条带 `<hc from="...">` 标记的通知打进父终端；配置 `notes = false` 可全部关掉。出处：[README.md#L127-L131](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/README.md#L127-L131)、[notes.rs#L1-L2](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/notes.rs#L1-L2)、[config.rs#L17-L19](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/config.rs#L17-L19)
- **模板**：一个 Markdown 文件存「启动命令 + 开场说明」，按名字带任务启动；`templates.list` 列出名字和描述；可改提交键、打断键、粘贴间隔、就绪判断方式。出处：[docs/templates.md](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/templates.md)
- **读终端内容**：`terminal.read` 读屏幕和历史文本（见第三节）。
- **往终端里送东西**：`send`、`keys`、`interrupt`（见第三节）；`terminal.put` 把一个文件（最多 8 MB）放到终端所在机器上、终端旁边的专用目录，返回路径，常用于传截图。出处：[api.rs#L123-L125](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L123-L125)、[api/types.rs#L591-L600](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api/types.rs#L591-L600)
- **标签**：任意 `键=值`，核心不解释，可用于列表和事件过滤。出处：[api.rs#L102-L104](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L102-L104)
- **保活（keep）**：程序意外丢了（崩溃、重启机器）时就地换一个新 shell，从不重跑原命令；程序若用 OSC 7577 报过「怎么恢复我」，则用那条命令把它拉回来。失败按 1.5、3、6、12、30、60 秒退避。出处：[README.md#L62-L63](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/README.md#L62-L63)、[schema/README.md#L150-L165](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L150-L165)、[CHANGELOG.md#L6](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/CHANGELOG.md#L6)
- **终端活过核心重启和升级**：holder 持有终端，`hc update`、`hc server restart` 时程序不停；holder 为每个终端留约 1 MB 输出尾巴，核心崩溃后用来重建屏幕。出处：[holder.rs#L1-L4](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/holder.rs#L1-L4)、[holder.rs#L15](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/holder.rs#L15)
- **结束的终端保留多久**：24 小时，最多 500 个，可 `hc rm` 提前删。出处：[terminals.rs#L9-L10](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/terminals.rs#L9-L10)
- **当前进程和标题**：`foreground`（每 500 毫秒）和 `title`（程序设置的终端标题）都在记录里，变化有事件。
- **文档存储**：`doc.get`/`doc.set` 存任意 JSON（每份最多 1 MiB），带版本号防并发覆盖，持久保存，变化有 `doc` 事件；核心不解释内容，只有接口没有命令行。出处：[schema/README.md#L181-L219](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/schema/README.md#L181-L219)
- **不开终端直接执行**：`machine.exec` 在本机或远端跑一个命令，返回退出码和原样输出，默认 60 秒、最长 600 秒超时；`file.read`/`file.write`/`file.edit` 读写和精确替换本机或远端文件。出处：[api.rs#L138-L149](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L138-L149)、[docs/machines.md#L131-L151](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/machines.md#L131-L151)
- **多机器**：`machine.add/list/connect/rename/rm`，远端终端并进同一列表和事件流；`machine.add` 可以顺手把 `hc` 装到对方机器上；可标记「临时机器」。出处：[docs/machines.md](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/machines.md)
- **核心管理**：`server.status`（版本、进程号、运行时长、holder 和终端数）、`server.stop`、`server.restart`；`hc update` 升级时终端不停。出处：[api.rs#L73-L81](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/api.rs#L73-L81)
- **会话隔离**：`HC_SESSION` 另起一套核心、终端和状态目录（不是安全边界）。出处：[docs/security.md#L33-L43](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/docs/security.md#L33-L43)
- **给 AI 的说明书**：`hc --skill` 一次打印给 AI 看的完整用法（怎么派活、等、汇报、收尾）。出处：[README.md#L113-L115](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/README.md#L113-L115)
- **配置项**：默认 shell、脱离快捷键、`wait` 超时、通知开关和安静期、草稿等待、无人尺寸、历史大小、恢复时显示旧屏幕、socket 位置、远端超时。出处：[config.rs#L9-L38](https://github.com/herdrdev/herdr-core/blob/d21484342a1431b018f41e753b328ad049983649/crates/herdr-core/src/config.rs#L9-L38)
- master 才有：`hc ls --on 机器` 只列某台机器的终端；客户端断开时取消它的 `wait`；读全屏程序历史时能跨过内嵌图片；`run --rm` 等待后先保住输出再删。出处：master 提交 `f35a668`、`53ff0d0`、`81a2cb6`、`9333532` 的说明

---

## 没查清的地方

- **哪些 AI 自带 OSC 7501 上报**：herdr-core 里没写。本机的 Claude Code 终端有上报，但不知道是它原生支持还是装了集成；Codex 等其他 AI 没查。
- **OSC 7501 规范原文**：Ghostty 源码注释引用了一个外部网站上的规范，没读，只读了解析代码。
- **xterm.js 能不能完整吃下核心的字节流**：没在浏览器里试；自动回答怎么和键盘输入分开打标、图片等特性的差异都只是推测。
- **核心重启或升级那一刻，画面流和事件订阅具体怎么表现**：推测连接随旧核心进程一起断，客户端要重连、重新订阅、重新 attach；没实测，因为本机核心上有别人正在用的终端。
- **`missed` 实际多容易触发**：没做大量事件的压力测试，怕影响本机其他订阅者。
- **`doc.get`/`doc.set`**：没实测，怕在本机核心的状态里留下持久数据（写 null 删除后版本号仍会保留）。
- **多机器**：`machine add`、远端 attach、远端事件都没实测。
- **命令行删减 JSON 的稳定性**：上游没有对它做兼容承诺的明文，「不受只增不减检查保护」是推测。
- **Windows、macOS 上的差异**：只在 Linux 上实测；文档提到 PowerShell 不会在 shell 回来时清状态等差异，没验证。
- **master 上的「Home」**：只看到它是一个未发布、帮助里隐藏的多机器成员机制，用途和对接方式没深读。
