# OMP Pocket

**简体中文** · [English](README.en.md) · [Mac 安装](docs/INSTALL.md) · [Ubuntu / WSL2](#让手机接上你的电脑) · [使用手册](docs/USAGE.md) · [更新记录](docs/RELEASE.md)

刚到电梯口，OMP 问「要补条测试吗？」

**掏出手机，回一句「补上，顺便测测光标位置。」**

OMP Pocket 是 [Oh My Pi（OMP）](https://omp.sh/) 的自托管移动端。电脑跑任务，iPhone 回答问题，iPad 分屏看改稿。回到桌前，打开的还是同一条会话。

![OMP Pocket 的深色代码会话与浅色改稿验收界面。电脑留在桌上，会话装进口袋。](docs/showcase/cover-zh.webp)

**[v2.5.1 · 统一字号](https://github.com/harryhuang0719/OMP---Pocket/releases/tag/v2.5.1)**　在会话输入 `/font 14`，再打开 `/home`。待办、项目列表和消息正文都是 14px。输入 `/font 12` 恢复默认。[试试 `/next` 和 `/back`](docs/CONTINUE.md)

- **只接一个窗口**　用 [`/attach`](docs/SHARING.md) 接入主动分享的会话，可以保持历史关闭。
- **跟进一个项目**　用 [`/hub`](docs/HUB.md) 查待办和成果。文件与摘录可以先放进 [`/materials`](docs/MATERIALS.md)，收齐再处理。
- **发送时断网**　先用 [`/recover`](docs/STATUS.md) 核对回执。`/health` 查连接，`/resources` 看后台窗口。

## 第一次用，先试一分钟

[下载带演示的 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.5.1/OMP-Pocket-2.5.1.zip)，在电脑上解压，双击 `OMP-Pocket.html`。回复和样本文件都在本地。**不用安装 OMP、登录账号或买域名。** 在 GitHub 里直接点 HTML 只会看到源码。

**点「待处理」，打开 A03、A07 的日期问题。** 写下「先保留两行」，点「下一项」。选 iPad，再点「下一项」查看「样本检查.csv」。用左箭头回到列表，重新打开日期问题，刚才写的字还在。点提交才会发送。

<p align="center">
  <a href="docs/showcase/home-zh.webp"><img width="248" src="docs/showcase/home-zh.webp" alt="工作台列出两个问题和两项待查成果"></a>
  <a href="docs/showcase/decide-zh.webp"><img width="248" src="docs/showcase/decide-zh.webp" alt="选择复测设备，也可以先看下一项再回来提交"></a>
  <a href="docs/showcase/sheet-zh.webp"><img width="248" src="docs/showcase/sheet-zh.webp" alt="对照原会话查看样本表格"></a>
</p>

**准备好接入自己的电脑后**，冷启动先看所有已连接主机的待办，短暂切走再回来仍留在原会话。点右上角终端图标回去打字。已有用户直接看[升级步骤](docs/RESTORE.md#更新与回退)。

想马上动手？试试[找出一处漏填的日期](#a03-的日期去哪了)或[引用一行代码追问](#再看一眼代码)。

## 一份表，两种查法

A03 和 A07 的日期空着。让一个会话找漏项，另一个独立复核，最后把两边的答案并排读一遍。

在离线演示点 **协作 → 新建分工**。写下「核对 A03 和 A07 两行的日期」，给第二项选择另一个空闲会话。点「预览分工」看清每条指令，再点「演示分发」。回复固定，整个过程可以断网操作。

<p align="center">
  <a href="docs/showcase/team-zh.webp"><img width="248" src="docs/showcase/team-zh.webp" alt="协作页里的原生子任务和可选会话"></a>
  <a href="docs/showcase/dispatch-zh.webp"><img width="248" src="docs/showcase/dispatch-zh.webp" alt="确认前核对两条独立指令"></a>
  <a href="docs/showcase/replies-zh.webp"><img width="248" src="docs/showcase/replies-zh.webp" alt="勾选回复并查看汇总草稿"></a>
</p>

**真正接上电脑后**，输入 `/agents` 打开协作。你可以交给一个主会话调度，也可以给同一台主机上的 2–4 个会话分别发任务。只把勾选的回复放入草稿，最后由你决定是否发送。[分工、权限与断线处理](docs/WORKSPACE.md#协作)

## 让手机接上你的电脑

下载 [OMP-Pocket-2.5.1.zip](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.5.1/OMP-Pocket-2.5.1.zip) 和 [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.5.1/SHA256SUMS)，从同一发布页取这两个文件。实际运行需要自己的 OMP 和模型账号。选择适合你的连接方式。

- **外出也能用**　使用自己的域名、邮箱和 Cloudflare 账号。先限制登录，再接通隧道。
- **只在局域网或已有 VPN 使用**　可以不买域名。需要固定内网地址、独立密码和可信证书。请先读[内网配置](docs/WORKSPACE.md#局域网或已有-vpn)。

校验并解压后，Mac 双击 `Install Pocket.command`，也可在主机终端运行 `./omp-pocket install --terminal`。安装器只在你确认后安装缺少的工具。域名注册、模型登录和配对仍由你完成。[安装向导与两台电脑的连接方法](docs/WORKSPACE.md)

| 运行 OMP 的电脑 | 先准备好 | 安装指南 |
| --- | --- | --- |
| Apple 芯片 Mac | 在终端里登录 OMP | [Mac 第一次安装](docs/INSTALL.md) |
| Ubuntu 22.04、24.04、26.04 | 普通用户的主目录 | [Ubuntu 安装与校验](docs/LINUX.md) |
| Windows 上的 WSL2 | Ubuntu 发行版和 systemd | [先检查 WSL2 设置](docs/LINUX.md#开始前) |

**第一次装 Mac 版**　从[安装指南](docs/INSTALL.md)开始。还没有域名？[第 4 步](docs/INSTALL.md#4-购买或复用自己的域名)会带你选购或复用域名。

**用 Ubuntu 或 WSL2**　在同一个 Ubuntu 里运行 OMP 和 Pocket。手机会显示 Linux 或 WSL2。Windows 原生会话需要单独管理。

**切换语言**　点会话标题或右侧的「…」，在「语言」里选 **自动、中文、English**。配对前也能切换。每台设备独立保存，草稿和对话留在原处。[查看设置](docs/INSTALL.md#切换语言)

<details>
<summary>中英文切换前后，同一条会话长什么样？</summary>

![同一条示例会话在中文和英文设置下保留相同编号、目录和草稿](docs/showcase/language-zh.webp)

</details>

<details>
<summary>Linux 和 WSL2 上的会话怎么找？</summary>

Ubuntu 的回归测试在 arm64 虚拟机上运行。此前的 v1.9.0 已在 WSL2 x64 和 iPhone 上完成配对、`/lab` 和真实会话收发测试。升级后请用自己的手机再试一次，尤其是合盖和唤醒。

- OMP 和 Pocket 用同一个 Linux 用户，装在同一个 Ubuntu 发行版。手机按主机显示 Linux 或 WSL2。`/mac` 保持兼容，Windows 原生会话另行管理。
- Linux 隔离工作区支持五个文件工具，不提供 Bash。原生会话需要在电脑上另外授权。Linux 版无法阻止系统休眠。
- 若同时保留一台 Mac，请分别使用独立子域名、隧道和配对信息。

![在 Ubuntu 查看本机会话、使用独立工作区和开启 systemd 用户服务](docs/showcase/ubuntu-zh.webp)

</details>

**手机配对**　请先在电脑上让 OMP 回答一句话。使用公网入口时，把 Cloudflare Access 限定为自己的邮箱。用 Safari 登录，点「分享 → 添加到主屏幕」，打开「作为网页 App 打开」。从新图标申请编号，在电脑上用 `./omp-pocket pair` 核对。原来已经配对的设备继续用原图标。

## 接着上次读

**五条新消息，分在哪儿？** 在「最近」里点「未读」，或输入 `/unread all`。一条会话有三条新消息，另一条有两条。点「重连检查」，从第一条新消息开始读。工具回执不算消息。

<p align="center">
  <a href="docs/showcase/sessions-zh.webp"><img width="286" src="docs/showcase/sessions-zh.webp" alt="两个会话分别有三条和两条未读消息"></a>
  <a href="docs/showcase/session-first-zh.webp"><img width="286" src="docs/showcase/session-first-zh.webp" alt="打开重连检查，分界线下方是第一条新消息"></a>
</p>

**离线试一遍**　打开 `OMP-Pocket.html`，点右上角终端图标，输入 `/unread all`，点「体验跨会话未读」。点一条会话，读完点分界线。再回到未读列表，另一条还在。

只看当前会话，输入 `/unread`。点「返回原处」回到刚才那一行，点「最新」直接看结果。每条会话的草稿各自保留。[阅读位置和隐私](docs/USAGE.md#跨会话未读) · [用 `/bookmarks` 找原文](docs/showcase/books-zh.webp) · [用 `/progress` 查进度](docs/showcase/work-zh.webp)

## 把几轮问答放进一条草稿

在离线演示里打开「数据导入复核」，输入 `/quote`。先选最后一条回复，再选最早的问题。点底部「已选 2」，看看哪条排在前面。

<p align="center">
  <a href="docs/showcase/pick-zh.webp"><img width="286" src="docs/showcase/pick-zh.webp" alt="多选三条消息，跨两轮对话"></a>
  <a href="docs/showcase/cite-zh.webp"><img width="286" src="docs/showcase/cite-zh.webp" alt="按原对话顺序预览，保留发言人和时间"></a>
</p>

有了草稿也能继续选。点消息旁的「…」→「多选引用」，原来的文字会保留在前面。要找旧消息，试试 `/quote 日期`。点复制图标取得全文，点「引用到草稿」可以接着写。**最后由你点发送。**

## 先找回那轮对话

在演示里的「数据导入复核」输入 `/outline 日期`，分别点提问或回复，就能回到对应的原文。也可以点会话标题 →「对话目录」，不必收起手头的草稿。把关键词换成 `A03`，就能直接看到那行缺了什么。

<p align="center">
  <a href="docs/showcase/outline-zh.webp"><img width="292" src="docs/showcase/outline-zh.webp" alt="在对话目录里搜索日期，两个相关回合按时间倒序排列"></a>
  <a href="docs/showcase/result-zh.webp"><img width="292" src="docs/showcase/result-zh.webp" alt="点回复回到原表，A03 在表格中高亮"></a>
</p>

翻长对话时，点「返回原处」回到跳转前读到的那一行。点「最新」跟上新消息。连上电脑后，如果目录只显示近期内容，可以继续加载更早记录。[回看长对话](docs/USAGE.md#回看长对话)

## A03 的日期去哪了？

打开离线演示里的「数据导入复核」。8 条记录，2 条缺日期。我们先看 A03。

1. 输入 `/review`，点「选择文件」，打开 `样本检查.csv`。
2. 点 **B4**，再点 **D4**。选「批注」，写下「核对 A03 的采集日期，补齐后更新状态」，点「保留批注」。
3. 点「整理为草稿」，检查后选「模拟发送」。打开「改稿待验收」或输入 `/accept`。

<p align="center">
  <a href="docs/showcase/table-zh.webp"><img width="392" src="docs/showcase/table-zh.webp" alt="对话和表格分栏显示，A03 的采集日期为空"></a>
  <a href="docs/showcase/review-zh.webp"><img width="392" src="docs/showcase/review-zh.webp" alt="B4 补上 12/02，C4 仍是 12/04，D4 状态已更新"></a>
</p>

**别忘了看 C4。** B4 应补上 `12/02`，D4 变为「已补齐」。C4 没让它改，应该仍是 `12/04`。逐条点「通过」或「再改」，下一轮只发回需要修改的意见。演示里可以随时刷新重来。

## 再看一眼代码

切到演示里的「移动端适配」，输入 `/changes`。打开 `draft.test.ts`，点「引用行」，起止行都填 3。点「加入草稿」，接着问「切换会话后，光标还停在原来的位置吗？」想看前文就点「定位原文」。

![草稿还在，光标呢？从 draft.test.ts 的补丁引用一行，追问切换会话后的光标位置。](docs/showcase/code-zh.webp)

## 连上电脑以后

| 命令 | 在手机上能做什么 |
| --- | --- |
| `/agents` | 分配任务、查看子任务，选取回复生成草稿 |
| `/home` | 看谁在等你回答，查看成果和运行进度 |
| `/hosts` | 核对当前电脑，切到另一台独立配对的主机 |
| `/health` | 核对网页、主机和 OMP 版本，查看断线和恢复时间，复制脱敏报告 |
| `/resources` | 查看内存占用、修改空闲回收时间、确认释放后台窗口 |
| `/next` · `/back` | 继续看这台主机上的待办，回到原来的筛选和位置。[连续处理](docs/CONTINUE.md) |
| `/hub` | 原生项目的待办、会话、材料和成果。需要当前主机控制权。[项目工作台](docs/HUB.md) |
| `/recover` | 核对最近 7 天的指令。恢复后队列先暂停，发没发过拿不准时只取回草稿 |
| `/relay` | 将草稿或审阅进度交给另一台已绑定设备，15 分钟内主动接收 |
| `/new` | 直接新建会话。想指定已登记的工作目录，用 `/project` |
| `/attach` | 在要分享的 OMP 窗口运行手机显示的命令，接入当前会话 |
| `/mac` | 默认显示分享指引。允许本机历史后可预览记录，点「继续会话」才启动后台 |
| `/unread all` | 列出有新消息的在线会话，点开从第一条读起 |
| `/unread` | 跳到第一条新消息，保留返回的位置 |
| `/bookmarks` | 搜索收藏、跳到原文、引用消息 |
| `/progress` | 看本轮进度和文件 |
| `/quote` | 跨轮选择、复制全文或整理为草稿 |
| `/outline` | 按提问、回复跳转。用 `/find` 一起查找工具输出 |
| `/tasks` | 查看待答问题、进度和成果。用 `/notify` 开启提醒。系统审批和登录留在电脑 |
| `/queue` | 调整待发顺序。用 `/steer` 给当前任务补充要求 |
| `/preview` | 边聊边看代码、表格和文档。宽屏左右分栏，窄屏上下排列。用 `/get` 取回原件 |
| `/resume` | 找回会话。iPad 可同步查看或接手控制。用 `/handoff` 把工作区交给电脑 |
| `/close` | 可关闭 Pocket 启动的空闲后台，保留文件和记录。自己打开的终端不受影响 |

[项目与目录](docs/USAGE.md#登记与管理项目) · [常用技能](docs/USAGE.md#收藏与快捷命令) · [批注与验收](docs/USAGE.md#多文件批注) · [全部命令](docs/USAGE.md#终端输入和命令)

## 谁能连进来

**电脑要保持联网、唤醒，Pocket 服务要在运行。** 仓库提供源码和演示，没有共享网址、模型额度、私人会话或第三方服务权限。技能、MCP 和知识库需要你自己安装并获得相应服务的授权。

- `/lab` 用固定回复测试连接。新安装的 `/new` 默认在独立工作区自动运行工具（YOLO），会用到真实模型，可能产生费用。
- 原生模式由电脑端另行开启。受信任的控制设备能使用该 OMP 会话的文件和工具权限。请只配对自己的设备。
- [准备域名和安装](docs/INSTALL.md) · [登录时启动、备份和更新](docs/RESTORE.md) · [安全与撤销](SECURITY.md)

## 一起改进

欢迎带着一个具体场景来提建议。比如「我在地铁里改了三行，回到电脑前还要找半天」。提问题请用演示数据复现，安全问题请[私下联系](SECURITY.md)。

[贡献指南](CONTRIBUTING.md) · [开发与测试](docs/QA.md) · **Harry Huang** · [harryhhx@gmail.com](mailto:harryhhx@gmail.com)

本项目采用 [MIT 许可证](LICENSE)。允许商用、修改和再分发，保留版权及许可声明。OMP Pocket 是独立项目。感谢 [Oh My Pi](https://github.com/can1357/oh-my-pi) 和[提供组件与图标的开源项目](THIRD_PARTY_NOTICES.md)。
