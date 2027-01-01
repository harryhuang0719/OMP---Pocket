# OMP Pocket

[English](README.en.md) · [离线演示](#先试一分钟) · [安装](#开始前要准备什么) · [升级](#更新与回退) · [命令](#命令速查)

刚进电梯，OMP 问「两行缺日期，删吗？」

**你在手机上核对原表，回一句「先留着」。**

OMP Pocket 是 [Oh My Pi（OMP）](https://omp.sh/) 的自托管移动端。任务跑在你自己的 Mac、Ubuntu 或 WSL2 上。用 iPhone 回答问题，用 iPad 并排看文件和对话，回到电脑还能接着做。

**[下载 v2.15.0 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/OMP-Pocket-2.15.0.zip)** · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/SHA256SUMS) · [发布说明](https://github.com/harryhuang0719/OMP---Pocket/releases/tag/v2.15.0)

![OMP Pocket 在手机上查看深色代码会话，在平板上核对表格改动](docs/showcase/cover-zh.webp)

**v2.15.0**　Mac 上开着可选的菜单栏程序、又[允许列出 Mac 历史](docs/USAGE.md#谁在等我)时，你正用着 Mac，OMP 写完手机先不响，只有菜单栏的数字加一，15 分钟还没看，Mac 上提醒一次。你锁屏或走开时，还没看过的合成一条推到手机。打开读 Codex 以后，它写完，手机也会提醒。菜单栏程序这次要换成新的。2.14 起，图标旁边的数字写着有几个会话停下来等你、你还没看过，点开能看到是哪个、说了什么，结果还没看过的后台窗口也先留着。OMP 的会话要先允许列出 Mac 历史才会出现。电脑终端里的 Codex 执行一条命令后也列在里面，手机上同样能看到。2.13.0 起，搜索会话正文一次查完全部历史，回复下面有几句点一下就能用的短回复。[使用说明](docs/USAGE.md#谁在等我) · [全部改动](docs/RELEASE.md)

## 先试一分钟

在电脑上[校验并解压 ZIP](#在电脑上安装)，双击 **`OMP-Pocket.html`**。本地示例可以断网使用，刷新就能重来。试用无需安装 OMP、登录模型或购买域名。

1. 点「待处理」，打开 A03 和 A07 缺日期的问题。写下「先保留这两行」，先别提交。
2. 点「下一项」，在第二题选 iPad。再点「下一项」，打开 `样本检查.csv` 核对原表。
3. 点左箭头回到「待处理」，重新打开第一题。刚才写的字还在。核对后再点「提交回答」。

<p align="center">
  <a href="docs/showcase/home-zh.webp"><img width="31%" src="docs/showcase/home-zh.webp" alt="工作台上有三项等你回复，还有两份待查成果"></a>
  <a href="docs/showcase/flow-zh.webp"><img width="31%" src="docs/showcase/flow-zh.webp" alt="第一题的文字仍在回答框里，右上角可以继续看下一项"></a>
  <a href="docs/showcase/sheet-zh.webp"><img width="31%" src="docs/showcase/sheet-zh.webp" alt="在另一条会话中查看样本表格，核对缺失的日期"></a>
</p>

「下一项」只看这台主机上本轮列表里的待办，不会自动答题、批准操作或恢复队列。文字和单选草稿暂存在当前页面。多选题每勾选一项都会同步给 OMP。刷新或换设备前，先保存未提交的内容。

## 电脑要先开会话吗？

**新任务可以直接在手机上开。** 电脑要保持唤醒、联网，并运行 Pocket 服务。在工作台点右上角的终端图标，就可以输入下表的命令。

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 测试手机能否连上电脑 | 输入 `/lab`，发一句话看固定回复。这里不会调用你的模型。 |
| 开一条真实会话 | 输入 `/new 检查导入`。新安装默认在独立工作区自动执行工具（YOLO），会使用自己的模型额度。 |
| 接手电脑上正在跑的任务 | 输入 [`/attach`](docs/SHARING.md)，把带地址和端口的整条命令粘贴到**电脑上那条 OMP 会话**里。选「只读」看后续输出，选「控制」才能发送。 |
| 找回之前的工作 | `/resume` 找已存会话。主机允许浏览本机历史时，`/mac` 可以先预览，点「继续会话」才启动后台窗口。 |
| 回到已登记的项目 | 输入 [`/hub`](docs/HUB.md)。需要主机开启会话发现和原生新建。只想接入一个窗口，保留「仅主动分享」就够了。 |

**结束时**，`/close` 可关闭 Pocket 启动的空闲窗口，保留文件和历史。里面还有后台任务时，由你选留着还是一起停掉。自己在电脑上开的终端仍会留着。要停止分享，在原 OMP 窗口输入 `/collab stop`。

## 开始前要准备什么

### 选一种连接方式

| 使用场景 | 需要准备 |
| --- | --- |
| 在外面用手机流量访问 | 自己管理的域名、Cloudflare 账号和邮箱。可以[购买域名或复用子域名](docs/INSTALL.md#4-购买或复用自己的域名)。先用 Access 限制为自己的邮箱，再接通 Tunnel。 |
| 只在家里、办公室或已有 VPN 使用 | 新安装可走[内网 HTTPS](docs/WORKSPACE.md#局域网或已有-vpn)，无需购买域名。手机须能直达固定内网地址，并配置独立密码、核实和信任证书。 |

一台电脑就能当主机，无需另租服务器。模型调用和域名注册可能收费。仓库不提供共用网址、模型额度或他人的工具权限。

### 在电脑上安装

把 `OMP-Pocket-2.15.0.zip` 和同版 `SHA256SUMS` 放进同一个空文件夹，在那里打开终端。按系统选择校验命令。看到 `OK` 才解压，失败请重新下载两个文件。**只想试用？解压后直接[打开演示](#先试一分钟)。** 已有同名目录请先看[升级流程](#更新与回退)。

**Apple 芯片 Mac**

```sh
shasum -a 256 -c SHA256SUMS
```

从[安装指南](docs/INSTALL.md)开始。准备好 Homebrew 和 Python 3.10 或更新版本，把 `omp-pocket` 文件夹放进个人主目录，在终端运行 `cd ~/omp-pocket && ./omp-pocket install`。也可以双击 `Install Pocket.command`。macOS 第一次会拦下，指南开头有放行办法。

**用 Ubuntu 或 WSL2**　在同一个 Ubuntu 里运行 OMP 和 Pocket。手机会显示 Linux 或 WSL2。Windows 原生会话需要单独管理。

```sh
sha256sum -c SHA256SUMS
```

[Ubuntu 与 WSL2 指南](docs/LINUX.md)覆盖 Ubuntu 22.04、24.04 和 26.04。WSL2 需要 systemd。用普通用户在 Linux 主目录解压，进入 `omp-pocket` 后运行 `./omp-pocket install --terminal`。

Linux 的独立工作区提供五个文件工具，不含 Bash，也没有 macOS 的系统沙箱。请让电脑和发行版保持运行。

### 启动 OMP 和 Pocket

1. [安装向导](docs/WORKSPACE.md#第一次安装)会先列出缺少的工具。选 `cloud` 走域名，或选 `private` 走内网。按提示确认安装并登录自己的模型账号。
2. 在电脑另开终端，运行 `omp`，请它只回复「OK」。确认能回答后，回到向导完成连接设置并启动 Pocket。
3. 在安装目录运行 `./omp-pocket address`，查看手机要打开的网址。

## 让手机接上你的电脑

### 安装到主屏幕

用 iPhone 或 iPad 的 Safari 登录自己的网址。**看到 Pocket 页面后**，点「分享 → 添加到主屏幕」，开启「作为网页 App 打开」。已有配对请直接用原图标。[图文步骤](docs/INSTALL.md#安装到主屏幕)

### 第一次配对

打开新图标，屏幕上会显示 8 位设备编号。在电脑的安装目录运行 `./omp-pocket pair`，核对后确认。回到手机，用 `/health` 查版本，再用 `/lab` 试收发。编号、验证码和令牌只留在自己手里。

再加手机或 iPad 时，在新设备上登录，再到已配对的设备上核对编号，点「允许」。最多 4 台，可以同时使用。[加一台设备](docs/USAGE.md#iphone-和-ipad-同时在线)

### 开启并测试通知

从主屏幕图标输入 `/notify`，选择关键提醒或加上任务进度，允许通知后点「发送测试通知」。装了菜单栏程序、也允许列出 Mac 历史的，你正用着这台 Mac 时，写完的先不响，[走开再响](docs/USAGE.md#什么时候提醒)。通知默认只写状态。在这台设备选「写明内容」后，会写出会话名、第几步、问题和结果第一句，锁屏上也能看到，包括其中的人名和金额。不启用推送也能用 `/tasks` 查看。点会话标题可切换[中文和英文](docs/INSTALL.md#切换语言)，用 **A− / A+** 调到 11–18px，点数字恢复默认 12px。

### 在手机使用 Mac 上的技能

在电脑的安装目录用 `./omp-pocket native status` 查看新建模式。原生会话沿用电脑用户的文件、工具和已登录服务权限。只在自己信任的设备上按需[开启原生模式](docs/RESTORE.md#原生新建与工具排查)。手机输入 `/skills` 查目录，外部服务仍要单独安装、登录或获授权。想单独做个实验，用 `/isolated`。

## 更新与回退

先保存未发内容、备份配置和数据，等任务、审批和上传完成。沿用原账号、网址和主屏幕图标。2.9.2 起需要 Bun 1.4.5 或更新，请先更新 Bun，步骤见 [Mac](docs/RESTORE.md#更新-bun) 或 [Ubuntu / WSL2](docs/LINUX.md#更新与回退) 的指南。

- **独立目录安装的 2.x ZIP**　在原目录运行 `./omp-pocket update --check`。有新版就先运行 `./omp-pocket stop`，再运行 `./omp-pocket update`，核对版本后输入 `yes`。换好后运行 `cd ~/omp-pocket` 和 `./omp-pocket start`。不重新进入文件夹，这个窗口用的还是旧版。`./omp-pocket update --rollback` 可以切回未改动的上一个程序备份，步骤相同，数据需要单独备份。
- **旧版、Git 或受管安装**　沿用原来的部署方式。Mac 看[更新与回退](docs/RESTORE.md#更新与回退)，Ubuntu / WSL2 看上面那份指南。使用菜单栏或开机自启的用户还要核对启动项。

电脑运行 `./omp-pocket check`。手机从原图标进入，点会话标题，在详情底部刷新。输入 `/health`，确认 Web 和 Host 显示同一个新版本号。

## 把一个项目带出门

周一收到一张表，周二又收到一段微信说明。可以先归到同一项目，等资料到齐再发任务。

1. 在启用了原生项目的主机上打开 `/hub`。已有目录由电脑登记，也可以在手机新建空项目。常用项目最多固定三个。
2. 用 [`/materials`](docs/MATERIALS.md) 从「文件」选表格，把聊天里选好的文字存为摘录。Mac 还可以选用 [iCloud 收件夹](docs/MATERIALS.md#从微信或文件收件)。只放允许同步的副本。
3. 归档和预览不会启动 OMP。选好文件版本，点「加入草稿」，核对目标会话再发送。打开 `/preview`，在 iPad 或展开的 Duo 上并排看对话和文件。

![项目工作台左侧是样本导入项目，右侧集中列出待答问题、最新表格、会话和材料](docs/showcase/hub-zh.webp)

## 再试几件事

下面都能用离线演示练习。每次刷新示例后，点工作台右上角的终端图标，就能输入 `/` 命令。

<details>
<summary><strong>表格验收</strong> · 补了 B4，C4 有没有被改掉？</summary>

在「数据导入复核」输入 `/review`，点「选择文件」打开 `样本检查.csv`。依次点 B4 和 D4，选「批注」，写下「补齐 A03 的采集日期并更新状态」。点「保留批注 → 整理为草稿 → 模拟发送」。

输入 `/accept` 看改稿。B4 变成 `12/02`，D4 变成「已补齐」。中间的 C4 应该仍是 `12/04`。逐条决定「通过」或「再改」。[批注与验收](docs/USAGE.md#改稿验收)

<p align="center">
  <a href="docs/showcase/table-zh.webp"><img width="48%" src="docs/showcase/table-zh.webp" alt="原表中 A03 的采集日期为空"></a>
  <a href="docs/showcase/review-zh.webp"><img width="48%" src="docs/showcase/review-zh.webp" alt="改稿对照中 B4 和 D4 已更新，C4 保持原值"></a>
</p>

</details>

<details>
<summary><strong>代码复核</strong> · 草稿还在，光标呢？</summary>

打开「移动端适配」，输入 `/changes`，选 `draft.test.ts`。点「引用行」，起止行都填 `3`，加入草稿后追问「切换会话再回来，光标还在原来的位置吗？」点「定位原文」回看上下文。

![从 draft.test.ts 引用检查光标位置的代码行](docs/showcase/code-zh.webp)

</details>

<details>
<summary><strong>分工</strong> · 让两个会话分别检查同一份表</summary>

点「协作 → 新建分工」，给两个空闲会话分别安排找漏项和核对原文。点「预览分工」，核对每条指令，再点「演示分发」。勾选要引用的回复，先读汇总草稿。真实任务用 [`/agents`](docs/WORKSPACE.md#协作)，可让主会话调度，也可以分给同一主机上的 2–4 个会话。

<p align="center">
  <a href="docs/showcase/team-zh.webp"><img width="31%" src="docs/showcase/team-zh.webp" alt="选择可用会话"></a>
  <a href="docs/showcase/dispatch-zh.webp"><img width="31%" src="docs/showcase/dispatch-zh.webp" alt="分发前预览每条指令"></a>
  <a href="docs/showcase/replies-zh.webp"><img width="31%" src="docs/showcase/replies-zh.webp" alt="将选中的两条回复整理为草稿"></a>
</p>

</details>

<details>
<summary><strong>续读与引用</strong> · 五条未读，先看第一条</summary>

输入 `/unread all`，点「体验跨会话未读」，打开「重连检查」。读完点未读分界线，回到列表，另一条会话还在。

<p align="center">
  <a href="docs/showcase/sessions-zh.webp"><img width="38%" src="docs/showcase/sessions-zh.webp" alt="两条会话分别有三条和两条未读"></a>
  <a href="docs/showcase/session-first-zh.webp"><img width="38%" src="docs/showcase/session-first-zh.webp" alt="分界线下面是重连后的第一条新消息"></a>
</p>

回到「数据导入复核」，输入 `/quote`。先选最后一条回复，再选最早的问题。打开预览，引用会按原对话顺序排列。点「引用到草稿」还能继续写。

<p align="center">
  <a href="docs/showcase/pick-zh.webp"><img width="38%" src="docs/showcase/pick-zh.webp" alt="选取来自不同轮次的对话"></a>
  <a href="docs/showcase/cite-zh.webp"><img width="38%" src="docs/showcase/cite-zh.webp" alt="按原顺序查看引用后再决定是否加入草稿"></a>
</p>

</details>

## 命令速查

| 我想…… | 在手机终端输入 |
| --- | --- |
| 回工作台、切换电脑 | `/home` · `/hosts` |
| 连看待办、回原处 | `/next` · `/back`，保留原筛选和阅读位置 |
| 找问题、搜工具输出、翻收藏 | `/outline` · `/find` · `/bookmarks` |
| 看本轮进度、调整待发顺序 | `/progress` · `/queue` |
| 查看变更、取回文件 | `/changes` · `/get` |
| 在 Mac 继续手机的独立工作区 | [`/handoff`](docs/USAGE.md#交给-mac-继续)，确认后按提示在电脑续接 |
| 把草稿交给另一台已配对设备 | `/relay`，在 15 分钟内主动接收，不含附件 |
| 核对发送回执、连接与内存 | `/recover` · `/health` · `/resources` |

**刚点发送就断网了？** 先从原图标重连，用 [`/recover`](docs/STATUS.md) 查最近七天的手机指令。状态不确定时先核对原会话和文件，再决定是否重发。恢复后的队列会先暂停。

<details>
<summary>看回执、排查断线、释放空闲窗口</summary>

<p align="center">
  <a href="docs/showcase/receipt-zh.webp"><img width="31%" src="docs/showcase/receipt-zh.webp" alt="从手机指令回执确认任务是否完成"></a>
  <a href="docs/showcase/status-zh.webp"><img width="31%" src="docs/showcase/status-zh.webp" alt="连接诊断列出主机和网页版本"></a>
  <a href="docs/showcase/resources-zh.webp"><img width="31%" src="docs/showcase/resources-zh.webp" alt="查看内存和可释放的后台窗口"></a>
</p>

`/health` 可以复制脱敏报告。`/resources` 只会列出能核实的进程。开启会话发现后，可以批量释放空闲后台窗口。运行中、待答或待审批的任务会保留，还有后台任务的窗口也会保留。

</details>

[更新记录](docs/RELEASE.md) · [全部命令](docs/USAGE.md#终端输入和命令) · [附件与听写](docs/USAGE.md#图片文件与听写) · [操作手册](docs/USAGE.md) · [多台电脑](docs/WORKSPACE.md#向另一台电脑发送任务) · [常见问题](docs/INSTALL.md#卡住了先查哪里)

## 一起改进

最有用的反馈往往只有一句话。「我在地铁里点了发送，出站后不知道该不该再点一次。」告诉我们当时用的设备、操作步骤、预期和实际结果。请用演示数据复现。

安全问题请[私下报告](SECURITY.md)。

[贡献指南](CONTRIBUTING.md) · [开发与测试](docs/QA.md) · **Harry Huang** · [harryhhx@gmail.com](mailto:harryhhx@gmail.com)

[MIT 许可证](LICENSE) · 允许商用、修改和再分发，请保留版权和许可声明。OMP Pocket 是独立项目。感谢 [Oh My Pi](https://github.com/can1357/oh-my-pi) 和[提供组件与图标的开源项目](THIRD_PARTY_NOTICES.md)。
