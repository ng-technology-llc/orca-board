# Herdr 新版（app + herdr-core）mod 开发规范摘要

> 背景资料：这是当初考虑在 Herdr app 上写 mod 时整理的，mod 路线后来放弃了，见 [ADR 0001](../adr/0001-core-without-herdr-app.md)。

整理日期：2026-12-05。来源：`herdrdev/herdr-app` 仓库的 `defaults/AGENTS.md`（app 每次启动写进 `~/.config/herdr-app/AGENTS.md` 的官方 mod 手册）、`docs/mods.md`、`docs/security.md`、`CONTRIBUTING.md`；`herdrdev/herdr-core` 的 `CONTRIBUTING.md`。

## 结构

- core 不收插件，故意不做（"We don't add per-agent integrations or hooks"）。能扩展的只有 app 的 mod 和 layout。
- mod 是一个文件夹：`~/.config/herdr-app/mods/<name>/`
  - `main.js`：界面，默认导出一个继承 `View` 的类
  - `link.js`：可选，处理终端里点到的链接或路径（导出 `handleLink`）
  - `mod.json`：首次停靠位置 `place`（left/right/top/bottom/none）、`size`、`focusable`、`palette`（往命令面板加命令）、`link_handlers`
  - 其余 `*.js`、`*.svg` 图标
- layout 是 `layouts/<name>.json`，负责整个窗口的排布和外观，可以引用 mod。

## 用什么写

- JavaScript + gpui-kit：脚本只描述 GPUI 元素，由 Rust 原生绘制。
- **不能用** HTML、CSS、web view、Node API、`setTimeout`/`setInterval`、顶层 `await`；不能画到自己的块外面（要弹窗走 overlay）；不能改终端本身怎么画字；运行时不能读或改别的 mod。
- 以 `gpui-kit.d.ts`、`herdr.d.ts` 两个类型文件为准，每次启动按当前版本重写。

## 能拿到什么（`herdr` 模块）

- 实时数据：`spaces()`、`agents()`（状态、所在 space/tab）、`terminals()`、`machines()`、`focused()`、`theme()`、`settings()`、`commands()`。数据一变 `render` 会自动重跑，**不要轮询这些**。
- 动作：`run(command, args)` 执行任意 app 命令；`openOverlay` 开对话框、弹窗、浮动窗口；`notify` 发通知（点击可执行命令）。
- 机器：`exec(cmd, args, {cwd, on, timeout})` 在本机或远程机器上跑程序；`hc(args)` 直接调 herdr-core；`fetch` 联网。
- 文件：`readTextFile`、`writeTextFile`（只能写 app home 下）、`watchFolder`。
- 状态：`localStorage`（同 mod 共享）、`shared/setShared`（所有 mod 共享）。
- 其他：`setBadge`（macOS Dock 角标）、`setWindowTitle`、`playSound`、`pickFolder/pickFiles`。

## 必须遵守的写法

- `init(props, cx)` 只跑一次；`render(cx)` 描述界面。
- **不要把 `cx` 存起来以后用**，每个回调都会拿到自己的 `cx`。
- 定时用 `cx.timer`，异步用 `cx.spawn`，慢操作走 `exec` 或 `fetch`。
- 模块顶层代码会被所有副本共享，实例状态放在 `init` 里。
- 动画用原生的 `.frames()`、`.spin()`、`.loop()`、`.transition()`，**不要用定时器刷新**：每次重绘都会重画整个窗口，很费电。
- 窗口隐藏时定时器还会继续跑：要看 `window()?.visible`，不可见就暂停。
- 用 `theme()` 里的颜色，跟随用户的主题。
- 可选 `async close(cx)` 做清理，最多 250 ms。
- 一个 mod 只做一件事。不改官方自带的 mod，要改先 `mod.clone` 复制一份。

## 检查

- `herdr-app check <mod 目录>`：加载并渲染一次，不通过就会以非零码退出并给出原因。每次改完都要跑，跑过了也要在窗口里实际看一眼。
- `init()` 在检查时也会真跑：启动辅助进程或写文件之前先 `if (checking()) return;`。
- `herdr-app shot` 截取当前窗口，方便调样式；`herdr-app status` 看报错。
- 保存即热重载；文件坏了会保留上一个能用的版本。紧急恢复键 `ctrl-alt-shift-escape`。

## 上架（herdr.dev/mods）

- 放进 GitHub 公开仓库，一个 mod 一个文件夹（只含 `mods/<name>/`，可带 `keys.json`）。
- 写 `RECIPE.md`：别的 AI 拿着空文件夹能照着从零做出来的说明，按 名称 + 简介 + 截图 → 看到什么 → 怎么交互（各种 agent 状态的表现）→ 由什么组成 的顺序写。
- 放一张 `preview.png` 截图。
- 仓库加话题 `herdr-mod`（布局用 `herdr-layout`），一小时内收录。
- 不审核、不收费；别人通常是让自己的 AI 读完 recipe 复制安装，安装前会被提醒你的 mod 是否联网、跑程序、读自己文件夹以外的文件。

## 安全与官方态度

- mod 等同可信代码，没有沙箱，也没有逐项授权：能以用户身份跑程序、联网、读文件、操作远程机器。
- 官方对需求的态度：mod 能做到的功能，提 issue 会被关掉，自带 mod 只收修复。只有「mod 做不到」（缺 API、缺事件、缺设置）才去提 issue。
- mod API 锁在 `api/` 和 `api/released/` 下：破坏性变更 CI 直接不过，需要维护者单独批准。所以 mod 接口比 core 稳。
