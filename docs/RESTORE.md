# Mac 运行、更新与恢复

[首次安装](INSTALL.md) · [手机操作](USAGE.md) · [开发者复验](QA.md)

以下命令都在 Mac 的「终端」里执行。第一次打开终端先运行 `cd ~/omp-pocket`。随时可用 `./omp-pocket help` 查看命令。

Ubuntu 或 WSL2 上的开机自启、更新、停用和备份，见 [Linux 与 WSL 说明](LINUX.md)。

## 日常管理

| 命令 | 用途 |
| --- | --- |
| `./omp-pocket --version` | 查看本地源码版本。手机点会话标题，在详情底部核对网页版本 |
| `./omp-pocket doctor` | 检查后台会用的 Bun、独立版 OMP、tmux、cloudflared 和项目依赖，并显示每个程序的路径。不会读取模型密码或发起推理 |
| `./omp-pocket start` | 后台启动本机服务和专用连接器。服务已在运行时复用它，连接器退出时可用此命令重新启动 |
| `./omp-pocket address` | 查看网址、UNIX 路径及二维码。二维码只编码入口网址，建议先核对网址。没有安装 qrencode 时使用文字网址 |
| `./omp-pocket check` | 确认服务、连接器首次注册和匿名请求的 Access 登录跳转。最终以手机成功登录、配对和收到 `/lab` 回复为准 |
| `./omp-pocket status` | 查看设备信任、连接、分享命令和会话。输出可能包含私人标题，请勿整页公开 |
| `./omp-pocket native status` | 核对手机 ＋ 和 `/new` 当前使用隔离工作区还是原生 OMP |
| `./omp-pocket native on` / `./omp-pocket native off` | 开启或关闭原生新建。需要先允许列出 Mac 历史。不会改变旧会话的权限 |
| `./omp-pocket skills [关键词]` | 查看服务环境下的 Mac 默认技能、MCP 和常用命令。不新建会话或发送消息 |
| `./omp-pocket codex on` / `./omp-pocket codex off` | 打开或关闭读 Codex，让[谁在等我](USAGE.md#谁在等我)也列出它的会话。`./omp-pocket codex` 查看读不读得了 |
| `./omp-pocket remind` | 查看 [Mac 上的提醒](USAGE.md#mac-上的提醒)和现在算不算你在电脑前。`./omp-pocket remind 30` 改成 30 分钟，`./omp-pocket remind off` 关闭 |
| `./omp-pocket pair` / `./omp-pocket reject` | 输入当前手机的编号确认配对，或拒绝其他设备的申请。拒绝不影响原绑定 |
| `./omp-pocket add iPad` | 核对另一台设备的 8 位编号，保留现有设备。名称可自定，不写就用 iPhone、iPad 这类。手边有已配对的设备时，在那台上点「允许」就行 |
| `./omp-pocket rename 设备ID 新名字` | 给设备改名。ID 来自 `./omp-pocket devices` |
| `./omp-pocket devices` | 查看设备名称、设备 ID、信任到期时间和是否已连接 |
| `./omp-pocket revoke 设备ID` | 只撤销这一台的信任、连接和推送订阅。ID 来自上一条命令 |
| `./omp-pocket revoke` | 撤销全部设备信任和连接，已交给 Mac 的工作可能仍在进行 |
| `./omp-pocket stop` | 停掉本机 Pocket 和专用连接器。先保存草稿，等任务、审批和上传结束。已保存的记录和文件保留。Pocket 打开的后台窗口不会跟着关，想腾出内存，先在 `/resources` 点「释放空闲窗口」 |
| `./omp-pocket menu` | 管理会话，也可在 Finder 双击 `OMP Pocket.command` |

`./omp-pocket start` 的后台服务与 `bun run start` 用途不同。后者仅供本机开发。`bun run lab` 生成的临时网址包含一次性连接信息，切勿放进隧道、截图或日志。

## 修改配置

新安装的向导只使用自己的本机配置。切换域名、团队、邮箱或应用 AUD 前，在旧服务仍运行时先执行 `./omp-pocket revoke`，确保自己可以重新配对。单纯轮换隧道令牌或调整 Mac 历史可见性无需撤销。

1. 确认当前任务已完成，保存手机草稿，执行 `./omp-pocket stop`。
2. 运行 `./omp-pocket setup`。按回车可沿用方括号里的值。已有令牌且提示允许时，令牌处按回车可以沿用。Mac 历史选 `y` 开放，选 `n` 只接入分享给这台 Mac 本机中继的窗口。已有 OMP 自动分享设置不会被改变。
3. 核对 Access 应用和隧道路由仍使用同一完整域名。依次执行 `./omp-pocket start`、`./omp-pocket check`，重新打开手机页面。更换身份或网址后用 `./omp-pocket pair` 重新绑定。

**令牌泄漏**　立即到 Cloudflare 轮换本隧道的令牌并断开旧连接器。用上面的步骤更新 Mac，不要把新令牌写进命令行或聊天。[Cloudflare 隧道令牌和轮换](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/remote-tunnel-permissions/)

**遗失手机**　马上用 `./omp-pocket devices` 核对，再用 `./omp-pocket revoke 设备ID` 撤销该台。撤销之前，通知照常送到那台手机。那台选了「写明内容」时，锁屏上还能看到会话名、问题和结果。如果不确定是哪台，执行 `./omp-pocket revoke` 撤销全部，并在 Cloudflare 撤销用户的 Access 会话。无法及时操作 Mac 时，先在 Cloudflare 停用到这个应用的访问策略或移除该隧道路由，保留登录保护。检查 Mac 上是否仍有任务运行。

## 原生新建与工具排查

新装或从 0.9 升级时，默认继续使用隔离工作区。需要原生能力时，先在设置中允许列出 Mac 会话，再执行 `./omp-pocket native on` 并刷新手机。该选择保存在当前用户的本机配置目录，源码更新不会覆盖。旧页面或模式不一致的请求会被拒绝。手机不能更改此开关。

- `native off` 只切换新建方式。需要限制 Mac 历史时，先关闭原生新建，再按[修改配置](#修改配置)将历史选为 `n`。丢失设备请另行撤销信任。
- 在菜单栏点「管理会话」，输入 `s`，再按回车或输入关键词。也可在终端执行 `./omp-pocket skills`。它使用后台服务所运行的 OMP，按需执行 `render-system --no-project` 及其 `--tool-prompts` 变体。在本机提取技能名、MCP 注册数量和常见可执行文件名，缓存一分钟。显示清单不会发出模型请求，但 OMP 可在发现过程中连接已配置的服务。
- 后台按原有顺序查找命令，并补充 `~/.local/bin`、`~/.bun/bin` 和常见安装目录。它不会加载交互终端的别名和临时配置。检查 `command -v 工具名` 与 `./omp-pocket skills 关键词`，再用新原生会话验证一条只读任务。既有 OMP 进程需在自身环境中核对。
- 列表是 Mac 默认配置的摘要，具体工具要看当前项目、登录、模型和审批权限。遇到版本不兼容或没有结果，先核对 `omp --version` 和默认技能安装。旧工作区继续隔离。不要让工具打印密钥、系统提示全文或完整环境。

## 登录时自动启动

这是可选项。先按[安装指南](INSTALL.md)手动跑通手机连接。源码目录须为 `~/omp-pocket`，本机已装命令行开发工具。菜单栏程序以当前用户身份运行，构建时在本机签名。以下命令只用于首次安装。

```sh
cd ~/omp-pocket
build_dir="$(mktemp -d)"
./macos/build.sh "$build_dir"
```

确认构建成功后执行以下命令。目标已存在会跳过复制，请保留原程序。

```sh
mkdir -p ~/Applications
if [ ! -e "$HOME/Applications/OMP Pocket.app" ]; then
  mv "$build_dir/OMP Pocket.app" "$HOME/Applications/"
fi
open "$HOME/Applications/OMP Pocket.app"
```

点菜单栏 OMP 图标，打开「登录时自动启动」。也可执行 `./omp-pocket autostart on`，用 `./omp-pocket autostart status` 检查。显示 `approval` 时按系统提示在「系统设置 → 通用 → 登录项与扩展」允许。菜单里的「开启系统通知…」也点一下，系统问的时候选「允许」，不然没有 [Mac 上的提醒](USAGE.md#mac-上的提醒)。菜单栏程序开着、又[允许列出 Mac 历史](USAGE.md#谁在等我)时，你正用着这台 Mac，OMP 写完手机先不响，[走开再响](USAGE.md#什么时候提醒)。登录前、关机或睡眠时无法连接。若登录时断网，网络恢复后点「检查并启动服务」。菜单显示「连接未完成」时，在终端运行 `cd ~/omp-pocket` 和 `./omp-pocket doctor` 看原因，例如 Bun 版本不够。

关闭自启动用 `./omp-pocket autostart off`。菜单栏有两个不同的退出方式：

- 「退出菜单栏，保留服务」只关图标，手机连接和任务继续。数字和 Mac 上的提醒也没有了。约一分半钟后，还没响的那几条在手机上合成一条响一次，以后写完就马上响。
- 「停止 Pocket 服务…」会二次确认，默认取消。先保存手机草稿，处理任务、待发消息、审批和配对申请，等传输和转写结束。有未完成工作或无法核对时不会强制停止。停止后手机断开，专用连接器停止，历史、文件、配对、登录启动设置和原有 OMP 终端保留。要释放 Pocket 原生后台，请先在 `/resources` 核对并释放。要恢复连接，选择「检查并启动服务」。

## 通知与设备

- 系统推送使用 [Web Push](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)。Mac 需要能通过 HTTPS 访问对应的推送服务。通知脚本 `/notify.js` 也应留在 Access 保护的同一域名内。
- 推送私钥、各设备的订阅和「通知里写什么」的选择只保存在运行目录的 `notifications.secret`，首次开启时写入。还没送出的提醒也记在这里，包括你在 Mac 前时[先不响](USAGE.md#什么时候提醒)的那几条，最多留 24 小时，只有设备、编号、状态、时间和是不是来自 Codex，没有文字。不要公开文件或订阅地址。换域名或重置订阅后，请在每台要接收的设备重新开启并测试。
- 关推送时在手机 `/notify` 里选「仅应用内」。`/disconnect` 断开当前通道，设备信任和已开启的系统通知保留。Access 登录到期不会停止通知。Mac 端撤销设备会同时取消该设备接收后续通知的资格，已交给推送服务的仍可能在 24 小时内到达。

## 更新 Bun

2.9.2 起需要 Bun 1.4.5 或更新，更早的版本有已公开的安全问题，`./omp-pocket start` 不接受。先更新 Bun，再更新 Pocket。

[为什么需要这个版本](../SECURITY.md#运行环境)

先运行 `./omp-pocket doctor`，`bun` 那一行写着后台用的版本和路径。从 2.9.2 起，版本不够时它会直接给出命令。按路径选一种做法。

**Homebrew 装的**　路径是 `/opt/homebrew/bin/bun`，或是指向它的链接。执行 `brew upgrade bun`，再用 `bun --version` 核对。来自 `oven-sh/bun`、又没有在 Homebrew 里信任这个来源的，升级会直接跳过，也不提示。这时改用 Homebrew 自带的版本，先留一份旧程序：

```sh
mkdir -p ~/.local/bin
cp -c "$(readlink -f "$(command -v bun)")" ~/.local/bin/bun-old
brew uninstall bun && brew install bun
bun --version
```

要退回旧版，先把 Pocket 退回 2.9.1 或更早的版本，执行 `brew unlink bun` 和 `ln -s ~/.local/bin/bun-old "$(brew --prefix)/bin/bun"`，再重启 Pocket。用几天没有问题，就删除 `~/.local/bin/bun-old`。

**官方脚本或 Pocket 向导装的**　路径是 `~/.bun/bin/bun` 或 `~/.local/bin/bun`。用这一份自己更新，例如 `~/.local/bin/bun upgrade`。旧程序会留在 `$TMPDIR` 下以版本号命名的文件夹里，约 60 MB，可以删除。Homebrew 装的不要用这个命令，它会改掉文件，Homebrew 仍记着旧版本号。

**只给 Pocket 换新版**　其他项目还要用旧版 Bun 时，原来那份不用动。把新版放到 `~/.config/omp-pocket/bin/bun`，Pocket 会先用它。在 Apple 芯片的 Mac 上逐行执行：

```sh
cd "$(mktemp -d)"
curl -fLO https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-darwin-aarch64.zip
echo "b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10  bun-darwin-aarch64.zip" | shasum -a 256 -c
mkdir -p -m 700 ~/.config/omp-pocket ~/.config/omp-pocket/bin
unzip -jo bun-darwin-aarch64.zip '*/bun' -d ~/.config/omp-pocket/bin
chmod 700 ~/.config/omp-pocket/bin/bun
~/.config/omp-pocket/bin/bun --version
```

第三行看到 `OK` 才继续，最后一行应显示 `1.4.5`。做完执行 `cd ~/omp-pocket` 回到程序目录。文件要属于你自己，其他用户不能改写，否则 Pocket 不用它，`doctor` 会说明原因。以后用 `~/.config/omp-pocket/bin/bun upgrade` 更新。想改回共用的那一份，删掉这个文件，再重启 Pocket。2.9.1 和更早的版本不看这个位置，退回后用的仍是原来那份。

正在运行的 Pocket 仍用旧版 Bun，重启后才换。接着更新 Pocket 时会重启。只更新 Bun 时，处理完任务后执行 `./omp-pocket stop` 和 `./omp-pocket start`。从 2.9.2 起，还没换上时 `./omp-pocket status` 会提醒。

## 更新与回退

**升级到 2.15.0**　先保存未发内容，等任务、审批和上传结束。再[更新 Bun](#更新-bun)，然后更新 Pocket，沿用原图标和绑定。更新主机后点会话标题，在详情底部刷新，输入 `/health` 确认 Web 和 Host 都显示 `2.15.0`。装过菜单栏程序的，这次也要换，以前的都不会提醒。先更新 Pocket，再[换菜单栏程序](#更新菜单栏程序)，最后点一次菜单里的「开启系统通知…」。没换以前，OMP 的通知和以前一样。2.14 的菜单栏程序开着时，Codex 只加数字，手机不响。从 2.9.2 以前的版本升级时，开了通知的设备，顶部会问一次通知里要不要写出任务内容，点「开启」或「不用」，每台各选一次。早于 2.6.0 的安装还需要按新版锁文件安装本地绘图依赖。

**退回 2.14.1**　先点开菜单，把里面的都看一遍。不然还没响的那几条，旧版启动约 12 秒后会在手机上一条一条地响。看过的不响。菜单一次列 8 个，多的再点开一次，直到数字消失。退回以后，写完手机又是马上响，Codex 不发通知，Mac 上也不提醒。菜单栏程序不用换回去，数字照样有。再升级时，那时已经在等的只留数字，不再提醒。

**退回 2.14.0**　上面说的也适用。另外，结果还没看过的窗口不再留着，Pocket 启动后空闲满 5 分钟或你选的时间就收起，菜单里那一条和数字也跟着没了。

**退回 2.14.0 以前的版本**　不再列出[谁在等我](USAGE.md#谁在等我)，也不读 Codex。相关的文件留着不用，再升级时接着用，这中间写完的回复会算没看过。

**退回 2.9.2 以前的版本**　通知回到只写状态，还没送出的提醒会丢，再升级时可能要重新选。

沿用原主机、数据目录和配对。保留原有发现范围、专用收件夹和项目材料。更新前备份配置和数据。升级后从原图标刷新，输入 `/attach` 检查地址和[分享状态](SHARING.md)。

**回退前**　结束需要汇总的任务，核对所有「待核对」和「未发送」记录，再按下文备份。2.0 没有协作界面，无法还原 2.1 的分组视图。回退后避免重新发送状态不明的指令。

**已经是 2.0 或更新的 ZIP 安装**　在原程序目录逐条运行：

1. `./omp-pocket update --check`，看有没有新版。
2. `./omp-pocket stop`。没有停下时，按提示处理完再运行。
3. `./omp-pocket update`，核对版本后输入 `yes`。
4. `cd ~/omp-pocket`。这个窗口还停在换下来的旧文件夹里，不重新进入，用的还是旧版。
5. `./omp-pocket start`，再运行 `./omp-pocket check`。

更新器核对正式版本、安装标识、两个附件的摘要和 ZIP 内容，在旁边准备好新程序才切换。原程序留在同级备份目录。再早的副本不会自动删除，从 2.9.2 起更新后会列出位置，确认里面没有自己的文件就可以删。最后核对原有登录项及菜单栏应用。Git 工作副本和受管安装继续走各自原流程。

要退回上一版，把第 3 步换成 `./omp-pocket update --rollback`，其余相同。它切回上一次完好的备份，用户数据独立保留。备份被改动时请先核实，勿强行覆盖。

**更新最后报错时**　运行 `cd ~/omp-pocket` 和 `./omp-pocket --version`。还是原来的版本号，说明没有换。显示新版本号，说明已经换好。两种情况都可以运行 `./omp-pocket start` 接着用。最后一行是 `Release self-check failed`，说明 Bun 版本不够，先[更新 Bun](#更新-bun)。写着「本机服务暂不可用」，多半是连不上 GitHub、磁盘满了，或另一个更新还没结束，处理后再更新一次。

升级会保留当前域名、绑定、历史及原生模式开关。首次添加电脑、从另一台设备续写或在内网新装，见[工作台说明](WORKSPACE.md)。

先查看[版本记录](RELEASE.md)。在 Mac 终端运行 `cd ~/omp-pocket` 和 `./omp-pocket --version`，记下原版本，保留旧源码或压缩包。先处理 `/queue` 中的待发任务，保存草稿和未交的答案，处理附件并等 Mac 任务结束。保留原来的主屏幕图标和网站数据。

**当前是 1.x**　沿用下面的 ZIP 或 Git 步骤升级。完整备份独立的程序目录、配置和工作目录。仅保留新版程序不能找回旧数据。

从 1.2.x 至 2.8.0 升级到 2.15.0 时，先确认自己使用的安装方式。**先复制旧页面里未提交的批注和审阅稿。** 部分早期版本未在本机持久保存这些内容，升级无法找回。更新 Mac 后，在原图标里点会话标题，点底部刷新，确认版本为 `2.15.0`。不要删除图标或清空网站数据。使用 `/review` 添加批注，有一轮已提交的修改要求后，用 `/accept` 逐条验收。

按原来的安装方式选择一条路径。如果 `./omp-pocket stop` 提示仍有任务、审批或上传，先处理再重试，确认服务已停止后再替换文件。

- **下载 ZIP 安装**　从[本版发布页](https://github.com/harryhuang0719/OMP---Pocket/releases/tag/v2.15.0)下载 [OMP-Pocket-2.15.0.zip](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/OMP-Pocket-2.15.0.zip) 和 [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/SHA256SUMS)。在下载目录执行 `shasum -a 256 -c SHA256SUMS`，确认文件名和 `OK`。先解压到单独的空目录，在旧目录执行 `./omp-pocket stop`。把旧目录改名留作回退，移动新的 `omp-pocket` 文件夹到原位置。配置与历史保留在原主机，已有自启的用户请核对启动路径。
- **用 Git 安装**　在项目目录运行 `git status --short`。确认没有需要保留的本地改动、分支和远端无误后，依次执行 `./omp-pocket stop` 和 `git pull --ff-only`。遇到冲突先保留自己的文件。

两种方式更新后，都要在 Mac 终端逐行执行以下命令安装依赖并启动服务。若有一行报错，先解决再继续。

```sh
cd ~/omp-pocket
chmod +x ./omp-pocket ./*.command ./macos/build.sh
bun install --frozen-lockfile --ignore-scripts
./omp-pocket doctor
./omp-pocket start
./omp-pocket check
```

用 `./omp-pocket --version` 核对新版本。回到原浏览器或图标，点会话标题，在详情底部刷新，检查 `/resume` 和 `/lab`。如已开启原生新建，可在可控制的 Mac 会话输入 `/skills`。页面仍显示旧版时，退出原图标再进入，保留网站数据和绑定。

如果更新失败，先停服务，将旧源码放回原路径，重新执行 `cd ~/omp-pocket`，用旧版自带的 `bun.lock` 重装依赖，再启动。遇到涉及数据格式的版本变更，请先看[版本说明](RELEASE.md)。

从 1.8.x 至 1.10.0 升级时，收藏和阅读位置留在原浏览器里。更新主机并刷新原图标后，点会话标题确认 `2.15.0`，输入 `/unread all` 验证「未读」列表。没有新消息时，列表会显示空状态。回退到 1.9.0 会失去跨会话未读，1.8.x 还会失去首条跳转，1.7.x 及更早版本没有收藏和续读。请保留网站数据。

### 更新菜单栏程序

菜单栏程序单独构建，更新 Pocket 不会换掉已安装的那个。图标旁边[谁在等我](USAGE.md#谁在等我)的数字从 2.14.0 起才有，[走开再响](USAGE.md#什么时候提醒)和 [Mac 上的提醒](USAGE.md#mac-上的提醒)从 2.15.0 起才有，换成新的才会出现。OMP 的会话还要[允许列出 Mac 历史](USAGE.md#谁在等我)才有这些。还没装过的，按[登录时自动启动](#登录时自动启动)安装。

先更新 Pocket，再换菜单栏程序。更新好 Pocket 以后，在终端逐行执行：

```sh
cd ~/omp-pocket
build_dir="$(mktemp -d)"
./macos/build.sh "$build_dir"
open "$build_dir" ~/Applications
```

Finder 会打开新旧程序所在的两个文件夹。备份旧程序，点「退出菜单栏，保留服务」，再把新程序拖过去替换。重新打开，执行 `./omp-pocket autostart status`，如显示 `approval`，请在系统设置中确认。

最后点菜单栏的 OMP 图标 →「开启系统通知…」，系统问的时候选「允许」。点一次就行。以后再换新程序，菜单里又出现这一项的话，再点一次。同一台 Mac 上装了两份不同的 Pocket 菜单栏程序，例如一份是单位给的、一份是自己装的，每一份都要单独允许，也可能各提醒一次。

### 从 1.2.0 升级

连续答题界面可连接 1.2.0 的 Mac 后台。**手机创建空目录需要 1.2.1 的服务端**。如果手机上看得到项目列表却没有「添加项目」，请先确认已按上面的步骤更新并重启 Mac 服务，再从原图标刷新。正在等待回答时请先处理题目，再更新服务。

Mac 端新加了「添加项目…」菜单，文件夹选择器也可创建新目录。已有菜单栏程序请单独更新。`./omp-pocket project list` 可核对现有目录，删掉入口不会删除文件。

## 从 1.1 更新到 1.2

1. 按[更新与回退](#更新与回退)更新 Mac 源码和锁文件依赖，再重启 Pocket。新依赖 Temml 在浏览器内把常用公式排成 MathML。浏览器包与离线演示均包含对应许可。旧网页不能使用新版的提问和项目接口。
2. 已有图标继续使用，先处理未发送的附件和文字，再点会话标题 → 底部刷新。确认显示 `2.15.0`。原有绑定、通知偏好、`/new` 模式和历史保留。更新不会自动登记目录。
3. 要用「项目目录…」菜单，请按上文另行更新菜单栏程序。只用命令行时，在 Mac 终端执行 `./omp-pocket project list` 即可核对，不要求安装菜单栏。按[登记与管理项目](USAGE.md#登记与管理项目)添加目录。
4. 项目登记会核对磁盘与目录标识。若登记的就是 Pocket 的源码目录，而这次升级用新的文件夹替换了旧目录，原登记会失效。核对路径后重新登记，再从手机选择。用 Git 原地更新通常不改变目录标识。

回退前请先在新版中处理等待中的问题，关闭为项目启动的空闲后台，保留运行数据。旧版本不识别新增项目设置。若覆盖了菜单栏程序，回退时一并还原原程序并核对登录状态。

## 从 1.0 更新到 1.1

先处理未发附件和运行中的任务，按上面的步骤更新 Mac 源码和依赖。新增的 `pdfjs-dist` 和 `fflate` 用于在设备内阅读 PDF 与 Office 文件。只换手机图标无法升级本机服务。服务重启后，原图标重新连接并刷新页面即可。点会话标题核对版本，打开 `/health`，检查网络往返耗时和服务状态。

原生 `/new` 与 `/isolated` 设置、手机绑定和通知偏好继续使用。新记录功能从升级后开始。保活使用 macOS 自带的 `caffeinate -i`，与 Pocket 进程绑定。服务退出后不会另留常驻保活程序。停服或换机前仍要确保后台任务已结束。

PDF.js 以及标准字体、字形映射随依赖安装，直接从自己的受保护站点读取。相关许可证位于 `node_modules/pdfjs-dist/LICENSE`、`cmaps/LICENSE`、`standard_fonts/LICENSE_*`。fflate 的 MIT 许可包含在浏览器包里。

## 数据留在哪里

2.0 新增的 `hosts-v2.json` 记录主机间的授权来源，`*-v2.sealed` 和对应的 `*-v2.key` 保存加密指令记录和临时交接副本，2.14.0 起还有哪些会话看过。内网安装的 `private.caddy`、`gateway.secret` 和 `network-data` 含敏感材料。整体离线加密备份，禁止放进代码仓库。更新器把最近一次切换的程序位置和摘要写在 `version-backup.json`。

| 路径 | 内容与处理 |
| --- | --- |
| `~/omp-pocket/` | 源码、演示和操作图例。Git 备份只包含项目文件 |
| `~/.config/omp-pocket/` | 新安装的设置、隧道令牌、设备信任和 `notifications.secret`（推送凭据、订阅、各设备的通知选择和还没送出的提醒）。目录只允许自己访问，文件权限为 600。[只给 Pocket 用的 Bun](#更新-bun) 放在里面的 `bin/bun`。不要上传整个目录 |
| `~/.config/omp-pocket/codex.json` | 要读的 Codex 文件夹在哪里。`./omp-pocket codex on` 写入，`./omp-pocket codex off` 删除，没有这个文件就不读。换电脑、换用户名或移动 Codex 文件夹后，重新执行一次 |
| `~/.local/share/omp-pocket/` | Pocket 索引、会话正文和 Mac 会话的已发附件。只在可信的加密备份里保留 |
| `~/.local/share/omp-pocket/projects-v1.json` | 本机项目名、路径、目录标识和启动偏好。文件仅限当前用户读取，换机后重新登记，不进仓库 |
| `~/.local/share/omp-pocket/mac-start-*.json` | 启动时指定过模型或推理强度的 Pocket 窗口的进程号和选项。供核对窗口归属，正常关闭后清理，请勿迁移 |
| `~/.local/share/omp-pocket/library-v1.json` | 显示名、置顶、归档、技能收藏、快捷命令、保活偏好和最近任务的校验记录。只供当前 Mac 用户读取，随用户数据保护，别放到仓库。快捷命令中不要存密钥。 |
| `~/.local/share/omp-pocket/waiting-v2.sealed`、`waiting-v2.key` | [谁在等我](USAGE.md#什么时候算看过)里哪些看过，还有多久提醒。加密保存，只有时间、来自 OMP 还是 Codex、由会话编号算出的代号、你设的分钟数，和有没有菜单栏程序在告诉它你在不在。两个要一起备份。放回旧备份后，备份以后写完或看过的会重新算没看过。丢了或打不开时自动重建，当时已经写完的都算看过，提醒回到 15 分钟，关掉过的也会重新打开。想主动重来，先 `./omp-pocket stop`，再删掉这两个文件 |
| `~/Workspaces/OMP-Pocket/` | 手机新建工作区、项目文件和工作区附件 |
| `~/Workspaces/OMP-Pocket/Projects/` | 从手机「添加项目」创建的空目录及后续工作文件。请和其他个人项目一起备份 |
| `~/.omp/agent/` | OMP 自己的配置、身份和原生记录，按 OMP 的备份方式处理。换机时重新登录模型 |
| 手机 Safari 或主屏幕 App | 浏览器密钥留在设备里。已连接工作会话的文字草稿和[批注、缩略图及验收进度](USAGE.md#草稿怎么找回)默认在本机加密保留 24 小时。未发附件和当前阅读位置只在网页内存中。右栏偏好和分栏比例只保存在当前浏览器 |

换电脑前先停写并备份用户数据。新 Mac 重新设置 Access、令牌和设备信任，检查原项目目录和 OMP 记录是否仍可用。不要复制旧套接字、进程号或用空目录替换历史数据。只有源码压缩包时无法找回原会话和附件。

**检测到原有部署**　安装器在其他配置目录发现原有 Pocket，或在缺少配置时发现已保存的会话、项目或资料库，会拒绝写入。不要删除这些目录绕过保护。先备份，确认你正在使用哪个 Mac 账号和哪份安装。

## 彻底停用外网

先撤销设备、关闭自动启动并停服。在 Cloudflare 移除仅供 Pocket 使用的发布路由和对应 DNS 记录，确认入口失效后再清理独立隧道和 Access 应用。不要影响同账号下的其他应用或域名。域名续费和模型订阅要在各自的服务商处单独处理。本机文件不会随停服删除。

## 会话交接

两种工作会话都使用带标题、工作目录和唯一 ID 的 OMP v3 记录。原生新建在 `~/Workspaces/OMP-Pocket/Mac-<编号>/` 启动，直接使用 Mac 的 OMP 和历史库，项目目录仅用于整理文件。隔离工作区在 RPC 启动后登记选择器条目。手机通过独立索引恢复 Pocket 工作区。原生 Mac 记录使用下面的单独入口。Mac 选择器可从主目录、已有的 `~/tmp` 和对应工作目录找到记录。其他目录按 Tab 查看所有项目。相关行为见 [OMP 19.6.1 会话发现与切换](https://github.com/can1357/oh-my-pi/blob/v19.6.1/docs/session-switching-and-recent-listing.md)。

**原生会话**可用 `./omp-pocket mac` 连接 Pocket 启动的后台窗口。若要用另一个原生 OMP 接手，等任务完成后关闭该后台窗口，再用 `/resume`。在手机端输入 `/close` 后点「关闭后台」，或者选「仅断开手机，保留后台」。手动启动的原 Mac 终端始终只断开手机。

**隔离工作区**接手前用手机 `/handoff`。工具进行中、仍有排队消息或等待 Mac 处理时，Pocket 会拒绝交接。确认后，手机停止这条会话的写入，原 Mac 终端使用显示的 `/resume` 命令继续。Mac 仍占用该记录时，手机不会启动第二个写入进程。在 Mac 切换会话或关闭该窗口后，可以从手机 `/resume` 恢复。若想保留原窗口并实时协作，用 `/collab` 主动分享。

## Mac 原生目录

Mac 目录是单用户功能。启用后，已通过 Access 和设备签名的手机能看见当前 OMP 配置下的活跃窗口和本机可恢复记录。请只在自己的电脑与受信设备间使用。

- 设备签名通过后，按需列出标题、项目简称、时间、状态和编号。只有选中的窗口才交给 Pocket 接续。可见历史只投影最近 60 行对话文字，不会把工具参数、模型推理、原始日志或 Collab 控制链接发给前端。消息或标题本身可能含有敏感文字。
- 若要让新开的交互式 OMP 自动分享，请先确认确实需要对所有新窗口生效。把 `collab.relayUrl` 设为 `ws://127.0.0.1:17864`，核对回环地址后再把 `collab.autoStart` 设为 `control`。自动分享也会出现在仅接入已分享窗口的部署中。需要全局只读可设为 `view`，停用自动接入可设为 `off`。修改配置时不要改变 `tools.approvalMode`。见 [OMP 原生 Collab](https://github.com/can1357/oh-my-pi/blob/v19.6.1/docs/collab.md)。
- Mac 历史按本机索引匹配，手机无法提供任意日志路径或运行命令。二次检查持有状态后，从原工作目录用原生 `omp --resume` 恢复。项目的常规工具审批仍由 OMP 决定。日志没有记录的临时命令行选项无法回放。Mac 原本的目录权限和工具范围可能比手机独立工作区更广。
- 从手机恢复的 Mac 窗口运行在本机专用 tmux，系统终端运行 `./omp-pocket mac` 列出窗口，`./omp-pocket mac 编号` 接入。手机离开后仍在运行或等待审批的窗口会保留。长期空闲、未连接桌面用户的 Pocket 后台可由会话列表关闭，也会在连续空闲 5 分钟后自动收起。还有后台任务，或者 OMP 问了你一句、还没等到回答时，不会自动收起。结果你还没看过的，写完满 4 小时后才开始算空闲时间。恢复历史只在显式确认后才启动。
- 清除浏览器站点数据可能丢失设备私钥。丢失设备时从原 Mac 撤销信任，并处理外层 Access 登录。不要上传私有运行目录、实际日志、控制链接、模型凭据或设备密钥。

## 附件和窗口归属

- 独立工作区内的 `attachments/` 和 Mac 本机的 `~/.local/share/omp-pocket/attachments/` 保存已发送的原件。各批次有独立目录。它们属于用户数据，不进源码仓库。迁移 Mac 要另行保留这些目录。
- 手机只提交目录索引和当前会话的标识。服务会重新检查当前原生 OMP、专用 tmux 的进程身份、启动参数、唯一窗口、参与人数、在用状态和等待状态。无法核验时保留窗口。普通 Mac 终端不接受后台关闭请求。
- 只在选择历史时读取有限的近期对话文字。不自动把整份记录交给手机。升级恢复只在原进程身份与原权限仍匹配时重新连接原生窗口，不重新启动历史任务。设备登录密钥与临时通道相互独立。

## 图标

OMP 标识和图标保留[来源说明](../web/omp/SOURCE.md)和[原许可](../web/omp/LICENSE)。本项目是单用户配套工具。
