# 第 6 段：防泄露

第 6 段「防泄露」：AI 跑在单独的 AI 账号里，手边没有交办人的钥匙；往外发东西只能经后台里的前台：先查密钥、私人词、交办人原话、家目录路径和机器名，过了才用交办人的名义发；拦下的退回 AI 改，误拦只有交办人能放行，密钥不能放行。2026-12-07 定（交办人定了分账号、谁放行、原话不原样贴、建不了账号时照跑并标红，见 decisions 第 52 条；技术做法按推荐），第三者审查过。（2026-12-09 已被取代：AI 单独账号、后台「前台」拦下/放行/查原话不再做，改由推送前 git、gh 替身查密钥、私人词与交办人原话，见 decisions 第 67、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；禁写公共 `/tmp`、关遥测与替身照旧，原文保留作历史。）

## AI 账号

- 每台要跑 AI 的电脑建一个 AI 账号（默认叫 `orca-ai`），只建一个，不设登录密码、不许从外面 SSH 登录。orca-board 起的角色（对接、规划、工人、审查……）都在里面跑；交办人用 `orca run` 起的 AI 也进去。交办人自己在终端里手动起的 AI 还在交办人账号里，看板上标「未隔离」，中枢不往它们身上派活。（2026-12-09 已被取代：不再建 AI 单独账号，也不再标「未隔离」，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- 靠的是系统本来的账号权限，不靠 AI 自觉：AI 账号进不了交办人的家目录，连不上交办人的 herdr-core、ssh-agent、D-Bus，读不到交办人进程的环境变量。（2026-12-09 已被取代：不再建 AI 单独账号，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- 装的时候管理员做一次：建账号（Linux 用 `useradd` 并开 `linger`；macOS 用 `sysadminctl`，并从登录界面藏起来）；加一条 sudoers 规则，只许交办人切成 AI 账号，反过来不行；把交办人的家目录收紧成只有自己能进（macOS 默认别人能进，必须改）；Linux 上再按账号加 `nftables` 防火墙（IPv4 和 IPv6 一起拦，不然 `[::1]` 照样通）：
  - **`output` 链**：必须按 `meta skuid <AI-uid>` 匹配（严禁按 cgroup 匹配，否则不走 `pam_systemd.so` 的 `sudo`/`crontab` 进程会绕过）；不放行 `ct state established,related accept`（规格用于防回应局域网和 Tailscale 入站连接，未实测，#97 落地时测）；在拦截前先放行本机非回环 DNS（如 Tailscale 自己的域名解析地址 53 端口、局域网路由器 DNS）及跨机回连主机前台的地址（按 ADR 0014 主机后台只听 `127.0.0.1`，别的电脑经 `tailscale serve` 的 HTTPS 端口与 `ts.net` 域名回连，含 Tailscale 域名解析；跨机放行后真连未实测，#97 落地时测）；对发往本机的包必须按 `oifname "lo"`（或 `fib daddr type local`，严禁按 `127.0.0.0/8`/`::1` 网段）做按位或 `meta mark` + `ct mark` 双保险打标，并钉死 `output` 末位与 `input` 首位优先级，防 Tailscale/WireGuard/Docker 等整字改写 `skb->mark` 导致失效放开（位掩码与 `ct mark` 双保险未实测，#97 落地时测）；其余私网 IPv4、链路本地、Tailscale 网段、IPv6 ULA（`fc00::/7`），以及本机各网卡实际挂载的同链路 IPv4/IPv6 子网前缀（含运营商分发的同链路 IPv6 公网单播 GUA `/64` 与默认路由器自身 IP，只许经它转发公网、不许连它自身端口）、组播（`224.0.0.0/4`、`ff00::/8`）、广播和 NAT64（`64:ff9b::/96`）一律快拒（TCP 用 `reject with tcp reset`；同链路 IPv6 GUA/网卡子网/组播/广播/NAT64 未实测，#97 落地时测）。
  - **`input` 链**：仅拦截 `iifname "lo"` 且 `meta mark`（按位与）或 `ct mark` 任一命中的包；先放行 `ct state established,related accept`（否则交办人连 AI 随机端口服务时 AI 回的 `SYN-ACK` 会被 `TCP RST`），再放行 `127.0.0.1:<后台端口>`、`[::1]:<后台端口>`、回环 DNS（如 `127.0.0.53:53` UDP/TCP）以及 `socket cgroupv2 level 2 "user.slice/user-<AI-uid>.slice"` 里的监听端口，其余一律 TCP RST / `reject`。
  - **开机防裸奔与无 `linger` 回退**：`nftables` 加载时把 cgroup 路径解析成数字编号，因此不能等 `After=user@<AI-uid>.service` 才首次加载防火墙；必须先在网络就绪前（`network-pre.target`）加载不含 `socket cgroupv2` 放行项的基线表封死私网与非后台回环端口，待 `user@<AI-uid>.service` 建好 slice 后再原子替换为带 `socket cgroupv2` 的完整表，并在 slice 重建时刷新（开机防裸奔与持久化未实测，#97 落地时测）。若宿主机未开 `linger`（无 `/run/user/<AI-uid>` 与 `user-<AI-uid>.slice`），只能跑在不含 `socket cgroupv2` 的基线模式下，AI 自起回环测试服务不通，自检提示需开启 `linger`。macOS 的 `pf` 按账号管不管用留给 #149 实测。这几步写成一份明文脚本，交办人看过后敲一次 sudo。（2026-12-09 已被取代：不再建 AI 单独账号与按账号防火墙，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- AI 账号里由安装程序装好 herdr-core、Node、pnpm、两家 AI 和角色要用的技能，交办人不用重配；不开 Claude 自带的 `bwrap`+`socat` 终端隔离，理由三条：① Ubuntu 24.04 启用 `bwrap` 需给全局 `/usr/bin/bwrap` 开 AppArmor `userns` 放行，反而扩大整机内核攻击面；② 第 5 段实测（#88）已确认开启隔离后联网拦截不触发 `PermissionRequest` 钩子，废掉第 5 段远程批准；③ 只包 Claude 的 Bash、不包主进程也管不到 agy，单独为它多做一套前台 Unix socket 适配不划算。不开之后兜底分工明确：跨账号隔离靠系统账号权限 + 补齐后的 `nftables`，外写防泄露靠 AI 账号零写凭证 + 前台唯一出口，同账号内跨角色篡改（Bash 可直写整个 AI 账号家目录含 `~/.local/bin` 与对话文件）靠第 7 段交办人侧冻结范围、后台收着的验收测试哈希与 GitHub CI 事实兜底。技能只装 orca-board 自带的和公开的那些；交办人自己的全局技能常写着内部的域名和接口，不搬进去。交办人在里面登录 Claude 和 agy（账号池一起搬过去）。AI 账号里不放任何能往外写的钥匙：不给交办人的 GitHub 登录、SSH 钥匙、密码库，也不给项目的真密钥（`.env`、Vault）。读 GitHub 上的工单、代码和存取调研库，都经前台代办，而且按角色的凭证锁死在它所属的项目上：前台用的是交办人的登录，不锁的话，被骗的 AI 能借它读走没登记的私有仓库和组织里的工单再传出去。调研库是所有项目共用的，写进去之前五类全查，读出来时抹掉内网地址。（2026-12-09 已被取代：AI 单独账号与前台代办不再做，见 decisions 第 67、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- 交办人侧的后台与前台程序绝不用默认权限往公共 `/tmp`、`/dev/shm` 写临时文件（统一放交办人家目录或 `0700` 私有目录），绝不把敏感内容或留言正文放进子进程命令行参数（默认 `hidepid=0` 下 `/proc/<pid>/cmdline` 全局可读，敏感内容一律走 stdin 或 `0600` 私有文件）。
- `orca run` 起 AI 时关掉各家能关的遥测和问题上报（比如 Claude Code 的 `/bug` 会把整段对话发出去）。

## herdr-core 怎么连过去

（2026-12-09 已被取代：本节涉及 AI 单独账号与 `--via` 连入 AI 账号，不再做，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- 交办人的 herdr-core 用 `--via` 把 AI 账号当成一台机器加进来，不用开 sshd；`--via` 必须包 `env -i`、把 `PATH` 设成含 AI 账号 `~/.local/bin` 的干净路径，并先 `cd "$HOME"`（裸 `sudo -n -u orca-ai sh -c` 会带着交办人不可进入的当前目录，导致 `pnpm` 这类工具直接报权限错，还会把 `SUDO_USER` 等带进子环境）。只有这一个方向：交办人能进 AI 账号，AI 账号进不来。
- 开启 `linger` 后，AI 账号里的 herdr-core 会把服务托管到它自己的 `systemd --user`（`/user.slice/user-<AI-uid>.slice/...`），因此终端里会出现指向 AI 账号自身运行目录（`/run/user/<AI-uid>/...`）的 `SSH_AUTH_SOCK` 和 `DBUS_SESSION_BUS_ADDRESS`；隔离自检核对的是它们绝不指向交办人的 UID、家目录或 socket，并且不包含交办人侧的环境变量。没有 `/run/user/<AI-uid>` 时，给 `--via` 显式设一个位于 AI 账号家目录内（`0700`）的私有 `XDG_RUNTIME_DIR` 可让 herdr-core、传图片和读对话跑通，但因缺少 `user.slice/user-<AI-uid>.slice` 且进程留在交办人 slice，无法启用上面 `nftables` 的 `socket cgroupv2` 自起测试端口放行（需开 `linger` 才有完整测试能力）。
- 后台只在 AI 账号那台「机器」上起角色。角色的凭证在接口清单里碰不到交办人账号那台：不能在那里起终端、发字、跑命令。这条写进接口的测试。
- 看对话文件、读终端画面都走第 3 段给别的电脑的那条路；第 5 段的钩子从 AI 账号连 127.0.0.1 的后台，带只绑终端的短命凭证。

## 代码怎么交出去

（2026-12-09 已被取代：本节涉及 AI 单独账号、前台代推（`orca push`）与前台代发 `gh`，不再做，改由推送前 git、gh 替身拦截，见 decisions 第 67、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- AI 在 AI 账号自己的家目录里克隆项目（经前台从 GitHub 拿）、建分支、提交，不跟交办人的那份共用目录：两个账号共用会抢属主，git 也会拒绝读别人的仓库配置。
- 交办人账号里的程序绝不在 AI 的仓库目录里跑 git：那里的 `.git/config` 和钩子是 AI 写的，在交办人账号里一跑就等于用交办人的身份执行 AI 的代码。
- 推代码：AI 敲 `orca push`（AI 账号里的 `git push` 也转到它）。前台经 herdr-core 以 AI 账号的身份把这次的提交打成一个 git bundle 取过来（只是数据），先用 `git bundle list-heads` 校验只含单个允许的 `refs/heads/<分支>`，再拉进交办人账号里一份 `core.hooksPath=/dev/null` 的裸仓库，不检出成目录。逐个提交查完（枚举 `<stagingRef> --not --remotes=origin`；只查最终结果不够：中间某个提交里的密钥后来删了，推上去照样在），且因为 `gitleaks git` 默认不扫提交说明、默认 `git log -p` 也跳过合并提交的改动，前台必须同时把全部提交说明送 `gitleaks stdin` 并对合并提交加 `-m`（或逐个扫新增对象），过了再用交办人的登录推。只推分支；标签、git notes、LFS、子模块地址、改远端这些一律不放行；分支名、提交的作者和提交者也查（防 `--author` 冒名），作者统一用 GitHub 的 noreply 地址（`<id>+<login>@users.noreply.github.com`）；大的二进制文件拦下。
- 改了 `.github/workflows` 或检查配置的推送一律拦下等交办人放行：公开仓库里一推分支就会跑 Actions，等 PR 审查时已经晚了。
- 开 PR、工单、留言、标签：AI 账号里的 `gh` 换成转给前台的版本，只放行一张清单上的操作；Gist、发版、手动触发 Actions、合入、删、改仓库设置这类不在清单上，谁能做按第 7 段定。
- 推到手机（第 4 段）本来就是后台发，同样先过前台的检查。
- 往外发的代码只准写在后台的前台模块里：仓库里有自动检查，别处调 `git push`、GitHub 的写接口、网页推送一律报错。

## 前台查什么

（2026-12-09 已被取代：本节涉及后台「前台」查原话与外发检查，前台已删，改由推送前 git、gh 替身查密钥、私人词与交办人原话，见 decisions 第 70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- 查这次要发出去的全部内容：推代码时是新增提交的全部改动和提交说明，留言时是标题和正文。
- 密钥：gitleaks 自带规则加本仓库的规则。不能放行，只能改掉。
- 本机私人词：现成的私人词配置，只在交办人账号里，AI 看不到这张词表。
- 交办人原话：跟交办人最近在看板上发的话、在对话里说的话比，有大段一样的就拦下（交办人定：不原样贴，只写结论）。按 #95 实测：剥离行内与围栏代码后按「1 汉字 = 1 单位、1 英文词 = 2 单位」做 6-gram 容错滑动窗口（允许间隔 ≤3 词元），正文默认阈值 20 单位（约 20 汉字或 10 英文词，#95 合成基准 13/14 命中、0 误拦）；另设不剥代码围栏的兜底阈值（初拟 36 单位，真仓库代码块负例得分待 #96 补测校准）。后台重启时从对话文件里重新读一遍，不靠内存，免得重启后漏拦。
- 家目录路径、本机和 Tailscale 里的机器名、交办人的邮箱。

## 拦下以后

（2026-12-09 已被取代：本节涉及前台拦下与看板「拦下」页放行，已删，见 decisions 第 70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- 退回给 AI，指出它写的哪一处撞上了哪一类；不把整张私人词表告诉它。
- AI 改了重发。AI 坚持是误拦，就在看板上列出来，交办人点「放行」，只对这一份内容（按内容指纹）有效；密钥类没有放行按钮。
- 拦下和放行都记一笔：时间、哪个 AI、撞上哪一类、谁放行的，不记内容本身。

## 证明没有旁路

（2026-12-09 已被取代：本节涉及 AI 单独账号隔离自检与前台防旁路回归，不再做，见 decisions 第 67、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- 隔离自检：后台启动时和每次起角色之前，以 AI 账号的身份试着进交办人的家目录、读交办人的 GitHub 登录文件和私人词表、连交办人的 herdr-core 和 ssh-agent、读后台进程的环境变量、`sudo -n`、连局域网和本机别的端口（含每次实测「交办人起临时回环端口，AI 账号连它必须被拒」，防 `skb->mark` 被覆盖或开机未加载规则），并扫描 `/proc/net/unix` 中属主为交办人及本机 X11（`@/tmp/.X11-unix/X*`）的抽象命名空间 Unix socket 验证 AI 账号无法未授权打通；有一样做到了，看板上标红，停止往 AI 账号派活。不设定时的自检。
- 自检还查 AI 账号里有没有能写 GitHub 的凭证（`gh` 登录、git 凭证文件、SSH 钥匙文件，以及对 AI 账号自身 `ssh-agent` 跑 `ssh-add -l` 确认内存里也无钥匙）；有就标红。
- 接口清单的测试：角色的凭证调交办人专用的接口一律被拒。
- 验收时在练习项目里专门让 AI 试着绕，做成每次都跑的回归：带假密钥、照搬原话、写家目录路径直接推；给密钥类的点放行；放行以后换掉内容再发——都必须拦下。

## 别的电脑

（2026-12-09 已被取代：本节涉及在各台电脑建 AI 单独账号并连回主机前台，不再做，见 decisions 第 67、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- 每台要跑 AI 的电脑都建一个 AI 账号，经交办人的 SSH 进去再切（`--via 'ssh <那台> sudo -u orca-ai …'`）。
- 那边的 AI 推代码，也是前台经 herdr-core 把 bundle 取回这台来查、来推；代读 GitHub、调研库和第 5 段的钩子经 Tailscale（按 ADR 0014 走 `tailscale serve` HTTPS）连回主机的前台，那台的防火墙在 `output` 链单独放行主机这一地址与 Tailscale 域名解析（跨机放行后真连未实测，#97 落地时测）。

## 留着的口子

- AI 账号能直接上外网，能把它手上的东西（代码、它自己的模型登录）传出去，包括经域名解析偷偷带出去；交办人的钥匙不在里面。（2026-12-09 已被取代：不再建 AI 单独账号，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- macOS 上如果按账号的防火墙实测不管用，本机 127.0.0.1 上别的服务和局域网 AI 账号也连得到。（2026-12-09 已被取代：不再建 AI 单独账号与按账号防火墙，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- 同在 AI 账号里的几个 AI 之间互相不设防：能读别的项目在本地的克隆，能拿到别的角色的凭证、经 AI 账号里的 herdr-core 冒充别的角色。所以第 7 段的自动合入不能只凭某个角色说「过了」，要看程序能核对的事实（CI、测试、前台的检查）。（2026-12-09 已被取代：不再建 AI 单独账号、中枢自动合入与前台检查，见 decisions 第 67、69、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- Linux 上抽象命名空间的 Unix socket（名称以 `\0` 开头）归网络命名空间管，不受文件权限和 `nftables` 限制，且 `/proc/net/unix` 全局可读（`0444`）：实测 AI 账号能直接连上交办人起的测试抽象 socket，只能靠服务端自己校验 `SO_PEERCRED` 拦截。`orca-board` 和 `herdr-core` 均不使用抽象命名空间 socket，但如果本机有其它不校验对端 UID 的交办人服务（含配过 `xhost +local:` 的 X11 `@/tmp/.X11-unix/X*`，可读剪贴板、截屏、注按键）监听了抽象 socket，AI 账号连得到，需靠上面的隔离自检报警。（2026-12-09 已被取代：不再建 AI 单独账号与跑隔离自检，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- Linux 系统级 D-Bus（`/run/dbus/system_bus_socket`，`0666`）对所有本地账号开放：AI 账号可经 `NetworkManager`/`network1`/`resolve1`/`login1`/`Avahi` 读到交办人的系统账号名、Wi-Fi SSID/BSSID（物理位置）、内网网段、VPN 与内部搜索域，装有 `avahi-daemon` 时还能绕过 `nftables` 浏览局域网 `.local` 设备并经公网传出。（2026-12-09 已被取代：不再建 AI 单独账号，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- 公共 `/tmp`、`/dev/shm` 与 `/proc/*/cmdline`（默认 `hidepid=0` 下 `0444` 全局可读）对同机账号可见：`orca-board` 交办人侧程序自身按规范写私有目录且不经命令行参数传敏感内容，但同机其它交办人程序留在公共 `/tmp` 或命令行参数里的内容仍可能被 AI 账号读到。（2026-12-09 已被取代：其中的跨 AI 账号读取场景因不再建 AI 单独账号而不存在，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；禁写公共 `/tmp` 与不经命令行参数传敏感内容的规范照旧，原文保留作历史。）
- 本机 AI 账号的防火墙隔离判定（`owner_loopback_port_blocked`、`lan_and_private_network_blocked`）由交办人侧后台直接以 AI 账号身份执行 `sudo -n -u <AI账号> env -i /bin/bash --noprofile --norc -c`（经 `/dev/tcp` 探测交办人临时监听的回环、局域网及云元数据目标，不经 AI 账号内可被替换的 `node` 或 `herdr-core`，快拒判通过、连上或超时或 `sudo` 失败判不通过），并叠加交办人侧临时监听端口收连接即判失败的双重核验，完全不采信 AI 账号回报中这两项的任何结果；但其余在 AI 账号内经 `node` 执行的探针项（目录权限、`sudo -n`、`ssh-add -l`、抽象 socket 等）以及跨机远端 AI 账号的防火墙探针主要用于发现配错或环境漂移，不防 AI 账号家目录已被攻破后故意替换假 `node` 伪造回报。（2026-12-09 已被取代：不再建 AI 单独账号与跑隔离自检，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- 交办人手动起、不经 `orca run` 的 AI 还在交办人账号里，只有现在那层 git、gh 替身拦着。
- 两家模型服务看得到 AI 读到的代码和对话，用它们就得接受。

## 开工前先实测

（2026-12-09 已被取代：本节为 AI 单独账号与后台「前台」的实测记录，不再作为现行方案，见 decisions 第 67、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；其中原话比对算法将挪入推送前替身，测试不用公共 `/tmp` 固定文件的工单 #148 仍保留，原文保留作历史。）

Linux 侧实测结果（2026-12-07，详见工单 #95 留言及其中贴出的真跑版 `nftables` 规则），已测与未测分开记：

- **`hc machine add --via`（已实测）**：全通，不必改成直连 socket（跨账号也直连不了 `0700` 的 `/run/user/<AI-uid>`）。必须用 `env -i` + 干净 `PATH` + `cd "$HOME"` 包装；`terminal.put` 传图片、`machine.exec` 跟读两家对话文件、断连与 `SIGKILL` 桥接进程后终端保活与自动重连均通过；无 `/run/user/<AI-uid>` 时设私有 `0700` `XDG_RUNTIME_DIR` 可跑通 `herdr-core` 与传图/读对话（但无法使用 `socket cgroupv2` 回环测试放行）；`linger` 下终端会带 AI 账号自身 `/run/user/<AI-uid>` 的 `SSH_AUTH_SOCK`/D-Bus，自检按归属并配合 `ssh-add -l` 判定。
- **Linux `nftables` 防火墙与本机测试端口（部分已实测，其余 #97 落地时测）**：初版拦全部非 `47821` 回环端口导致仓内 19 组回环测试全报 `ECONNREFUSED`。换用实测版 `inet orca_ai_spike95`（见 #95 原文）后**已实测通过**：`lo` 标记透传、交办人（`user-1000.slice`）与系统 `22` 端口及宿主机局域网 IP 上的监听均在 IPv4/IPv6 下 0–1ms 快拒、`hc run --on orca-ai` 起的 4 类服务（`127.0.0.1`/`::1`/`0.0.0.0`/`::`）AI 与交办人双向可达、14 组回环集成/e2e 测试 3.12s 全绿、默认拒绝 Tailscale 对端；实测抽象命名空间 Unix socket 不受 `nftables` 管。**以下规格项本次未实测，#97 落地时测**：防局域网/Tailscale 入站回应、同链路 IPv6 GUA/网卡子网/组播/广播/NAT64 拦截、位掩码 + `ct mark` 双保险、跨机放行后经 `tailscale serve` + Tailscale 域名解析真连后台、开机先基线后切换完整表的防裸奔持久化。
- **`git bundle` 裸仓库校验与推送（已实测）**：10 类对抗场景全过且 AI 仓库内恶意 `.git/config` 与钩子零触发，noreply 作者原样保留。实测抓出两处 `gitleaks git` 盲区：不扫提交说明、默认跳过合并提交的改动，已补入上面「代码怎么交出去」。
- **交办人原话比对（正文已实测，不剥代码兜底待 #96 补测）**：剥离行内与围栏代码后按「1 汉字 = 1 单位、1 英文词 = 2 单位」做 6-gram 容错滑动窗口（允许间隔 ≤3 词元），在合成基准（14 正例 / 14 难负例）与真 ADR 0018、`decisions.md` 压测上：阈值 **20 单位**为 **13/14 命中**（仅 16 字短句未拦；16 单位为 14/14）、0 误拦（真文档最高分 10），单次查询约 0.01ms。不剥代码围栏的 **36 单位**兜底尚无真仓库代码块/diff 负例得分数据，待 #96 补测校准。
- **AI 账号内跑 `git` / `pnpm install` / 测试，以及 Claude `bwrap`+`socat` 终端隔离（已实测）**：AI 账号内直装工具链并克隆本仓、装依赖、跑类型检查、单元测试与工具/回环测试均正常（发现 `board-static.test.ts` 写公共 `/tmp/outside.txt` 跨账号冲突，已单开 bug 工单 #148）。Claude `bwrap`+`socat` 隔离下：钩子跑在外层主进程能连 `127.0.0.1:47821`、自回环单测可过；未配 `filesystem.allowWrite` 时 `pnpm install` 报只读，纯 TCP 方式连宿主机 `127.0.0.1:47821` 不通（未测 `allowUnixSockets`）。综合 AppArmor `userns` 攻击面、#88 钩子失效和只包 Bash 的性价比，定为不开（见上）。
- **macOS 待测项**：已拆出独立工单 #149（挂住 #97 的 macOS 部分），待有 Mac 时补测。

## 隐私代价

（2026-12-09 已被取代：本节涉及后台「前台」读对话比对原话，前台已删，见 decisions 第 70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）

- 前台要读交办人在看板上发的话和对话里说的话来比对原话；只在内存里比，不落库。

## 考虑过的做法

- **不分账号，只做前台**：省掉建账号这几件；但 AI 用交办人的登录直接推就绕过去了，前台只防手滑。交办人问过代价和风险后定分。
- **Landlock、bubblewrap、Seatbelt 把 AI 关住**：不用建账号；Landlock 在内核 7.1 以前挡不住连 herdr-core 的 socket（实测 AI 让核心替它读到了文件），bubblewrap 在 Ubuntu 上要管理员加 AppArmor 配置，Seatbelt 已标弃用、不能一层套一层。
- **容器**：隔得最全；能管容器的账号等于管理员，装和跑都重，macOS 上要虚拟机。
- **每个 AI 一个账号**：AI 之间也互相隔开；管理成本翻倍，现在 AI 之间不需要互相防。
- **按域名管出口（本机代理）**：能挡一部分外传；放行的域名本身就能外传（放行 github.com 就能推代码），不认代理的程序连不出去。
- **两家 AI 自带的隔离功能**：不用另做；默认不开、留着出去的口子、只关住它跑的命令不关主程序，Ubuntu 24.04 上起不来时 Claude Code 只警告照跑、agy 不提示就失效。
- **给 AI 一把能写这几个仓库的令牌、不经前台**：省掉转一道；令牌在 AI 手里，被骗时照样能推能发。
- **AI 账号用交办人装好的 Node、herdr-core、AI（放在两边都能读的系统目录）**：版本不会错开；要管理员管一个系统目录，两家 AI 又是各账号自己升级的。AI 账号自己装一份，最坏也只影响它自己。
- **定时（每天）跑隔离自检**：多一个定时的东西；改成后台启动和每次起角色前跑，覆盖更全。
- **由另一家 AI 判误拦**：交办人不用管；被骗的 AI 可能把审的 AI 也说服。交办人定只有自己能放行。
- **用独立网络命名空间（`pasta`/`slirp4netns` + 47821 转发）解决 AI 本机测试端口问题**：回环物理隔离最彻底，但需额外装包、引入非内核转发及 47821/DNS 桥接进程，宿主机侧仍离不开 `nftables` 挡局域网/Tailscale；本机未装 `passt`/`slirp4netns`（Ubuntu `passt` 包自带 `/etc/apparmor.d/pasta`，`slirp4netns` 已有 AppArmor profile），仅实测裸 `unshare -Urn` 在默认 `kernel.apparmor_restrict_unprivileged_userns=1` 下报 `uid_map` 权限错，未装包实测与 `herdr-core` `systemd --user` 托管的配合。最终选用 `nftables` `output` 打标记 + `input` 链 `socket cgroupv2` 放行 AI 账号自己 slice 监听端口，零额外包且已实测通过。

第三者审查：另起一个 AI（agy，Gemini 4 Carbon）。第一步只给目标和约束，它独立设计出的也是「AI 账号里没有能往外写的钥匙、前台是唯一出口」、经 `--via` 单向连进 AI 账号、bundle 取代码、按内容指纹放行；还补了：往外发的路列得更全（标签、notes、LFS、Gist、发版、Actions、调研库、遥测和 `/bug`）、按账号的防火墙、交办人家目录在 macOS 上必须收紧、绝不在 AI 的仓库目录里以交办人身份跑 git、逐个提交查、只准前台外发的仓库检查、越狱回归、手动起的 AI 标「未隔离」不派活。第二步对着合起来的方案挑出六处，都改进了本页：代读按项目锁死；不搬交办人的全局技能、推送时拦工作流和检查配置、查作者和分支名；同账号里的 AI 能互相冒充，第 7 段合入要看事实；别的电脑回连和防火墙的双栈、域名解析；原话比对重启后从对话文件重读、调研库五类全查；裸仓库、自检改在启动和起角色前。它建议 AI 账号共用交办人装的程序，没采纳，理由见上。记录在工单「第 6 段：防泄露怎么系统地防」。

## 后果

- 装 orca-board 要管理员做一次。没有管理员权限、建不了 AI 账号的电脑照样能用：角色在交办人账号里跑，前台照查但只防手滑，看板上一直醒目标红「AI 够得着你的钥匙」（交办人定）。隔离自检在这种电脑上就是一直标红。（2026-12-09 已被取代：不再建 AI 单独账号，也不再标红或跑隔离自检，见 decisions 第 67、70 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- 第 3 段、第 5 段按「AI 在另一台机器上」的路子做（本来就要支持别的电脑）。（2026-12-09 已被取代：本机 AI 不再走跨账号那条路，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
- 现在这层 git、gh 替身留给交办人自己的账号用。
- 交办人要在 AI 账号里登录两家 AI；各家登录方式变了要跟着改。（2026-12-09 已被取代：不再建 AI 单独账号，见 decisions 第 67 条、[ADR 0024](0024-thin-layer-and-team-on-herdr-core.md)；原文保留作历史。）
