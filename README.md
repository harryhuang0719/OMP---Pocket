# OMP Pocket

**简体中文** · [English](README.en.md) · [安装](docs/INSTALL.md) · [手册](docs/USAGE.md) · [更新](docs/RELEASE.md)

刚到电梯口，OMP 问「要补条测试吗？」

**掏出手机，回一句「补上，顺便测测光标位置。」**

OMP Pocket 是 [Oh My Pi（OMP）](https://omp.sh/) 的自托管移动端。OMP 在你的 Mac 上运行。用 iPhone 或 iPad 开新任务、看代码、批注文档，回到电脑还能继续同一条对话。

![OMP Pocket 的深色代码会话与浅色改稿验收界面。电脑留在桌上，会话装进口袋。](docs/showcase/cover-zh.webp)

**先玩一下**　点仓库的 **Code → Download ZIP**，解压后在电脑上双击 [`OMP-Pocket.html`](OMP-Pocket.html)。演示使用固定回复和样本文件，无需安装、账号或域名。GitHub 文件页只显示源码。

**想连自己的 Mac**　从[安装指南](docs/INSTALL.md)开始。需要你自己的模型账号、域名、邮箱和 Cloudflare 账号。当前指南面向 Apple 芯片 Mac，手机端通过 Safari 添加到主屏幕。

**用 Ubuntu 或 WSL2**　先看 [Linux 安装指南](docs/LINUX.md)。在 Linux 里安装 OMP，用自己的域名和隧道配对。此分支供测试，Windows 原生会话不在列表里。

**1.5.1 · 切换语言**　点会话标题或右侧的「…」，在「语言」里选 **自动、中文、English**。配对前也能切换。每台设备独立保存，草稿和对话留在原处。[查看设置](docs/INSTALL.md#切换语言)

## A03 的日期去哪了？

打开离线演示里的「数据导入复核」。8 条记录，2 条缺日期。我们先看 A03。

1. 输入 `/review`，点「选择文件」，打开 `样本检查.csv`。
2. 点 **B4**，再点 **D4**。选「批注」，写下「核对 A03 的采集日期，补齐后更新状态」，点「保留批注」。
3. 点「整理为草稿」，检查后选「模拟发送」。打开「改稿待验收」或输入 `/accept`。

<p align="center">
  <a href="docs/showcase/table-zh.webp"><img width="392" src="docs/showcase/table-zh.webp" alt="对话和表格分栏显示，A03 的采集日期为空"></a>
  <a href="docs/showcase/review-zh.webp"><img width="392" src="docs/showcase/review-zh.webp" alt="B4 补上 12/02，C4 仍是 12/04，D4 状态已更新"></a>
</p>

**别忘了看 C4。** 这一格没让它改，应该仍是 `12/04`。逐条点「通过」或「再改」，下一轮只发回需要修改的意见。演示里可以随时刷新重来。

## 再看一眼代码

切到演示里的「移动端适配」，输入 `/changes`。打开 `draft.test.ts`，点「引用行」，起止行都填 3。点「加入草稿」，接着问「切换会话后，光标还停在原来的位置吗？」想看前文就点「定位原文」。

![草稿还在，光标呢？从 draft.test.ts 的补丁引用一行，追问切换会话后的光标位置。](docs/showcase/code-zh.webp)

## 连上 Mac 以后

| 命令 | 在手机上能做什么 |
| --- | --- |
| `/new` | 直接新建会话。想指定已登记的工作目录，用 `/project` |
| `/attach` | 查看分享命令，在 Mac 的 OMP 窗口中运行即可接入 |
| `/mac` | Mac 允许列出历史后，先预览记录，点「继续会话」才启动 |
| `/tasks` | 查看待答问题、进度和成果。用 `/notify` 开启提醒。系统审批和登录留在 Mac |
| `/queue` | 调整待发顺序。用 `/steer` 给当前任务补充要求 |
| `/preview` | 边聊边看代码、表格和文档。宽屏左右分栏，窄屏上下排列。用 `/get` 取回原件 |
| `/resume` | 找回会话。iPad 可同步查看或接手控制。用 `/handoff` 把工作区交给 Mac |
| `/close` | 可关闭 Pocket 启动的空闲后台，保留文件和记录。自己打开的 Mac 终端不受影响 |

[项目与目录](docs/USAGE.md#登记与管理项目) · [常用技能](docs/USAGE.md#收藏与快捷命令) · [批注与验收](docs/USAGE.md#多文件批注) · [全部命令](docs/USAGE.md#终端输入和命令)

## 谁能连进来

你的设备经自己的 Cloudflare Access 和 Tunnel 连接到自己的 Mac，再由你在 Mac 上核对设备编号。**先限制到自己的邮箱，再发布网址。** 仓库不提供公共入口、模型额度或第三方服务权限。Mac 需保持登录、联网和唤醒。

- `/lab` 用固定回复测试连接。新安装的 `/new` 默认在独立工作区自动运行工具（YOLO），会用到真实模型，可能产生费用。
- 原生模式由 Mac 端另行开启。受信任的控制设备能使用该 OMP 会话的文件和工具权限。请只配对自己的设备。
- [准备域名和安装](docs/INSTALL.md) · [登录时启动、备份和更新](docs/RESTORE.md) · [安全与撤销](SECURITY.md)

## 一起改进

欢迎带着一个具体场景来提建议。比如「我在地铁里改了三行，回到电脑前还要找半天」。提问题请用演示数据复现，安全问题请[私下联系](SECURITY.md)。

[贡献指南](CONTRIBUTING.md) · [开发与测试](docs/QA.md) · **Harry Huang** · [harryhhx@gmail.com](mailto:harryhhx@gmail.com)

本项目采用 [MIT 许可证](LICENSE)。允许商用、修改和再分发，保留版权及许可声明。OMP Pocket 是独立项目。感谢 [Oh My Pi](https://github.com/can1357/oh-my-pi) 和[提供组件与图标的开源项目](THIRD_PARTY_NOTICES.md)。
