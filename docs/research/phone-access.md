# 手机上看和管：有哪些做法

对应工单 #8。只查事实、写取舍，不推荐方案，不替交办人拍板。资料查看日期都是 2026-12-06；价格、版本、限制都是当天打开官方页面核对的。方括号里的编号（如 [R3]）直接链到出处，文末「出处」一节有完整列表。「我推测」开头的句子是推断，没有官方原文撑着；「没查到」就是查了没找到。

## 一句话结论

三个问题绕不开同一件事：手机浏览器只在 HTTPS 下才开放网页推送、主屏幕上的离线能力和通行密钥登录，所以远程访问选哪种做法，决定了能不能拿到正规 HTTPS，也就决定了 iPhone 上能不能收到网页推送（iPhone 还要求先把看板加到主屏幕）。不依赖看板 HTTPS 的提醒办法只有两种：第三方推送服务，或者自己做原生 App。前者用公共服务时提醒内容要经过别人的服务器（多数是明文），后者要多维护一个 App，iPhone 上还得每年交 99 美元。

---

## 先说清一个前提：HTTPS 和「安全上下文」

- **HTTPS**：网址以 `https://` 开头的加密连接。浏览器要看到一张由公认机构签发、名字对得上的**证书**（证明「这个网址确实是它」的电子凭证），才会把连接当作可信的。
- **安全上下文**（secure context）：浏览器给网页的一个判定，意思是「这个页面是从可信连接来的」。W3C 规范里，只有 `https`/`wss` 网址、本机回环地址（127.0.0.1、::1）、`localhost` 和本地文件算数，其他一律不算 [S1]。所以手机用 `http://` 加局域网或私有网络的 IP 打开看板，**不算**安全上下文（规范的地址清单里没有私有网段，这是按规范条文读出来的，规范本身没单独提私有网段）。
- 下面这些能力都只在安全上下文里有：
  - 网页推送（Push API）：接口标了 `[SecureContext]`，订阅时如果作用范围不是 https 直接拒绝 [S2]。
  - Service Worker（后面解释）：接口标了 `[SecureContext]` [S4]。没有它就没有网页推送，也没有离线。
  - 通知权限：Chrome 62 起、Firefox 67 起要求安全上下文 [C2]。
  - 通行密钥（WebAuthn）：接口标了 `[SecureContext]`，而且网址必须是域名，不能是 IP 地址 [S6]。

所以每种远程访问做法都要问一句：手机打开的是不是一个带正规证书的 `https://` 域名。

---

## 一、远程访问：手机怎么安全地打开服务器上的看板

先说为什么要认真对待：「手机上能看和管」里的「管」，意味着从手机上能对服务器上的终端动手。谁能从外面进来，谁就能做同样的事。

### 1. 私有网络

**私有网络**（也叫 VPN）：在手机和服务器之间拉一条加密的专线，只有加进这个网络的设备才看得到看板，公网上的人连网址都碰不到。

#### 1.1 Tailscale（配合 `tailscale serve`）

Tailscale 是一家公司做的私有网络服务，底层用 WireGuard 加密。`tailscale serve` 是它自带的功能，把服务器本机上的看板转给同一个私有网络里的其他设备 [R2]。

- **谁能碰到网址、靠什么挡外人**：只有登录同一个 Tailscale 网络的设备能连上。设备之间的流量用 WireGuard 端到端加密；直连不上时走 Tailscale 的中转服务器，官方说中转服务器只是转发已经加密的数据，「不可能解密」[R5]。`serve` 转发请求时会加上 `Tailscale-User-Login` 等身份信息头，看板可以据此认人；从带标签的设备（tagged devices）来的请求不带这些头 [R2]。
- **要不要存密码或密钥**：看板这边什么都不用存。登录 Tailscale 用第三方账号（安装页写的是「用支持的单点登录服务注册」）[R6]。每台设备自己的 WireGuard 密钥由 Tailscale 客户端管。
- **手机要不要装 App**：要。iPhone 上从 App Store 装 Tailscale，要求 iOS 16.0 以上，装的时候会让你允许添加一个 VPN 配置 [R6]。Tailscale 官方说明：iOS 和 Android 同一时间只能开一个 VPN [R7]，所以手机上如果还有别的 VPN App，两个会互相挤。
- **能不能拿到正规 HTTPS 证书**：能。打开 HTTPS 功能后，Tailscale 用 Let's Encrypt 给每台机器签 `ts.net` 下的证书，需要先开 MagicDNS（Tailscale 自动给设备起域名的功能）；证书私钥在本机生成、本机保存，「Tailscale 从来看不到」[R3]。`serve` 要求先打开这个 HTTPS 功能 [R2]。要注意一点：证书会登记进公开的「证书透明日志」（所有公开签发的证书都要登记、谁都能查的记录），里面包括设备的完整域名；官方原话是机器名里有敏感信息就别开 HTTPS [R3]。
- **成本**（查看日期 2026-12-06）：Personal 档 0 美元，最多 6 人，每人设备数不限；付费的 Standard 每人每月 8 美元，Premium 每人每月 18 美元 [R1]。
- **另一种**：Headscale 是开源的、自己架的 Tailscale 控制服务器，客户端照样用 Tailscale 的 App，iOS、Android 都支持；它的功能清单里有 Serve，没有 Funnel [R10]。没查到它怎么签 `ts.net` 那种证书。

#### 1.2 自建 WireGuard

WireGuard 是开源的 VPN 协议和软件，可以不靠任何公司，自己在服务器和手机上配。

- **谁能碰到网址、靠什么挡外人**：只有手里有对应密钥、配进了这条 VPN 的设备能连。配置里每台设备都写着对方的公钥和地址 [R9]。
- **要不要存密码或密钥**：要。每台设备一把私钥、一把公钥（base64 格式）[R9]，手机里存着自己的私钥。没有账号体系，换手机或丢手机时要自己换钥匙。
- **手机要不要装 App**：要。WireGuard 官方有 iOS（App Store）和 Android（Play 商店，也提供 APK 直接下载）的 App [R8]。同样受「同一时间一个 VPN」的限制 [R7]。
- **服务器要能被连上**：官方快速入门里，对端写的是「公网 IP:端口」，在 NAT（路由器让多台设备共用一个公网地址的做法）后面的一方靠定时发保活包维持连接 [R9]。我推测：服务器要有一个手机能连到的端口（WireGuard 走 UDP），服务器没有公网地址时得另想办法。
- **能不能拿到正规 HTTPS 证书**：WireGuard 本身只给 IP 地址，不管域名，也不管证书 [R9]。要 HTTPS 有三条路，各有代价：
  1. 自己有一个域名，用 Let's Encrypt 的 DNS 验证签证书。DNS 验证能给「服务器不对公网开放」的域名签证书，代价是 DNS 服务商的接口密钥要放在服务器上，官方原话是「有风险」[R12]。
  2. 自己当证书机构签证书（例如 Caddy 对内网名字会自动用自己的本地证书机构签 [R11]），再把根证书装进手机。iPhone 上装完还要去「设置 → 通用 → 关于本机 → 证书信任设置」手动打开完全信任 [W18]。
  3. Let's Encrypt 从 2026-01-15 起正式签 IP 地址的证书，但有效期只有约 6 天，而且只能用 http-01 或 tls-alpn-01 验证（不能用 DNS 验证）[R13]，也就是签发方要能从公网连到这个 IP。我推测：私有网络里的地址拿不到。
- **成本**：软件免费；如果走第 1 条路要买域名（按年付费，价格看后缀，本文没逐一核实）。

### 2. 反向代理加登录

**反向代理**：一个挡在看板前面的程序（如 Caddy、nginx），手机先连它，它再把请求转给看板。这样 HTTPS 和登录都可以交给它，看板只听本机。这类做法通常意味着看板网址对公网开放，安全全靠登录。

#### 2.1 Caddy / nginx 前面挂 OAuth2 Proxy 或 Authelia

- **OAuth2 Proxy**：开源（MIT 许可）的反向代理，用 Google、GitHub 等第三方账号登录（这套「用别家账号登录」的标准叫 OAuth）[R14]；能按邮箱、邮箱域名或分组放行，也能读一份「每行一个邮箱」的名单 [R14b]。
- **Authelia**：开源（Apache-2.0 许可）的登录和两步验证服务器，配在反向代理后面用，支持 Caddy、nginx、Traefik、HAProxy 等 [R15b]。第二步验证有一次性验证码、安全密钥和通行密钥、Duo 手机确认 [R15]；从 v4.39.0 起可以只用通行密钥登录、不输密码 [R15c]。
- **Caddy 自动 HTTPS**：域名的解析指向服务器、80 和 443 端口对外开放、数据目录可写，Caddy 就会自动去签公开证书；端口开不了时可以改用 DNS 验证，但要给 Caddy 填 DNS 服务商的接口密钥 [R11]。
- **谁能碰到网址、靠什么挡外人**：公网上任何人都能打开登录页，挡外人全靠登录这一关。
- **要不要存密码或密钥**：要。OAuth2 Proxy 要在服务器上存 OAuth 应用的客户端密钥和签 cookie 用的密钥（配置检查把这两项列为必填）[R14b]。Authelia 用文件存账号时，文件里放的是密码的哈希（默认 argon2id 算法，哈希是把密码单向变换后的结果，拿到也还原不出原密码）[R15d]，另外还要存两步验证的数据。
- **手机要不要装 App**：不用，浏览器就行。用一次性验证码做第二步时要装一个验证码 App。
- **能不能拿到正规 HTTPS 证书**：能，前提是有域名，且服务器能从公网连进来（或用 DNS 验证）[R11]。
- **成本**：软件都免费开源；要一个域名；服务器要有公网能连进来的地址和端口。

#### 2.2 看板自己做登录（密码，或通行密钥）

不加别的程序，由看板的后台自己管登录。

- **谁能碰到网址**：同 2.1，公网上谁都能打开登录页。登录这块代码要自己写、自己守。
- **要不要存密码或密钥**：用密码，就要存密码哈希；用**通行密钥**（passkey，手机或电脑里生成的一对钥匙，私钥留在设备里，网站只存公钥）则看板只存公钥。W3C 规范说公钥部分交给网站保存，私钥「预期永远不会交给任何一方」[S6]；Apple 和 Google 的开发者页面都写着网站只存公钥 [W17]、[G9]。不管哪种，都还要一把签登录状态的密钥。
- **通行密钥的条件**：必须是安全上下文，网址必须是域名、不能是 IP，规范的说法是「直接用 IP 地址做标识和基于证书的安全机制有各种冲突」[S6]。通行密钥会在交办人自己的设备间同步：Apple 设备走 iCloud 钥匙串，端到端加密，「连 Apple 也读不了」[W17]；Android 走 Google 密码管理器 [G9]。
- **手机要不要装 App**：不用。
- **能不能拿到正规 HTTPS 证书**：看板本身不签证书，还是得靠前面某种做法（反向代理、隧道或 Tailscale）提供 HTTPS。这一条其实可以和其他做法叠加：例如私有网络之上再加一道看板登录。
- **成本**：软件零成本，开发和维护的工作量落在看板上。

### 3. 隧道服务

**隧道服务**：服务器上跑一个小程序，主动往服务商那边连一条长连接；手机访问服务商给的网址，服务商顺着这条连接把请求送回来。好处是服务器不用开任何对外端口，也不用公网地址。

#### 3.1 Cloudflare Tunnel 加 Cloudflare Access

- **怎么挡外人**：服务器上的 `cloudflared` 只往外连，不监听对外端口，防火墙可以把进来的流量全挡掉 [R16]。网址本身在公网上，前面由 Cloudflare Access 挡着：比如只给名单里的邮箱发一次性验证码，验证码 10 分钟过期 [R22]，也可以接第三方账号登录。
- **谁看得到内容**：手机到 Cloudflare 这一段，用的是 Cloudflare 出示的证书（官方叫 edge certificate）；Cloudflare 到服务器是另一段连接，用另一张证书 [R21]。我推测：这意味着看板的内容（包括终端里的输出）在 Cloudflare 那里是明文。官方页面没有直接写「解密」这个词，这是从「两段连接、两张证书」推出来的。
- **要不要存密码或密钥**：看板不用存账号密码；服务器上要存 `cloudflared` 连 Cloudflare 用的凭据。
- **手机要不要装 App**：不用，浏览器就行。
- **能不能拿到正规 HTTPS 证书**：能，Cloudflare 自己出示证书 [R21]。前提是要有一个域名托管在 Cloudflare：官方原话是「通过隧道发布应用之前，必须先把网站加进 Cloudflare」[R17]。
- **不带域名的临时隧道**（Quick Tunnels，`trycloudflare.com`）：不用账号也不用域名，但每次网址都会变、只用于测试、最多同时 200 个请求、没有可用性保证，而且**不支持 SSE**（服务器持续往网页推数据的一种常用办法，OrcBoard 的实时刷新就是用它 [O13]）[R18]。
- **成本**（查看日期 2026-12-06）：Zero Trust 免费档 0 美元，50 人以内，表里「零信任网络访问（ZTNA，即 Access）」写着 Included；按量付费档每人每月 7 美元 [R19]。每个账号免费带 1,000 条隧道 [R20]；Cloudflare 2021 年宣布隧道功能对任何组织免费 [R27]。另要一个域名的年费。

#### 3.2 ngrok

- **怎么挡外人**：网址在公网上。可以在 ngrok 那边加一道 OAuth 登录（Google、GitHub 等），能限定只放行列出的邮箱 [R26]。
- **谁看得到内容**：官方文档原话是「所有 HTTPS 端点都在 ngrok 的云服务上终止 TLS」（TLS 是 HTTPS 底下那层加密，「终止」就是在那里解开），也就是 ngrok 那里能看到明文；要做到 ngrok 看不到内容，得改用 TLS 端点，证书自己管 [R25]。价格表里只有按量付费档才有 TLS 端点 [R23]。
- **要不要存密码或密钥**：看板不用存；服务器上要存 ngrok 的凭据。
- **手机要不要装 App**：不用。
- **能不能拿到正规 HTTPS 证书**：能，用 ngrok 给的域名。免费档自动分配一个开发用域名，重启后保持不变 [R24]。
- **免费档的限制**：为了防钓鱼，免费档会在所有浏览器打开的网页前面插一张警告页（只对浏览器的 GET 请求；点过一次后 7 天内不再出现）[R24]；每月出站流量 1 GB [R24]；HTTP 请求额度 2 万次，OAuth 登录每月 3 个活跃账号 [R23]。
- **成本**（查看日期 2026-12-06）：Free 0 美元；Hobbyist 每月 10 美元，按年付合每月 8 美元（一年 96 美元）；Pay-as-you-go 基础费每月 20 美元 [R23]。

#### 3.3 Tailscale Funnel

Funnel 是 Tailscale 的另一个功能：把私有网络里的服务开放到公网，别人不装 Tailscale 也能打开 [R4]。

- **怎么挡外人**：网址对公网开放；Funnel 转发的请求不带 Tailscale 的身份信息头 [R2]，所以认人要看板自己做（见 2.2）。
- **谁看得到内容**：官方说 Funnel 的中转服务器不解密流量，TLS 在自己的设备上解开 [R4]。
- **要不要存密码或密钥**：Funnel 本身不用；看板要做登录就得存登录相关的东西（见 2.2）。
- **手机要不要装 App**：不用（服务器上要装 Tailscale）。
- **能不能拿到正规 HTTPS 证书**：能，用 `ts.net` 证书；前提是开 MagicDNS、开 HTTPS、在策略文件里给这台机器加 `funnel` 属性 [R4]。证书透明日志的问题同 1.1 [R3]。
- **限制**：还在测试阶段（beta）；只能用 443、8443、10000 三个端口；流量有带宽限制，不能调，官方没写具体数字 [R4]。
- **成本**：所有档位都能用 [R4]，Personal 档 0 美元 [R1]。

### 远程访问对比

| 做法 | 谁能打开网址 | 挡外人靠什么 | 看板要存的 | 手机装 App | 正规 HTTPS | 内容经过谁（明文） | 费用（2026-12-06） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Tailscale + serve | 只有加入私有网络的设备 | WireGuard 加密网络 + 可按身份头认人 | 无 | 要（Tailscale） | 能（ts.net，域名会公开登记） | 无（中转也不解密） | 0 美元（6 人内） |
| 自建 WireGuard | 只有配了密钥的设备 | WireGuard 密钥 | 无（手机存私钥） | 要（WireGuard） | 要自己想办法（域名 + DNS 验证，或手机装根证书） | 无 | 软件免费，可能要域名 |
| 反向代理 + OAuth2 Proxy / Authelia | 公网任何人 | 登录（第三方账号或密码 + 两步验证） | OAuth 密钥或密码哈希 | 不用 | 能（要域名、开端口） | 无（OAuth 只经过登录那一步） | 软件免费，要域名、公网地址 |
| 看板自己做登录 | 取决于叠在哪种做法上 | 看板自己的登录 | 密码哈希或通行密钥公钥 | 不用 | 取决于叠在哪种做法上 | 取决于叠在哪种做法上 | 开发工作量 |
| Cloudflare Tunnel + Access | 公网任何人能到登录页 | Cloudflare Access | 隧道凭据 | 不用 | 能（域名要托管在 Cloudflare） | Cloudflare（我推测，见上） | 0 美元（50 人内）+ 域名 |
| ngrok | 公网任何人 | ngrok 的 OAuth | ngrok 凭据 | 不用 | 能（ngrok 域名） | ngrok（HTTPS 端点） | 0 / 10 / 20 美元每月起 |
| Tailscale Funnel | 公网任何人 | 要看板自己做登录 | 看登录方式 | 不用 | 能（ts.net） | 无（中转不解密） | 0 美元，beta |

---

## 二、手机提醒：怎么往手机上推

### 1. 网页推送（Push API + Notifications API）

**是什么**：网页本身就能收推送，不用装 App。几个组成部分：

- **Service Worker**：浏览器替网页在后台留的一小段程序，网页关掉了它也能被唤醒，用来收推送、弹通知、做离线缓存 [S4]。
- **Push API**（W3C）：网页向浏览器申请一个推送订阅，得到一个推送地址 [S2]。
- **Notifications API**（WHATWG）：弹出通知 [S3]。
- **推送服务**：每家浏览器自己选、自己运营的转发服务器（Apple、Google、Mozilla 各有一套），网页开发者选不了 [G6]。
- 三份 IETF 标准管后台怎么发：RFC 8030 规定怎么把消息交给推送服务，推送服务会替暂时离线的手机存一段时间（存多久由 TTL 字段建议）[S7]；RFC 8291 规定消息怎么加密，让推送服务「无法查看、篡改、伪造」内容 [S8]；RFC 8292（VAPID）让看板后台用一对钥匙证明「我就是当初订阅的那台服务器」，订阅只认这一台 [S9]。

**要求什么**

- **HTTPS / 安全上下文**：必须有（见前提一节）[S2]、[S4]。
- **看板后台要存一把私钥**：VAPID 私钥 [S9]，丢了要换，换了所有设备要重新订阅（OrcBoard 的文档里写了这一条 [O7]）。
- **浏览器支持**（MDN 兼容性数据 [C1]）：Chrome 42、Edge 17、Firefox 44、Android 版 Firefox 48 起支持；Safari 16（macOS Ventura 起）；iOS/iPadOS 版 Safari 16.4 起，**只限加到主屏幕的网页**。Android 上的 Chrome 和三星浏览器只能从 Service Worker 弹通知 [C2]。

**iOS / iPadOS 的限制**

- **只有加到主屏幕的网页能收**：WebKit 官方博客 2023-02-16 宣布 iOS/iPadOS 16.4 给「主屏幕网页应用」加上网页推送，加到主屏幕的网页才可以申请通知权限 [W1]；Apple 开发者文档同样写的是「iOS 16.4 及以后的主屏幕网页应用」和「macOS 13 及以后 Safari 里的网页」[W3]。在 Safari 里直接打开的网页收不到。
- **申请权限必须由点按触发**：要在交办人直接点按的那一下里发起申请，系统才会弹出询问 [W1]、[W3]。
- **每条推送都必须弹出通知**：Safari 不支持「静默推送」，收到推送不立刻展示通知，Safari 会收回这个网站的通知权限 [W3]、[W2]。
- **不需要 Apple 开发者会员**：WebKit 和 Apple 开发者文档都明说不用加入 Apple Developer Program [W1]、[W3]。服务器如果限制出站地址，要放行 `*.push.apple.com` [W3]。
- **通知的样子**：和原生 App 一样出现在锁屏、通知中心、配对的 Apple Watch 上，也受专注模式管 [W1]。
- **之后的变化**：
  - iOS/iPadOS 18.4 加了 Declarative Web Push（声明式网页推送），同样只给加到主屏幕的网页 [W5]。它的推送消息里直接写好通知内容，不需要 Service Worker 也能弹出来 [W4]。
  - iOS/iPadOS 26 起，任何网站加到主屏幕都默认以网页应用方式打开，Safari 对「能不能安装」不再有任何要求；添加时可以关掉「作为网页 App 打开」[W6]。
  - 「必须先加到主屏幕」这一条：翻了 Safari 26 到 27.3 测试版的官方发布说明 [W7] 和 Safari 27.0 的 WebKit 介绍 [W8]，**没查到**放开的说法。
- **欧盟地区**：Apple 原计划在 iOS 17.4 里为配合欧盟《数字市场法》去掉欧盟的主屏幕网页应用，后来改口，继续提供，并说明主屏幕网页应用「继续直接构建在 WebKit 上」[W13]（这段话在 Apple 当时的开发者页面上，现行页面已经删掉，引用的是网页存档）。我推测：既然主屏幕网页应用保留了，欧盟地区的网页推送和其他地区一样。

**Android 的情况**

- Chrome、Android 版 Firefox、三星浏览器都支持网页推送 [C1]；兼容性数据里 Android 端没有「必须安装」的限制，在浏览器里正常打开的网页就能订阅。

**提醒内容会不会经过第三方**

- 会经过浏览器厂商的推送服务，但内容是端到端加密的 [S8]、[G6]。推送服务看得到的是「元数据」：什么时候发、多长、哪台服务器在给哪台设备发 [S8]、[S2]。

**费用**

- Apple 明说不需要开发者会员 [W1]。没查到哪家浏览器的推送服务对网页推送收费。

### 2. 第三方推送服务

共同点：看板后台往服务商发一个普通的 HTTPS 请求，服务商推到手机上的 App。这条路**不要求看板本身有 HTTPS**，手机上要装那家的 App。

#### 2.1 ntfy

- **怎么用**：往一个「频道」网址发 HTTP 请求就行，比如 `ntfy.sh/频道名` [N1]。
- **公共服务器 ntfy.sh**：不用注册，频道名就是密码，谁猜到就能读 [N3]；服务器日志里有频道名和 IP [N3]；消息默认缓存 12 小时 [N3]；ntfy.sh 上的所有消息还会再发一份到 Google 的 FCM，用来推给 Android [N3]。所以内容会经过 ntfy.sh 和 Google，是明文。
- **自己架**：开源，可以开账号权限，私用时官方建议把默认权限设成「全部拒绝」[N2]。iPhone 上的 ntfy App 要即时收到自架服务器的消息，需要经 ntfy.sh 转一下：自架服务器只把消息编号和频道网址的 SHA256 摘要发给 ntfy.sh，ntfy.sh 经 Firebase 交给 APNs 叫醒手机，App 再回自架服务器取内容，正文不经过 ntfy.sh [N2]。
- **端到端加密**：官方文档和 FAQ 都**没提**。
- **手机 App**：Android（Google Play、F-Droid）、iOS（App Store）[N1]。
- **费用**（查看日期 2026-12-06）：ntfy.sh 不注册免费用（官方档位接口给的免费额度是按 IP 计 250 条；接口没写时间单位，付费档首页写「每天 2,500 条」、接口里对应 2500，我推测免费的也是每天）[N4]；付费档 Supporter 每月 6 美元（按年合每月 5 美元），Pro 每月 12 美元（按年 10 美元），Business 每月 25 美元（按年 20 美元）[N4]；自己架免费。

#### 2.2 Pushover

- **怎么用**：往 `https://api.pushover.net/1/messages.json` 发 HTTPS 请求，带应用令牌和账号令牌 [N6]。
- **内容经过谁**：消息在 Pushover 服务器上是明文，只存到送达设备为止 [N7]；发往 iPhone、Android 时先用每台设备自己的钥匙加密，再交给 Apple、Google 的推送服务 [N7]。另外 iOS 和 Android App 支持端到端加密：发送时加 `encrypted=1`，用交办人在设备上生成的 256 位钥匙加密，Pushover 服务器看不到 [N6]。
- **手机 App**：要装 Pushover 的 App（iPhone/iPad、Android、电脑都有）[N5]。
- **费用**（查看日期 2026-12-06）：试用 30 天，之后每个平台一次性 4.99 美元；每个账号每月免费发 1 万条；团队版每人每月 5 美元 [N5]、[N6]。

#### 2.3 Telegram Bot

- **怎么用**：建一个机器人，后台调 Telegram 的 HTTP 接口给交办人发消息。默认情况下机器人给对方发消息不收费 [N8]；官方要求同一个对话里尽量不超过每秒一条 [N8]。
- **内容经过谁**：Telegram 官方 FAQ 说，只有「秘密聊天」是端到端加密，普通私聊和群聊是「服务器-客户端加密」，存在 Telegram 的云端 [N9]。我推测：机器人发来的提醒落在普通私聊里，Telegram 服务器能看到内容（没查到机器人能用秘密聊天的说法）。
- **手机 App**：要装 Telegram 并有账号。
- **费用**：0。

#### 2.4 Gotify

- **怎么用**：自己架的服务器，用普通的 HTTP 接口（REST）发消息，客户端用 WebSocket（一种保持长连接的办法）实时收 [N10]。
- **内容经过谁**：只在自己的服务器和手机之间，不经过第三方。
- **手机 App**：官方只列了 Android 客户端（Google Play、F-Droid）[N10]；**没查到**官方 iOS 客户端。Android 客户端说明里写着：要关掉电池优化，否则系统会把它杀掉，收不到通知 [N10b]。
- **牵连**：手机要能一直连到 Gotify 服务器，所以又回到第一节的远程访问问题。
- **费用**：自己架，免费。

### 3. 自己做原生 App（APNs / FCM）

**是什么**：专门写一个 iPhone App 或 Android App。推送走系统级的通道：iPhone 走 Apple 的 APNs，Android 一般走 Google 的 FCM。

- **iPhone**：推送功能（Push notifications）只给付费的 Apple Developer Program 会员（和企业会员），免费的开发者账号没有这项能力 [W15]。会员费每年 99 美元 [W14]。
- **Android**：FCM 不收费 [G7]。装自己的 App：用 ADB（电脑连手机装 App 的开发工具）装不需要开发者验证 [G8b]；Google 的开发者验证从 2026-09-30 起先在巴西、印尼、新加坡、泰国生效，2027 年扩到全球 [G8]；学生和爱好者可以用「限量分发」账号，最多 50 台设备，不收费、不用身份证件，正式分发账号要交 25 美元 [G8b]。
- **内容经过谁**：推送内容经过 Apple 或 Google；App 可以自己加密，在手机上由「通知服务扩展」解密后再显示，Apple 文档原话举的例子就是「解密一块加密数据」[W16]。
- **要求什么**：不依赖看板的 HTTPS（推送走系统通道）；但 App 打开后要看看板内容，照样要能连到服务器。
- **代价**：要另写、另维护一套 App。

### 手机提醒对比

| 做法 | 看板要不要 HTTPS | iPhone | Android | 手机装 App | 内容经过谁 | 费用（2026-12-06） |
| --- | --- | --- | --- | --- | --- | --- |
| 网页推送 | 要 | 16.4 起，只限加到主屏幕 | Chrome 等在浏览器里就能收 | 不用 | 浏览器厂商推送服务，内容加密，只见元数据 | 0 |
| ntfy.sh（公共） | 不要 | 有 App | 有 App | 要 | ntfy.sh、Google FCM（明文） | 免费；付费档每月 6–25 美元 |
| ntfy（自己架） | 不要 | 有 App（正文不经过 ntfy.sh） | 有 App | 要 | 自己的服务器（iPhone 叫醒时经 ntfy.sh、Firebase、APNs，只带编号） | 免费 |
| Pushover | 不要 | 有 App | 有 App | 要 | Pushover（明文，送达即删；可选端到端加密） | 每平台一次性 4.99 美元 |
| Telegram Bot | 不要 | 有 App | 有 App | 要 | Telegram 服务器（我推测明文） | 0 |
| Gotify | 不要 | 没查到官方 App | 有 App | 要 | 只在自己的服务器 | 免费 |
| 原生 App | 不要 | 要付费开发者会员 | FCM 免费；装 App 有验证规定 | 要（自己的） | Apple/Google，可自己加密 | iPhone 每年 99 美元 |

---

## 三、加到主屏幕：看板做成网页时能做到什么程度

先解释几个词：

- **Web App Manifest**（W3C）：网页附带的一份说明，写名字、图标、起始网址、怎么显示等，手机据此把网页装成像 App 的样子 [S5]。
- **显示模式**：规范定义了四种：`fullscreen`（全屏，浏览器的东西全藏掉）、`standalone`（独立窗口，像原生 App，没有地址栏，但保留状态栏等系统元素）、`minimal-ui`（独立窗口，加一点前进后退之类的按钮）、`browser`（默认，就是普通浏览器打开）[S5]。
- **离线**：靠 Service Worker 把页面存在手机上，断网也能打开 [S4]。看板的数据在服务器上，我推测离线最多能显示「上次看到的样子」，不能管。
- **角标**（Badging API）：在主屏幕图标上显示数字。
- **后台同步**（Background Sync）：网页关掉后，等网络恢复再把没发出去的请求补发；**定期后台同步**（Periodic Background Sync）是定时在后台拉数据。

### iOS / iPadOS

- **怎么加**：在 Safari 里点「分享 → 添加到主屏幕」。浏览器不会主动弹出安装提示：Safari 不支持 `beforeinstallprompt`（网页自己做「安装」按钮用的事件）[C6]。iOS 16.4 起第三方浏览器也可以提供「添加到主屏幕」[W1]。iOS 26 起任何网站加到主屏幕都默认以网页应用方式打开，「能不能安装」不再有任何要求；Manifest 仍然有用，比如图标会用它的 [W6]。
- **显示模式**：支持 `standalone` 和 `browser`；`fullscreen` 和 `minimal-ui` 不支持 [C7]。
- **离线**：Service Worker 从 iOS 11.3 起支持 [C8]。
- **推送**：16.4 起，只限加到主屏幕（见第二节）[W1]。
- **角标**：16.4 起主屏幕网页应用支持；显示角标的权限和其他 App 一样，在系统通知设置里管 [W1]、[W3]。
- **屏幕常亮**：18.4 起主屏幕网页应用可以用 Screen Wake Lock 不让屏幕变暗锁屏 [W5]。
- **后台同步、定期后台同步**：都不支持 [C4]、[C5]。
- **存储会不会被清**：
  - 主屏幕网页应用的数据和 Safari 是隔开的 [W10]。iOS/iPadOS 17.2 起，添加到主屏幕的那一刻会把 Safari 里这个网站的 cookie 复制过去，包括登录状态，但只认 cookie，别的存储不复制 [W12]。之后两边各管各的。
  - Safari 有一条「7 天不用就清掉网站用脚本写的存储」的规定；主屏幕网页应用不受这条约束，WebKit 官方原话是这个域名「总是被跳过」[W10]，2020 年的公告也说主屏幕网页应用有自己的使用天数计数，「不预期它的数据被删」[W9]。
  - 空间配额和在浏览器里打开时一样；默认是「尽力保存」模式，空间紧张时按「最久没用的网站先删」整站清掉；网站可以申请持久保存，WebKit 按启发规则批准，规则之一就是「是不是作为主屏幕网页应用打开」[W11]。
- **欧盟地区**：主屏幕网页应用保留，基于 WebKit（见第二节）[W13]。

### Android

- **怎么装**：Chrome 在满足条件时允许安装：用 HTTPS；Manifest 里有名字、192 和 512 像素的图标、起始网址、显示模式是 `fullscreen`/`standalone`/`minimal-ui`/`window-controls-overlay` 之一；交办人至少点过一次页面、看了至少 30 秒 [G2]。满足后会触发 `beforeinstallprompt`，网页可以自己放「安装」按钮 [G2]、[C6]。
- **装出来是什么**：Chrome 会生成并安装一个 WebAPK（Android 安装包），出现在 App 列表和系统的应用设置里，作用范围内的链接会直接用它打开，不进浏览器 [G3]。这篇官方文章说别的 Android 浏览器「还在做」[G3]，文章没有写更新日期，这句可能已经过时。
- **显示模式**：四种都支持 [C7]。
- **离线**：Service Worker 支持 [C8]。
- **推送**：不装也能收（见第二节）[C1]。
- **角标**：Badging API 在 Android 上不支持；装好的网页应用有未读通知时，Android 会自动在图标上显示一个点 [G1]、[C3]。
- **后台同步**：Chrome 49 起支持 [C4]。定期后台同步：Chrome 80 起支持 [C5]，只有安装后才能用，而且网站的「参与度」分数大于零才会触发，多久触发一次由浏览器定 [G4]。
- **存储**：Chromium 系浏览器不弹询问，按启发规则自动批准或拒绝持久保存，规则包括参与度高不高、有没有安装或加书签、有没有通知权限 [G5]。

### iOS 和 Android 对比

| 能力 | iOS / iPadOS | Android（Chrome） |
| --- | --- | --- |
| 怎么加 | 手动「分享 → 添加到主屏幕」，没有安装提示 | 满足条件后可安装，网页可自己放安装按钮 |
| 前提 | iOS 26 起无要求 | HTTPS + Manifest 必填项 + 至少一次点按和 30 秒浏览 |
| 显示模式 | `standalone`、`browser` | 四种都支持 |
| 推送 | 只限加到主屏幕（16.4 起） | 不装也能收 |
| 角标 | 支持（16.4 起） | 不支持接口，系统自动显示未读点 |
| 后台同步 | 不支持 | 支持；定期同步要先安装 |
| 存储 | 和 Safari 隔开；不受 7 天清理；持久保存有利 | 按参与度、是否安装、通知权限自动批准持久保存 |
| 欧盟 | 保留，基于 WebKit | 没查到特殊规定 |

---

## 四、OrcBoard 现在的做法（只是一个参考点）

以下按 OrcBoard 仓库 commit `405325a` 的内容写。

**远程访问：只走 `tailscale serve`，按设备放行，没有登录页**

- 看板只听本机回环地址，不对局域网或公网开端口 [O1]、[O4]。手机、平板经 `tailscale serve` 访问 [O1]。
- 带任何转发头的请求都算远程请求，三条都满足才放行：恰好一个来源地址、这个地址在设备名单里、访问的主机名在名单里；名单文件不进仓库，每次请求重读，读不到就一个远程请求都不放 [O1]、[O4]。
- 按设备认，不按人认：同一个人的几台设备通常登同一个账号，身份头分不出是哪台 [O1]。理由是 `tailscale serve` 转发前会删掉客户端自带的转发头、改写成这条连接的真实来源地址，而这个地址由设备的 WireGuard 密钥决定，别的设备冒充不了 [O2]。
- 误开 Funnel 也不出事：公网来的地址不在名单里，照样拒绝 [O1]。
- 远程能看、能答题、能发消息，但不能做会关窗口、停进程的清理等操作 [O3]。
- 跑看板的电脑合盖或睡眠时，手机就打不开 [O2b]。
- 它自己写下的前提：「不带转发头 = 本机 = 全部权限」，这套放行办法离不开 `tailscale serve` 改写转发头，换掉它就要重新设计 [O1]。

**手机提醒：两条路同时开着**

- **自己发网页推送**：后台用本机的 VAPID 钥匙，按 RFC 8291 加密、RFC 8292 签名 [O7]。钥匙文件权限必须是只有自己能读写，换钥匙后所有设备要重新开通知 [O7]。保存订阅时只接受几家已知的推送服务地址（Apple、Google、Mozilla、Microsoft）[O7]。后台每 30 秒看一轮：任一设备正开着看板时不推，夜里不推，一轮里多件合成一条，两条之间至少隔 10 分钟 [O7b]。
- **另外经 ntfy.sh 发一句**：「待交办人决定的事」等满 2 小时没看过才推，每天最多 3 条；标题不带项目名、仓库名、工单号；频道名不写进任何文件和日志，发送前临时取 [O8]。代码里发往的就是公共服务器 `https://ntfy.sh/` [O9]。服务重启后补报中断情况时，ntfy 和网页推送各发一条 [O10]。
- 两条路都在服务启动时开起来 [O11]。

**加到主屏幕**

- Manifest 写的是 `standalone` 显示模式 [O5]。
- Service Worker 只管通知，不拦请求、不做缓存 [O6]，所以没有离线能力。
- iPhone 不是从主屏幕图标打开时，首页只提示「从主屏图标打开看板后才能开启通知」；开通知必须由点按发起 [O12]、[O7c]。

换句话说，OrcBoard 选的是「私有网络 + 网页推送 + 公共 ntfy」的组合。这里只记它怎么做，不代表新项目要这么做。

---

## 五、几个问题之间怎么牵连

- **HTTPS 是连接点**：网页推送、Service Worker、通知权限、通行密钥都要安全上下文 [S1]、[S2]、[S4]、[S6]。拿不到正规 HTTPS 的远程访问做法（例如自建 WireGuard 直接用 IP），就拿不到网页推送、主屏幕离线和通行密钥，除非另外解决证书。
- **iPhone 网页推送是一条链**：要 iOS 16.4 以上 → 要先加到主屏幕 → 要 HTTPS [W1]、[S2]。三环缺一环，iPhone 上就只能用第三方推送服务或原生 App。
- **通行密钥要域名**：IP 地址不行 [S6]。Tailscale 的 `ts.net` 名字、自己的域名、隧道服务给的域名都是域名；自建 WireGuard 直接用 IP 就用不了。
- **内容经过谁，有两层**：看板内容本身（包括终端输出）在 Cloudflare Tunnel（我推测）和 ngrok 的 HTTPS 端点上会以明文经过服务商 [R21]、[R25]，Tailscale（含 Funnel）不会 [R5]、[R4]。提醒内容这一层，网页推送是加密的 [S8]，ntfy.sh、Telegram 是明文（Telegram 那条是我推测）[N3]、[N9]，Pushover 默认明文、可选端到端加密 [N6]、[N7]。
- **第三方推送不依赖看板 HTTPS**：这类服务是看板后台主动往外发，和手机怎么打开看板无关。所以「远程访问拿不到 HTTPS」和「要提醒」可以靠第三方推送服务同时成立，代价是多装一个 App、内容多一个经手方。
- **私有网络的代价在手机上**：要装 App，而且手机同一时间只能开一个 VPN [R7]。
- **公网开放的代价在登录上**：看板要能「管」终端，网址对公网开放时，挡外人只剩登录这一关。
- **主屏幕和登录会互相影响**：iPhone 上主屏幕网页应用的存储和 Safari 隔开，只在添加那一刻复制一次 cookie [W12]。我推测：在 Safari 里登录后再加到主屏幕，登录状态能带过去；之后登录过期，要在主屏幕应用里重新登录。
- **域名名字会公开**：Tailscale 的 HTTPS 证书和任何公开签发的证书一样会登记进证书透明日志，域名里有什么都会被看到 [R3]。
- **Quick Tunnels 不支持 SSE** [R18]：如果看板的实时刷新用 SSE，不带域名的 Cloudflare 临时隧道用不了。

---

## 六、要交办人定的事

只列问题和每个选项的代价，不给建议。

1. **看板网址要不要让公网打得开？**
   - 只在私有网络里：手机要装 VPN App，同一时间只能开一个 VPN；公网上没人碰得到看板。
   - 对公网开放、加登录：手机不用装 App；挡外人全靠登录这一关，登录要么交给现成程序（要配、要更新），要么看板自己写。
   - 走隧道服务：服务器不开端口；多一家服务商，部分服务商能看到看板内容的明文。
2. **能不能接受看板内容（含终端输出）以明文经过第三方？** 能接受，Cloudflare、ngrok 这类都可以选；不能接受，只剩私有网络、自己的反向代理、Funnel，或 ngrok 按量付费档的 TLS 端点（证书自己管）。
3. **手机提醒走哪条？**
   - 网页推送：不用装 App、内容加密；要 HTTPS，iPhone 还要加到主屏幕。
   - 第三方推送服务：不依赖看板 HTTPS；要装那家 App，内容多一个经手方（自架 ntfy 或 Gotify 除外，Gotify 没查到官方 iOS 客户端）。
   - 原生 App：推送走系统通道、能自己加密；要多维护一套 App，iPhone 每年 99 美元。
   - 也可以几条同时开（OrcBoard 就是网页推送加 ntfy 两条）：代价是两套规则要维护，可能重复提醒。
4. **要不要有一个自己的域名？** 反向代理、Cloudflare Tunnel、自建 WireGuard 拿正规证书都要域名，每年要付费；Tailscale 和 ngrok 用它们给的域名，不用自己买，但名字由它们定（Tailscale 的会公开登记）。
5. **如果对公网开放，登录用什么？** 第三方账号（Google、GitHub）：不存密码，但依赖那家账号；密码加两步验证：要存密码哈希，交办人要记密码；通行密钥：只存公钥、防钓鱼，但网址必须是 HTTPS 域名。

---

## 出处

全部于 2026-12-06 查看。

### 规范和兼容性数据

- [S1] W3C Secure Contexts（候选推荐草案，2023-11-10），§3.1「Is origin potentially trustworthy?」：https://www.w3.org/TR/secure-contexts/
- [S2] W3C Push API（工作草案，2026-11-21）：https://www.w3.org/TR/push-api/
- [S3] WHATWG Notifications API（2026-11-12 更新）：https://notifications.spec.whatwg.org/
- [S4] W3C Service Workers（候选推荐草案，2026-11-23）：https://www.w3.org/TR/service-workers/
- [S5] W3C Web Application Manifest（工作草案，2026-12-04），§6 Display modes：https://www.w3.org/TR/appmanifest/
- [S6] W3C Web Authentication Level 3（推荐标准，2026-08-25）：https://www.w3.org/TR/webauthn-3/
- [S7] IETF RFC 8030 Generic Event Delivery Using HTTP Push（2016-12）：https://www.rfc-editor.org/rfc/rfc8030.html
- [S8] IETF RFC 8291 Message Encryption for Web Push（2017-11）：https://www.rfc-editor.org/rfc/rfc8291.html
- [S9] IETF RFC 8292 VAPID for Web Push（2017-11）：https://www.rfc-editor.org/rfc/rfc8292.html
- MDN 浏览器兼容性数据（mdn/browser-compat-data，commit `281833962b094fd19558aaecbeedead57641f395`）：
  - [C1] PushManager：https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/PushManager.json
  - [C2] Notification（含 secure_context_required）：https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/Notification.json
  - [C3] Navigator.setAppBadge：https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/Navigator.json
  - [C4] SyncManager：https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/SyncManager.json
  - [C5] PeriodicSyncManager：https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/PeriodicSyncManager.json
  - [C6] BeforeInstallPromptEvent：https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/BeforeInstallPromptEvent.json
  - [C7] Manifest display：https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/manifests/webapp/display.json
  - [C8] ServiceWorker：https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/ServiceWorker.json

### Apple / WebKit

- [W1] WebKit 博客「Web Push for Web Apps on iOS and iPadOS」（2023-02-16）：https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- [W2] WebKit 博客「Meet Web Push」（2022-06-07）：https://webkit.org/blog/12945/meet-web-push/
- [W3] Apple Developer「Sending web push notifications in web apps and browsers」：https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers
- [W4] WebKit 博客「Meet Declarative Web Push」（2025-03-27）：https://webkit.org/blog/16535/meet-declarative-web-push/
- [W5] WebKit 博客「WebKit Features in Safari 18.4」（2025-03-31）：https://webkit.org/blog/16574/webkit-features-in-safari-18-4/
- [W6] WebKit 博客「WebKit Features in Safari 26.0」（2025-09-15），「Every site can be a web app on iOS and iPadOS」一节：https://webkit.org/blog/17333/webkit-features-in-safari-26-0/
- [W7] Apple Safari 发布说明（查了 26、26.1–26.6、27、27.1、27.2、27.3 测试版）：https://developer.apple.com/documentation/safari-release-notes
- [W8] WebKit 博客「WebKit Features for Safari 27.0」（2026-09-17）：https://webkit.org/blog/18325/webkit-features-for-safari-27-0/
- [W9] WebKit 博客「Full Third-Party Cookie Blocking and More」（2020-03-24）：https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/
- [W10] WebKit「Tracking Prevention in WebKit」：https://webkit.org/tracking-prevention/
- [W11] WebKit 博客「Updates to Storage Policy」（2023-08-10）：https://webkit.org/blog/14403/updates-to-storage-policy/
- [W12] WebKit 博客「WebKit Features in Safari 17.2」：https://webkit.org/blog/14787/webkit-features-in-safari-17-2/
- [W13] Apple Developer「Update on apps distributed in the European Union」，2024-03-05 网页存档（现行页面已无这一节）：https://web.archive.org/web/20240305235046/https://developer.apple.com/support/dma-and-apps-in-the-eu/
- [W14] Apple Developer Program：https://developer.apple.com/programs/
- [W15] Apple「Supported capabilities (iOS)」，Push notifications 一行：https://developer.apple.com/help/account/reference/supported-capabilities-ios
- [W16] Apple Developer「UNNotificationServiceExtension」：https://developer.apple.com/documentation/usernotifications/unnotificationserviceextension
- [W17] Apple Developer「Passkeys」：https://developer.apple.com/passkeys/
- [W18] Apple 支持「Trust manually installed certificate profiles」：https://support.apple.com/en-us/102390

### Google / Chrome / Android

- [G1] Chrome for Developers「Badging API」：https://developer.chrome.com/docs/capabilities/web-apis/badging-api
- [G2] web.dev「What does it take to be installable?」：https://web.dev/articles/install-criteria
- [G3] web.dev「WebAPKs on Android」：https://web.dev/articles/webapks
- [G4] Chrome for Developers「Periodic Background Sync」：https://developer.chrome.com/docs/capabilities/periodic-background-sync
- [G5] web.dev「Persistent storage」：https://web.dev/articles/persistent-storage
- [G6] web.dev「Push notifications overview」：https://web.dev/articles/push-notifications-overview
- [G7] Firebase 价格页：https://firebase.google.com/pricing
- [G8] Android developer verification：https://developer.android.com/developer-verification
- [G8b] Android developer verification FAQ：https://developer.android.com/developer-verification/guides/faq
- [G9] Google for Developers「Passkeys」：https://developers.google.com/identity/passkeys

### 远程访问

- [R1] Tailscale 价格页：https://tailscale.com/pricing
- [R2] Tailscale「Tailscale Serve」（2026-01-20 核验）：https://tailscale.com/kb/1312/serve
- [R3] Tailscale「Enabling HTTPS」（2025-12-10 核验）：https://tailscale.com/kb/1153/enabling-https
- [R4] Tailscale「Tailscale Funnel」（2026-01-20 核验）：https://tailscale.com/kb/1223/funnel
- [R5] Tailscale「DERP servers」（2026-01-21 核验）：https://tailscale.com/kb/1232/derp-servers
- [R6] Tailscale「Install Tailscale on iOS」（2025-02-21 核验）：https://tailscale.com/kb/1020/install-ios
- [R7] Tailscale FAQ「Can I use Tailscale alongside other VPNs?」（2026-01-12 核验）：https://tailscale.com/docs/reference/faq/other-vpns
- [R8] WireGuard「Installation」：https://www.wireguard.com/install/
- [R9] WireGuard「Quick Start」：https://www.wireguard.com/quickstart/
- [R10] Headscale 功能清单和客户端支持：https://github.com/juanfont/headscale/blob/9597398856d5812bef8a4199c9733626fd07ba99/docs/about/features.md#L44-L45 、https://github.com/juanfont/headscale/blob/9597398856d5812bef8a4199c9733626fd07ba99/docs/about/clients.md#L7-L16
- [R11] Caddy「Automatic HTTPS」：https://caddyserver.com/docs/automatic-https
- [R12] Let's Encrypt「Challenge Types」（2026-02-12 更新）：https://letsencrypt.org/docs/challenge-types/
- [R13] Let's Encrypt「6-day and IP Address Certificates are Generally Available」（2026-01-15）：https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability
- [R14] OAuth2 Proxy 文档首页（7.15.x）：https://oauth2-proxy.github.io/oauth2-proxy/
- [R14b] OAuth2 Proxy「Configuration Overview」：https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview
- [R15] Authelia「Introduction」：https://www.authelia.com/overview/prologue/introduction/
- [R15b] Authelia「Supported Proxies」：https://www.authelia.com/overview/prologue/supported-proxies/
- [R15c] Authelia「Security Key / Passkeys」：https://www.authelia.com/overview/authentication/security-key/
- [R15d] Authelia「File」认证后端：https://www.authelia.com/configuration/first-factor/file/
- [R16] Cloudflare「Cloudflare Tunnel」（2026-11-18 更新）：https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/
- [R17] Cloudflare「Create a tunnel (dashboard)」（2026-06-23 更新）：https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/
- [R18] Cloudflare「Quick Tunnels」（2026-12-03 更新）：https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/
- [R19] Cloudflare Zero Trust 价格页：https://www.cloudflare.com/plans/zero-trust-services/ （文字版 https://www.cloudflare.com/plans/sase-zero-trust.md ）
- [R20] Cloudflare「Tunnels for Platforms」（2026-10-16 更新）：https://developers.cloudflare.com/tunnel/features/tunnels-for-platforms/
- [R21] Cloudflare SSL/TLS「Get started」（2026-05-06 更新）：https://developers.cloudflare.com/ssl/get-started/
- [R22] Cloudflare「One-time PIN login」（2026-08-31 更新）：https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/
- [R23] ngrok 价格页：https://ngrok.com/pricing
- [R24] ngrok「Free Plan Limits」：https://ngrok.com/docs/pricing-limits/free-plan-limits/
- [R25] ngrok「TLS Termination」：https://ngrok.com/docs/universal-gateway/tls-termination
- [R26] ngrok「OAuth action」：https://ngrok.com/docs/traffic-policy/actions/oauth
- [R27] Cloudflare 博客「A Boring Announcement: Free Tunnels for Everyone」（2021-04-15）：https://blog.cloudflare.com/tunnel-for-everyone

### 推送服务

- [N1] ntfy 文档首页：https://docs.ntfy.sh/
- [N2] ntfy「Configuration」（iOS 即时通知、权限控制两节）：https://docs.ntfy.sh/config/
- [N3] ntfy「FAQ」：https://docs.ntfy.sh/faq/
- [N4] ntfy 价格（首页 Pricing 一节）：https://ntfy.sh/ ；档位接口：https://ntfy.sh/v1/tiers
- [N5] Pushover 价格页：https://pushover.net/pricing
- [N6] Pushover API：https://pushover.net/api
- [N7] Pushover 支持「Are messages/notifications encrypted?」：https://support.pushover.net/i46-are-messages-notifications-encrypted
- [N8] Telegram「Bots FAQ」：https://core.telegram.org/bots/faq
- [N9] Telegram「FAQ」（秘密聊天、云聊天加密）：https://telegram.org/faq
- [N10] Gotify 官网：https://gotify.net/
- [N10b] gotify/android README：https://github.com/gotify/android/blob/211682fddee06bc1b53e9980c8ec9ad72409685b/README.md#L22-L24

### OrcBoard（commit `405325a7840ad9afaa2960f90a5144d6df2a082d`）

- [O1] ADR 0004 远程访问：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/adr/0004-remote-access-tailscale-serve.md#L1-L40
- [O2] 远程访问文档，原理和来源为什么伪造不了：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/remote-access.md#L5-L22
- [O2b] 远程访问文档，不可用的情况：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/remote-access.md#L39-L42
- [O3] 远程访问文档，远程能做什么：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/remote-access.md#L24-L35
- [O4] 放行代码：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/web/access.py#L10-L81
- [O5] Manifest：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/ui/public/manifest.webmanifest#L1-L29
- [O6] Service Worker：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/ui/public/sw.js#L1-L78
- [O7] 网页推送文档，钥匙和订阅：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/web-push.md#L1-L23
- [O7b] 网页推送文档，推送规则：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/web-push.md#L25-L40
- [O7c] 网页推送文档，怎么开怎么关：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/web-push.md#L46-L54
- [O8] ntfy 提醒文档：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/owner-nudge.md#L1-L25
- [O9] ntfy 发送代码：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/act/owner_nudge.py#L29 、https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/act/owner_nudge.py#L189-L240
- [O10] 重启后补报：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/act/lead_wake.py#L285-L299
- [O11] 服务启动时开两条推送：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/web/app.py#L258-L281
- [O12] 本设备推送状态判断：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/ui/src/api/push-device.ts#L8-L13
- [O13] 实时刷新用 SSE（EventSource）：https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/ui/src/api/events.ts#L310

[C1]: https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/PushManager.json
[C2]: https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/Notification.json
[C3]: https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/Navigator.json
[C4]: https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/SyncManager.json
[C5]: https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/PeriodicSyncManager.json
[C6]: https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/BeforeInstallPromptEvent.json
[C7]: https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/manifests/webapp/display.json
[C8]: https://github.com/mdn/browser-compat-data/blob/281833962b094fd19558aaecbeedead57641f395/api/ServiceWorker.json
[G1]: https://developer.chrome.com/docs/capabilities/web-apis/badging-api
[G2]: https://web.dev/articles/install-criteria
[G3]: https://web.dev/articles/webapks
[G4]: https://developer.chrome.com/docs/capabilities/periodic-background-sync
[G5]: https://web.dev/articles/persistent-storage
[G6]: https://web.dev/articles/push-notifications-overview
[G7]: https://firebase.google.com/pricing
[G8]: https://developer.android.com/developer-verification
[G8b]: https://developer.android.com/developer-verification/guides/faq
[G9]: https://developers.google.com/identity/passkeys
[N1]: https://docs.ntfy.sh/
[N2]: https://docs.ntfy.sh/config/
[N3]: https://docs.ntfy.sh/faq/
[N4]: https://ntfy.sh/
[N5]: https://pushover.net/pricing
[N6]: https://pushover.net/api
[N7]: https://support.pushover.net/i46-are-messages-notifications-encrypted
[N8]: https://core.telegram.org/bots/faq
[N9]: https://telegram.org/faq
[N10]: https://gotify.net/
[N10b]: https://github.com/gotify/android/blob/211682fddee06bc1b53e9980c8ec9ad72409685b/README.md#L22-L24
[O1]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/adr/0004-remote-access-tailscale-serve.md#L1-L40
[O2]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/remote-access.md#L5-L22
[O2b]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/remote-access.md#L39-L42
[O3]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/remote-access.md#L24-L35
[O4]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/web/access.py#L10-L81
[O5]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/ui/public/manifest.webmanifest#L1-L29
[O6]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/ui/public/sw.js#L1-L78
[O7]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/web-push.md#L1-L23
[O7b]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/web-push.md#L25-L40
[O7c]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/web-push.md#L46-L54
[O8]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/docs/owner-nudge.md#L1-L25
[O9]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/act/owner_nudge.py#L29
[O10]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/act/lead_wake.py#L285-L299
[O11]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/web/app.py#L258-L281
[O12]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/ui/src/api/push-device.ts#L8-L13
[O13]: https://github.com/ng-technology-llc/OrcBoard/blob/405325a7840ad9afaa2960f90a5144d6df2a082d/ui/src/api/events.ts#L310
[R1]: https://tailscale.com/pricing
[R2]: https://tailscale.com/kb/1312/serve
[R3]: https://tailscale.com/kb/1153/enabling-https
[R4]: https://tailscale.com/kb/1223/funnel
[R5]: https://tailscale.com/kb/1232/derp-servers
[R6]: https://tailscale.com/kb/1020/install-ios
[R7]: https://tailscale.com/docs/reference/faq/other-vpns
[R8]: https://www.wireguard.com/install/
[R9]: https://www.wireguard.com/quickstart/
[R10]: https://github.com/juanfont/headscale/blob/9597398856d5812bef8a4199c9733626fd07ba99/docs/about/features.md#L44-L45
[R11]: https://caddyserver.com/docs/automatic-https
[R12]: https://letsencrypt.org/docs/challenge-types/
[R13]: https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability
[R14]: https://oauth2-proxy.github.io/oauth2-proxy/
[R14b]: https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview
[R15]: https://www.authelia.com/overview/prologue/introduction/
[R15b]: https://www.authelia.com/overview/prologue/supported-proxies/
[R15c]: https://www.authelia.com/overview/authentication/security-key/
[R15d]: https://www.authelia.com/configuration/first-factor/file/
[R16]: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/
[R17]: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/
[R18]: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/
[R19]: https://www.cloudflare.com/plans/zero-trust-services/
[R20]: https://developers.cloudflare.com/tunnel/features/tunnels-for-platforms/
[R21]: https://developers.cloudflare.com/ssl/get-started/
[R22]: https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/
[R23]: https://ngrok.com/pricing
[R24]: https://ngrok.com/docs/pricing-limits/free-plan-limits/
[R25]: https://ngrok.com/docs/universal-gateway/tls-termination
[R26]: https://ngrok.com/docs/traffic-policy/actions/oauth
[R27]: https://blog.cloudflare.com/tunnel-for-everyone
[S1]: https://www.w3.org/TR/secure-contexts/
[S2]: https://www.w3.org/TR/push-api/
[S3]: https://notifications.spec.whatwg.org/
[S4]: https://www.w3.org/TR/service-workers/
[S5]: https://www.w3.org/TR/appmanifest/
[S6]: https://www.w3.org/TR/webauthn-3/
[S7]: https://www.rfc-editor.org/rfc/rfc8030.html
[S8]: https://www.rfc-editor.org/rfc/rfc8291.html
[S9]: https://www.rfc-editor.org/rfc/rfc8292.html
[W1]: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
[W2]: https://webkit.org/blog/12945/meet-web-push/
[W3]: https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers
[W4]: https://webkit.org/blog/16535/meet-declarative-web-push/
[W5]: https://webkit.org/blog/16574/webkit-features-in-safari-18-4/
[W6]: https://webkit.org/blog/17333/webkit-features-in-safari-26-0/
[W7]: https://developer.apple.com/documentation/safari-release-notes
[W8]: https://webkit.org/blog/18325/webkit-features-for-safari-27-0/
[W9]: https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/
[W10]: https://webkit.org/tracking-prevention/
[W11]: https://webkit.org/blog/14403/updates-to-storage-policy/
[W12]: https://webkit.org/blog/14787/webkit-features-in-safari-17-2/
[W13]: https://web.archive.org/web/20240305235046/https://developer.apple.com/support/dma-and-apps-in-the-eu/
[W14]: https://developer.apple.com/programs/
[W15]: https://developer.apple.com/help/account/reference/supported-capabilities-ios
[W16]: https://developer.apple.com/documentation/usernotifications/unnotificationserviceextension
[W17]: https://developer.apple.com/passkeys/
[W18]: https://support.apple.com/en-us/102390
