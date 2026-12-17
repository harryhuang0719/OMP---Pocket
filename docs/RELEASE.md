# 版本记录 · What's changed

[中文安装](INSTALL.md) · [English setup](INSTALL.en.md) · [更新与回退](RESTORE.md#更新与回退) · [使用手册](USAGE.md)

## 当前源码 · Source snapshot

这份源码基于 1.5.0 的 Mac 版本。安装包不含个人站点、工具授权或历史记录。新装时请使用自己的域名、Access 应用和隧道。第三方服务按各自的权限设置接入。

This source snapshot is based on the Mac version of 1.5.0. Configure your own domain, Access application and tunnel. You'll need your own accounts for external tools. The version history below describes product milestones. It doesn't promise a separate public download for every version.

- [离线演示](../OMP-Pocket.html)和中英文首页共用同一份样表。解压后从本机打开即可试用。The offline demo uses the same spreadsheet as the [English walkthrough](../README.en.md).
- 新安装默认使用独立工作区。启用 Mac 历史和原生新建需要分别确认。Existing installations are protected from accidental setup. History discovery and native session creation are separate opt-ins.
- 发布副本保留 [MIT 声明](../LICENSE)和[第三方许可](../THIRD_PARTY_NOTICES.md)。See [security guidance](../SECURITY.md) before connecting a device.

## 1.5.0 · 逐条验收改稿 / Review revisions

在提交过批注的原会话输入 `/accept`，按原位置查看修改前后的单元格、文本或页面。每条意见可以「通过」或「再改」。只把需要再改的意见整理成草稿，确认后再发。换了新文件时，先确认版本和位置。

Use `/accept` in the original session to compare changes at the cells, lines or pages you marked. Approve individual items or request another edit. Review the draft before sending only the changes still needed.

- iPhone 可逐条切换，宽屏和 iPad 可同时显示意见列表与文件。`/notify` 能把你带回待验收的任务。
- 已连接的工作会话默认在原设备加密保存文字草稿、批注、缩略图和验收进度 24 小时。切换设备不会同步这些本地草稿。提交回执丢失时，先核对状态，避免重复发送。

Before updating, copy any unsent drafts, wait for work and uploads to finish, then update the Mac service. Keep the original Home Screen icon and refresh from the session title. Encrypted review state stays on the originating device for up to 24 hours by default.

[单元格](glass/approve-cells.png) · [页面](glass/approve-pages.png) · [再改草稿](glass/approve-followup.png) · [验收规则](USAGE.md#改稿验收) · [本机保存](USAGE.md#草稿怎么找回)

## 历次更新 · Earlier milestones

| 版本 | 中文 | English |
| --- | --- | --- |
| 1.4.2 | 未授权的受限工具从列表与快捷入口隐藏 | Require verified access before showing restricted tools |
| 1.4.1 | 兼容 OMP 19.7 的工具清单 | Read OMP 19.7 tool catalogs |
| 1.4.0 | [多文件批注](USAGE.md#多文件批注)可合为一份草稿 | Collect comments across files in one draft with `/review` |
| 1.3.0 | [跨项目待办](USAGE.md#跨项目待办)汇总提问、进度和成果 | Find open questions, progress and results with `/tasks` |
| 1.2.2 | 续答、长对话分批加载、待发队列 | Resume questions, browse longer conversations and reorder queued messages |
| 1.2.1 | [连续答题](USAGE.md#在手机回答-omp)，手机新建空项目 | Answer a sequence of questions and create an empty project on the phone |
| 1.2.0 | [登记项目目录](USAGE.md#登记与管理项目)，引用成果继续提问 | Open a registered project and quote from a file |
| 1.1.1 | [关闭托管后台](USAGE.md#会话与后台窗口)，收藏常用技能 | Close a Pocket-owned background window and pin skills |
| 1.1.0 | [分栏预览](USAGE.md#分栏预览) | Read files alongside a conversation |
| 1.0.0 | 技能选择、表格和代码阅读 | Browse skills and read tables and code in the terminal |
| 0.10 | 用 Mac 端命令启用原生新建 | Opt in to native OMP sessions on the Mac |
| 0.9 | [任务通知](USAGE.md#任务和通知)、成果下载和窄屏工具栏 | Receive notifications and download files |
| 0.8 | 设备配对、历史预览、附件和键盘布局 | Pair devices, preview history and upload attachments |
| 0.6–0.7 | 明暗主题、专注模式、最近会话和退出命令 | Follow system appearance, focus, reopen and close sessions |
