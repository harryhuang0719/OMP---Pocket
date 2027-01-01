# OMP Pocket 在 Linux 与 WSL 上

[English](LINUX.en.md) · [首次安装](INSTALL.md) · [Mac 运行与恢复](RESTORE.md) · [手机操作](USAGE.md) · [开发者复验](QA.md)

**项目工作台**　主机已开启会话发现和原生新建时，可以打开 [`/hub`](HUB.md)，在同一项目里查看材料、会话和成果。只分享一个窗口时继续用 `/attach`。

**v2.15.0 稳定版**　Mac、Ubuntu 和 WSL2 使用同一个安装包。只想试界面，可直接在电脑上打开 `OMP-Pocket.html`，无需登录。

校验并解压后，普通用户可用 `./omp-pocket install --terminal` 运行[安装向导](WORKSPACE.md)。已有 VPN 且手机能直达主机时，可选[内网入口](WORKSPACE.md#局域网或已有-vpn)。以下为公网手动流程，先让 OMP 在 Ubuntu 里回答一句话，再用自己的域名、Cloudflare 和邮箱配对。Pocket 和 OMP 需要在同一台主机或同一个 WSL2 发行版里。手机显示 Linux 或 WSL2，命令仍可用 `/mac`。

Ubuntu 的回归测试在 arm64 虚拟机上运行。此前的 v1.9.0 已在 WSL2 x64 和 iPhone 上完成配对、`/lab` 和真实会话收发测试。升级后请用自己的手机再试一次，尤其是合盖和唤醒。

## 支持范围

- 目标系统为 Ubuntu 22.04、24.04 和 26.04，架构为 x86_64 或 arm64。WSL2 需要启用 systemd。WSL 1、Ubuntu 20.04 和其他发行版暂未适配。
- 依赖下限：Python 3.10、tmux 3.2、cloudflared 2025.4.0、OMP 19.6.1 独立版。
- 一套 Pocket 只服务同一个发行版里的 OMP。要在手机上跟进的 OMP 会话和项目，都要在这个发行版里运行。Windows 原生的 OMP（omp-windows-x64.exe）不在范围内：WSL 里的 Pocket 看不到 Windows 一侧的进程和会话。

## 和 Mac 版的差别

- 照片要先装 ImageMagick，见[照片](#照片)。Linux 只缩小大图，不放大小图。
- 隔离工作区只有五个文件工具：ls、read、write、edit、grep，没有 bash，不能运行命令。要跑命令，用 /mac 打开原生 OMP 会话。
- 没有长任务防休眠。/health 里「防止空闲睡眠」一行显示「关闭」，点「长任务保持唤醒」开关提示「此操作不可用。」。
- 没有菜单栏程序。登记已有目录用 `./omp-pocket project add`，开机自启用 systemd 用户服务（`./omp-pocket autostart on`）。
- 没有[谁在等我](USAGE.md#谁在等我)的数字，因为它在菜单栏程序里。`./omp-pocket codex on` 在这里也有，用来在手机上列出 Codex 的会话，`./omp-pocket codex` 写着有几个在等你。打开以后，Codex 写完一分钟内，开了通知的手机会响。写完那一刻 Codex 的窗口在最前面的除外：那样算你读过了，哪怕你已经走开。要走开等它，先切到别的窗口。读 Codex 在 Ubuntu 22.04、24.04 和 26.04 上用按它的格式生成的记录测过：能读，读过之后它的文件夹原样不动。
- Pocket 在这里不知道你在不在电脑前，所以没有「[走开再响](USAGE.md#什么时候提醒)」，OMP 的通知和以前一样，写完就响。`./omp-pocket remind` 也有，只会告诉你没有可以设的。
- Ubuntu 主机的 umask 常是 002，Codex 新建的文件夹可能因此让同组用户也能改。Pocket 不读这样的，会写明别人能改，让你用 `chmod go-w` 去掉。去掉以后又出现的，按[开始前](#开始前)把 umask 改成 022，再重新打开 Codex。WSL2 一般就是 022。
- /lab 没有系统沙箱，系统级隔离只在 Mac 上有。
- `./omp-pocket doctor` 多查几项 Linux 专有的设置，见[排查](#排查)。

## 开始前

**已有 Mac 在运行 Pocket**　请另建一个子域名、一条 Cloudflare 隧道，用新的令牌完成 Linux 安装。[部署指南第 4 至 6 步](INSTALL.md)介绍了创建方法。不要把 Mac 上的 ~/.config/omp-pocket 拷过来。两台电脑同时使用同一个 Tunnel 令牌会让手机请求分流到两台电脑。

WSL 上先确认下面两件事。

1. **启用 systemd**。运行 `ps -p 1 -o comm=`，输出应为 `systemd`。若没有，按[微软说明](https://learn.microsoft.com/windows/wsl/systemd)编辑 `/etc/wsl.conf`。在已有 `[boot]` 节中补充设置，或新增下面两行。先保存所有 WSL 发行版里的工作，再在 PowerShell 执行 `wsl --shutdown`，并重新打开终端。

   ```ini
   [boot]
   systemd=true
   ```

2. **用普通用户**。Pocket 不能用 root 运行。用 `wsl --import` 导入的发行版可能默认以 root 登录，这时 setup 会拒绝并提示「请使用普通 Linux 用户，不要加 sudo。」。你并没有加 sudo，要做的是新建一个普通用户并设为默认用户：在 root 终端执行 `adduser example` 和 `usermod -aG sudo example`（把 example 换成你的用户名），在 `/etc/wsl.conf` 里加上下面一节（原有的 `[boot]` 保留），再在 PowerShell 执行 `wsl --terminate <发行版名>`，重新打开终端。`./omp-pocket doctor` 在 root 下运行时也会提醒这一点。

   ```ini
   [user]
   default=example
   ```

再看 umask。WSL 终端一般是 022；经 PAM 登录的 Ubuntu 主机常是 002，这时 OMP 新建的目录和会话文件组可写，Pocket 会拒绝打开。运行 `umask` 查看；输出是 `0002` 时，在 `~/.profile` 末尾加一行 `umask 022`，重新登录后生效。已经用过 OMP 的，再执行一次 `chmod -R go-w ~/.omp/agent/sessions` 修好已有的会话。`./omp-pocket doctor` 发现组可写的会话目录时会给出这条 chmod 命令；这时终端的 umask 如果还会让新目录组或他人可写（例如 002），同一行会接着提醒改 `~/.profile`。项目目录的处理见[登记项目](#登记项目)。

## 下载并校验

从 [v2.15.0 发布页](https://github.com/harryhuang0719/OMP---Pocket/releases/tag/v2.15.0) 的 **Assets** 下载 [OMP-Pocket-2.15.0.zip](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/OMP-Pocket-2.15.0.zip) 和 [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/SHA256SUMS)。两个文件要来自同一仓库的同一版。保留原文件名。已有 `~/omp-pocket` 的用户先看[更新与回退](#更新与回退)。

把文件放进 Linux 主目录。WSL 用户可以从 Windows 的下载目录复制，先把 `example` 换成自己的 Windows 用户名。下载目录里有以前的 `SHA256SUMS` 时，先移走再下载，不然新文件会叫 `SHA256SUMS (1)`。普通 Ubuntu 用户跳过这一步。

```sh
cp "/mnt/c/Users/example/Downloads/OMP-Pocket-2.15.0.zip" "/mnt/c/Users/example/Downloads/SHA256SUMS" ~/
```

在 Ubuntu 终端里安装解压工具，核对文件。看到 `OK` 和 `No errors detected` 才能继续。校验不通过时请重新下载。

```sh
sudo apt update
sudo apt install unzip
cd ~
sha256sum -c SHA256SUMS && unzip -tq OMP-Pocket-2.15.0.zip
```

**仅限首次安装**　以下命令只在目标目录不存在时解压。若没有列出四个文件名，请先检查目录。

```sh
cd ~
test ! -e omp-pocket && test ! -L omp-pocket && unzip -nq OMP-Pocket-2.15.0.zip && cd omp-pocket &&
  ls README.md package.json omp-pocket docs/LINUX.md && chmod +x ./omp-pocket
```

仓库、配置和数据都放在 Linux 文件系统里，不要放在 `/mnt/c`。Windows 挂载盘上的文件权限可能无法通过检查。

## 安装依赖

```sh
sudo apt install python3 tmux lsof unzip curl openssl qrencode
```

要在手机上发照片，再装 ImageMagick，按版本选一条：

| Ubuntu | 命令 |
| --- | --- |
| 22.04 | `sudo apt install imagemagick` |
| 24.04、26.04 | `sudo apt install imagemagick libheif-plugin-libde265` |

22.04 没有 `libheif-plugin-libde265` 这个包，两个包写在一条命令里时整条都会失败；22.04 只装 imagemagick 就能解 HEIC。不确定版本时运行 `./omp-pocket doctor`，它按这台电脑的版本给出命令。

按 [Cloudflare 官方软件源](https://pkg.cloudflare.com/)安装 cloudflared 2025.4.0 或更新版本。

```sh
sudo mkdir -p --mode=0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install cloudflared
```

如果你已经配过旧的软件源，请对照官方页面核对签名密钥和源地址。

Bun 需要 1.4.5 或更新。安装脚本要用 unzip，上面已经装过。已有旧版的，执行同一行命令即可更新：

```sh
curl -fsSL https://bun.com/install | bash -s bun-v1.4.5
```

装完重新打开终端，让 `bun` 命令生效，再安装项目依赖：

```sh
cd ~/omp-pocket
bun install --frozen-lockfile --ignore-scripts
```

## 安装 OMP 并登录

先运行 `omp --version`。已有可用的独立版时，沿用当前版本和登录，跳过下面的安装命令。首次安装请先查看[安装脚本](https://omp.sh/install)，示例使用本项目 Ubuntu 测试环境的独立版。请在同一个发行版的终端里执行。

```sh
curl -fsSL https://omp.sh/install | sh -s -- --binary --ref v19.6.1
export PATH="$HOME/.local/bin:$PATH"
omp --version
cd ~
omp login
```

首次安装按示例保留 `--binary --ref v19.6.1`。看到 `omp/19.6.1` 后，按 OMP 提示登录。运行 `omp` 请它回复一句话，确认后退出。不要在聊天里发送 API 密钥。

Pocket 启动的 OMP（/mac 恢复的会话、项目会话、隔离会话、/lab）只用 OMP 自己的登录和默认目录 `~/.omp/agent`，看不到终端里的环境变量，与 Mac 相同。下面三种情况会让这些会话调不了模型，请改掉：

- 用 `*_API_KEY` 环境变量登录；
- 设置了 `OMP_PROFILE`、`PI_CODING_AGENT_DIR` 或 `PI_CONFIG_DIR`；
- 设置了 `XDG_DATA_HOME`，并且 `$XDG_DATA_HOME/omp` 存在。

最后在项目目录运行本机检查：

```sh
cd ~/omp-pocket
./omp-pocket doctor
```

带 × 的行必须先解决。成功后会显示「本机依赖检查通过」或 `Local dependency checks passed`。需要固定命令行语言时，先运行 `export OMP_POCKET_LANG=zh` 或 `export OMP_POCKET_LANG=en`，恢复自动选择时运行 `unset OMP_POCKET_LANG`。手机的语言偏好单独保存在每台设备上。

### 反馈安装进度

需要把自检结果发给协助安装的人时，在项目目录用普通用户执行以下命令。

```sh
./omp-pocket doctor --summary
```

它只做本机检查，列出 Pocket 版本、系统类型、架构和固定项目的检查结果。看「需处理」确定缺少的工具，「请核对」中可能包括照片转换、二维码或系统设置。必要项失败时返回非零状态。需要详细原因时在本机运行 `./omp-pocket doctor`。

摘要不会自动发送，也不会访问会话记录、启动隧道或更改系统设置。分享前请先过目。完整日志、域名、令牌和设备编号只留在本机。摘要通过不代表已经完成登录、配对、常开或真机测试。

## 配置 Cloudflare 并启动

先按[部署指南](INSTALL.md)第 4、5 步准备域名并设置仅允许自己邮箱登录的 Access 策略。再做第 6、7 步，注意以下三点。

- 创建隧道后，跳过面板里的 `cloudflared service install`。Pocket 自己管理连接器。若已有系统服务，先核对它服务的隧道。只有确认是为此次 Pocket 重复安装且没有其他用途时才考虑 `sudo cloudflared service uninstall`。保留用于其他站点的服务。
- 用普通用户执行 `./omp-pocket setup` 和 `./omp-pocket start`，不要加 sudo。
- 终端输出的 **URL 路径**以 `/home/<用户>/` 开头、以 `/pocket.sock` 结尾。网页只有一个完整服务地址框时，填完整形式，例如 `unix:/home/example/.config/omp-pocket/pocket.sock`。

按[部署指南第 8 步](INSTALL.md)配对手机。在这台电脑的终端运行 `./omp-pocket check`、`./omp-pocket address` 和 `./omp-pocket pair`，核对手机显示的设备编号后再确认。

## 开机自启

自启用 systemd 用户服务。先按上文手动跑通手机连接，再执行：

```sh
cd ~/omp-pocket
./omp-pocket autostart on
./omp-pocket autostart status
```

- `./omp-pocket autostart on` 要求已经完成 setup，并且连得上当前用户的 systemd。它只登记、不启动，与 Mac 相同：下次开机或登录时由 systemd 启动，现在就要启动就执行 `./omp-pocket start`（单元已登记时，start 交给 systemd 启动）。当前有手动启动的实例在运行时，它会提示「执行 ./omp-pocket stop 再 start 后改由 systemd 管理」。在 WSL 上，它还会打印 Windows 一侧的三步（见[让 WSL 常开](#让-wsl-常开)），发行版名通常已经填好；没填时在 PowerShell 运行 `wsl -l -v` 查看。
- `./omp-pocket autostart status` 第一行是 `enabled`、`disabled` 或 `unavailable`，第二行说明服务是否在运行、是否由 systemd 托管，以及 linger 的状态。在 WSL 上还会提醒「WSL 常开还需在 Windows 上设置，见 docs/LINUX.md」。显示 `unavailable` 时，第二行写着原因，例如 systemd 没有运行。
- `./omp-pocket autostart off` 只取消登记，不停正在运行的服务，与 Mac 相同。
- linger 是推荐项。`autostart on` 会先不加 sudo 试 `loginctl enable-linger`；没有权限时，它提示你执行 `sudo loginctl enable-linger $USER`。在 WSL 上，任何一次以你的身份运行的 wsl.exe 都会拉起用户服务，可以不开；普通 Linux 主机要在开机后、没人登录时也能用，就需要 linger。
- 没有登记自启、手动 `start` 的服务，意外退出约 10 秒后也会自己重启。登记了自启的由 systemd 重启。两种情况都会接回手机上开着、OMP 还在运行的原生会话。
- 日常停服仍用 `./omp-pocket stop`：服务忙时会拒绝；停下后 systemd 不会再把它拉起来，单元仍是 enabled。`systemctl --user stop omp-pocket` 跳过忙碌检查，直接有序停服。`systemctl --user restart omp-pocket` 重启服务，不会结束手机开着的原生会话。
- 服务异常退出时，systemd 过 10 秒重启它；配置或权限问题、已有实例在运行这两种情况不重启。10 分钟内失败 5 次后不再重启，查明原因后执行 `./omp-pocket start`。由 systemd 托管时，连接器退出后由 Pocket 自己隔一会儿重连。
- 日志：`journalctl --user -u omp-pocket`，加 `-f` 持续查看。
- 单元文件是 `~/.config/systemd/user/omp-pocket.service`，由 `autostart on` 生成，不含任何秘密。仓库换了路径、整份换成新版，或换了 Python 之后，要重新执行 `./omp-pocket autostart on`。`./omp-pocket doctor` 如果提示「自启单元与当前仓库或版本不一致」，就是因为还没执行这一步。
- 代理：systemd 拉起的服务读不到只设在终端里的代理（例如写在 `~/.bashrc` 里的，或 WSL 只给 wsl.exe 拉起的进程注入的）。需要代理时写进 ~/.config/environment.d/ 下的 .conf 文件，执行 systemctl --user daemon-reload，再重启服务。例如 `~/.config/environment.d/proxy.conf`：

  ```ini
  HTTPS_PROXY=http://proxy.example:3128
  NO_PROXY=localhost,127.0.0.1
  ```

  重启服务用 `./omp-pocket stop` 再 `./omp-pocket start`。下次开机时 systemd 会自己读这个文件。`./omp-pocket doctor` 发现终端里设置了代理、服务却读不到时会点名缺了哪些。

## 让 WSL 常开

先按[开始前](#开始前)确认 `systemd=true` 已生效。Windows 与 WSL 的电源、登录和空闲设置由你管理。以下是可选的常开方式，执行 `wsl --shutdown` 会关闭全部发行版。

Pocket 不改 Windows 的设置。`./omp-pocket autostart on` 在 WSL 上会打印下面三步，发行版名通常已经填好；没填时在 PowerShell 运行 `wsl -l -v` 查看。在 Windows 上自己做一次：

1. **按需关闭空闲关机**。先运行 `wsl --version`。WSL 3.0.1 及以上如有「Keep WSL running」选项，可在 WSL Settings 打开。WSL 2.5.7 及以上也可按[微软的全局配置说明](https://learn.microsoft.com/windows/wsl/wsl-config)，在 `%UserProfile%\.wslconfig` 的 `[general]` 节写 `instanceIdleTimeout=-1`。保存工作后在 PowerShell 执行 `wsl --shutdown`。旧版先运行 `wsl --update`。
2. **Windows 登录时拉起发行版**：在「任务计划程序」里建一个普通权限的任务，触发器为你登录时，并每 10 分钟重复一次（用于 `wsl --shutdown` 或 WSL 升级之后重新拉起）；程序填 `C:\Program Files\WSL\wslg.exe`，参数填 `-d <发行版名> --exec /bin/true`。用 wslg.exe 不会弹出控制台窗口。发行版名可在 PowerShell 运行 `wsl -l -v` 查看。
3. **核对电源设置**。电脑睡眠时手机会断开，优先用 Windows 设置选择适合自己的电源计划。如确实需要接电常开，先记录原来的超时时间，再考虑 `powercfg /change standby-timeout-ac 0` 和 `powercfg /change hibernate-timeout-ac 0`。这会停用当前计划下接电时的自动睡眠和休眠，可能增加耗电。恢复时把 0 换成原来的分钟数。

另外几点：

- 注销 Windows 会结束 WSL；锁屏和切换用户不会。
- Windows 更新导致重启后能不能自动登录，取决于系统的 ARSO 策略，所以 Pocket 可能要等你登录后才起来。要在没人登录时也可用，只能用「不管用户是否登录都运行」的计划任务。这条路微软没有正式支持（WSL #9231 至今未关），只作进阶选项。
- `./omp-pocket doctor` 在 Linux 里只能读到 WSL 的版本，读不到「Keep WSL running」开没开。设好后关掉所有 WSL 窗口，过 1 分钟用手机确认仍能连上。

## 只接入一个窗口

保留「仅主动分享」时，在手机输入 `/attach` 或 `/mac`。点「控制」或「只读」，将完整命令粘贴到同一 Linux 用户、同一发行版里的原 OMP。命令须保留 `ws://127.0.0.1:端口`。不要只输入 `/collab`。接入后会话出现在列表中，无需开放历史。未出现时点「重新检查」，或在电脑执行 `./omp-pocket status`。[查看每种状态](SHARING.md)

仅在主机明确开启历史发现后，`/mac` 才显示在线与历史目录。

## 日常使用

### 接着读或关闭窗口

同时有多个会话时，输入 `/unread all` 查看未读列表。查看上文时，点新消息数或输入 `/unread`，从第一条新消息读起。点「返回原处」看刚才那一行。点「最新」回到末尾。

需要释放后台时，先确认任务已经结束。在 Pocket 启动的空闲会话中，点会话标题 →「关闭会话和后台」，看到「后台窗口已关闭，历史已保留」再到别处打开。里面还有后台任务时会先提醒，点「先不关」留着，点「停掉并关窗」一起结束。只想让手机离开时选「仅断开手机，保留后台」。已有终端继续由原来的操作者管理。

### 照片

装了 ImageMagick 才能把照片交给模型，命令见[安装依赖](#安装依赖)。没装时手机提示「这台电脑缺少图片转换工具，照片不能发给模型。请在电脑上运行 ./omp-pocket doctor 查看安装命令，或去掉照片后再发。」装了 ImageMagick 但解不了 HEIC 时提示「图片无法读取，请改用 JPEG 或 PNG。」，24.04、26.04 上 doctor 会告诉你缺哪个包。

宽或高超过 16000 像素的照片（例如全景图）在 Linux 上也会得到这句提示，请先裁小再发；Mac 上没有这个限制。从 iPhone「照片」里选的图，Safari 多半会先转成 JPEG；从「文件」选原图才是 HEIC。

### 隔离工作区

隔离工作区在这台电脑上只有五个文件工具：ls、read、write、edit、grep，不能运行命令。新建或恢复隔离会话时，会话里会出现一行提示：「这台电脑上的隔离工作区只能读写文件，不能运行命令。需要运行命令时，请用 /mac 打开原生 OMP 会话。」用 /mac 恢复原生会话需要 setup 里允许列出会话；要让 /new 和 ＋ 直接新建原生会话，再执行 `./omp-pocket native on`。

### 防休眠

Linux 上没有长任务防休眠。/health 里「防止空闲睡眠」一行显示「关闭」，点「长任务保持唤醒」开关提示「此操作不可用。」，保存的偏好不变。要让长任务不断，按[让 WSL 常开](#让-wsl-常开)第 3 步设置 Windows 电源。

### 登记项目

要登记已有目录，请在 Ubuntu 的 Pocket 目录运行以下命令。

```sh
cd ~/omp-pocket
./omp-pocket project add "$HOME/my-project" --name "我的项目"
./omp-pocket project list
./omp-pocket project remove 我的项目
```

`./omp-pocket menu` 里按 `d` 也能登记。目录要属于你，组和其他人不可写。登记被拒并提示「组或他人可写时，可执行 chmod go-w <目录>。」时，执行 `chmod go-w <目录>`。手机新建会话提示「会话目录暂不可用」时，执行 `chmod -R go-w ~/.omp/agent/sessions`，再按[开始前](#开始前)检查 umask。

项目放在 Linux 文件系统里。`/mnt/c` 下的目录过不了检查，登记时会提示放到 Linux 文件系统。Windows 一侧经 `\\wsl$\<发行版名>\home\<用户>\` 访问这些文件。

### /lab

只有已配对的设备能打开 `/lab`。它使用固定应答器，写入验证只触及测试文件。Linux 上没有系统沙箱，`bun run lab` 启动时会明确提示「Linux 无系统沙箱」。自托管版没有公开试用服务。

### 工具目录无法打开

在运行 Pocket 的 Ubuntu 用户下执行 `./omp-pocket --version` 和 `./omp-pocket skills`。若 OMP 只列出独立命令，2.15.0 会提示来源未标明，并保留能核实的本机命令。工具名不能用来判断 MCP 服务归属或授权。旧服务更新后，刷新原图标再核对 `/skills` 和 `/health`。

## 更新与回退

2.9.2 起需要 Bun 1.4.5 或更新。先更新 Bun，再更新 Pocket。用 `./omp-pocket doctor` 看后台用的是哪一份 Bun。路径是 `~/.bun/bin/bun` 的，执行[安装依赖](#安装依赖)里的 Bun 安装命令。路径是 `~/.local/bin/bun` 的，由 Pocket 向导安装，执行 `~/.local/bin/bun upgrade`。

其他项目还要用旧版 Bun 时，原来那份不用动，把新版放到 `~/.config/omp-pocket/bin/bun`，Pocket 会先用它。逐行执行：

```sh
cd "$(mktemp -d)"
curl -fLO https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-linux-x64-baseline.zip
echo "dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463  bun-linux-x64-baseline.zip" | sha256sum -c -
mkdir -p -m 700 ~/.config/omp-pocket ~/.config/omp-pocket/bin
unzip -jo bun-linux-x64-baseline.zip '*/bun' -d ~/.config/omp-pocket/bin
chmod 700 ~/.config/omp-pocket/bin/bun
~/.config/omp-pocket/bin/bun --version
```

第三行看到 `OK` 才继续，最后一行应显示 `1.4.5`。做完执行 `cd ~/omp-pocket` 回到程序目录。arm64 把文件名换成 `bun-linux-aarch64.zip`，校验值换成 `18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84`。文件要属于你自己，其他用户不能改写，否则 Pocket 不用它，`./omp-pocket doctor` 会说明原因。以后用 `~/.config/omp-pocket/bin/bun upgrade` 更新。

**已经用 ZIP 装在独立目录的 2.x**　先按下面「其他安装」的第 1 步保存和备份，更新 Bun，再在程序目录逐条运行：

1. `./omp-pocket stop`。没有停下时，按提示处理完再运行。从 1.11.0 至 2.8.0 升级，有会话早已做完却一直显示忙碌时，先在那个 OMP 窗口里运行 `/collab stop`。
2. `./omp-pocket update`，核对版本后输入 `yes`。提示核对安装目录的归属和写入权限时，先运行 `chmod -R go-w ~/omp-pocket`。
3. `cd ~/omp-pocket`。这个窗口还停在换下来的旧文件夹里，不重新进入，用的还是旧版，登记自启也会登记成旧版。
4. 开过自启的，运行 `./omp-pocket autostart on`。
5. `./omp-pocket start`，再运行 `./omp-pocket check`。

最后按 RESTORE 的说明刷新手机页面。要退回上一版，把第 2 步换成 `./omp-pocket update --rollback`，其余相同。

更新最后报错时，先运行 `cd ~/omp-pocket` 和 `./omp-pocket --version`。还是原来的版本号，说明没有换。显示新版本号，说明已经换好。两种情况都可以运行 `./omp-pocket start` 接着用。最后一行是 `Release self-check failed`，说明 Bun 版本不够。写着「本机服务暂不可用」，多半是连不上 GitHub、磁盘满了，或另一个更新还没结束，处理后再更新一次。

**其他安装**　按下面的步骤手动更换。

1. 保留未发的草稿、附件和审批内容，等进行中的任务结束。按[数据位置与备份](#数据位置与备份)保存一份私密备份。继续使用原来的 Ubuntu 用户。
2. 按[下载并校验](#下载并校验)核对新版。只做校验，先不要执行首次安装的解压命令。
3. 在旧目录运行 `./omp-pocket stop`。把压缩包解到单独的空目录，例如在主目录运行 `unzip -nq OMP-Pocket-2.15.0.zip -d ~/pocket-update-2.15.0`。给旧代码目录改名留作回退，再运行 `mv -T ~/pocket-update-2.15.0/omp-pocket ~/omp-pocket`。提示 `Directory not empty` 时，说明旧目录还没改名。保留原有配置和数据。
4. 用 Git 安装且跟踪 `main` 的用户可在工作区干净时执行 `git pull --ff-only`。之前使用测试分支的用户请改用上面的 ZIP 步骤。
5. 在新目录依次执行以下命令。

```sh
cd ~/omp-pocket
chmod +x ./omp-pocket
bun install --frozen-lockfile --ignore-scripts
./omp-pocket doctor
```

开过自启的，接着重新执行一次 `./omp-pocket autostart on`：仓库换了路径或整份换成新版后都要执行，它只重写单元、不启动服务。上面的 doctor 如果提示「自启单元与当前仓库或版本不一致」，就是因为还没执行这一步。

然后执行 `./omp-pocket start`，开没开自启都一样，它会等服务就绪。最后用 `./omp-pocket check` 和 `./omp-pocket --version` 核对，再按 RESTORE 的说明刷新手机页面。

回退时停服，把旧版文件夹放回 `~/omp-pocket`，重新执行 `cd ~/omp-pocket`，用旧版自带的 `bun.lock` 重装依赖；开过自启的，同样重新执行 `./omp-pocket autostart on`，再启动。只能回退到同样支持 Linux 的版本。

## 彻底停用

1. 趁服务还在运行，先用 `./omp-pocket revoke` 撤销全部设备，再依次执行 `./omp-pocket stop` 和 `./omp-pocket autostart off`。
2. 删掉单元文件：`rm ~/.config/systemd/user/omp-pocket.service`，再执行 `systemctl --user daemon-reload`。
3. 如果 linger 只是为 Pocket 开的，执行 `loginctl disable-linger`；提示没有权限时改用 `sudo loginctl disable-linger $USER`。
4. 在「任务计划程序」里删掉拉起发行版的任务；在 `.wslconfig` 去掉 `instanceIdleTimeout=-1`，或关掉「Keep WSL running」；按需恢复电源设置。
5. Cloudflare 一侧按[彻底停用外网](RESTORE.md#彻底停用外网)处理。

## 数据位置与备份

数据路径与 Mac 相同，见[数据留在哪里](RESTORE.md#数据留在哪里)：`~/.config/omp-pocket/`、`~/.local/share/omp-pocket/`、`~/Workspaces/OMP-Pocket/`、`~/.omp/agent/`，另有单元文件 `~/.config/systemd/user/omp-pocket.service`。WSL 上它们都在这个发行版的虚拟磁盘里。

- 备份：先 `./omp-pocket stop`，再在 PowerShell 执行 `wsl --export <发行版名> <备份文件>.tar`。备份里有隧道令牌、设备信任和会话，按私密文件保管。
- `wsl --unregister <发行版名>` 会把这个发行版连同上面所有数据一起删掉，不能恢复。

## 安全与暴露面

- **原生会话约等于你的 Windows 账户**。WSL 默认开着互操作和 `/mnt/c` 自动挂载，手机控制的原生会话可以直接运行 powershell.exe，并以你的 Windows 权限读写 C 盘。WSL 官方文档明说，发行版不是隔离同一个 Windows 用户的安全边界。Mac 上没有这一层。可以在 `/etc/wsl.conf` 里关掉 `[interop]` 和 `[automount]`（各写 `enabled=false`），代价是 explorer.exe、code、Docker Desktop 联动和上文从 `/mnt/c` 拷文件都不能用，而且这两个开关本身也不是安全边界。由你自己决定。
- **中继端口对 Windows 可见**。127.0.0.1:17864 在 WSL 的 NAT 模式下会转发到 Windows 本机，Windows 上的本地进程和同一台机器上的其他发行版都能连上。它们拿不到会话：授权要同时满足三个条件，对端是本发行版里同一用户的进程、在 OMP 的注册表里、持有房间密钥。剩下的风险是拒绝服务：占满 12 个连接位后，/collab 接不进来。
- **cloudflared 的 metrics 端口**同样会转发出去，里面有隧道 ID、连接器 ID、uid 和系统信息，不含令牌。
- **隧道入口只走 UNIX 套接字**。Windows 连不到 WSL 里的 UNIX 套接字，这一层不受影响。

## 复验

- Linux 通过不等于 Mac 通过；arm64 虚拟机通过也不等于 WSL x64 通过。iOS 模拟器和 `bun run menu:test` 只在 Mac 上跑。
- Mac 上照 [QA.md](QA.md#运行测试) 回归时，`bun run setup:test` 会顺带跑 `tests/linux_cli.py`，Linux 命令行逻辑在 Mac 上也会跑到；只跑这一个文件用 `bun run linux:cli`。
- 虚拟机：在 Mac 上用 `tests/linux/vm.sh`（要装 Lima 的 `limactl`）。三台是 opk-2204、opk-2404、opk-2604，即 Ubuntu 22.04、24.04、26.04 的 arm64 虚拟机，带 systemd，不挂载 Mac 的目录。`provision` 先同步代码再装依赖；之后改了代码，先 `sync` 再 `run`：

  ```sh
  tests/linux/vm.sh create opk-2404
  tests/linux/vm.sh provision opk-2404 --imagemagick
  tests/linux/vm.sh sync opk-2404
  tests/linux/vm.sh run opk-2404 -- bun run check
  ```

  `provision` 的图片选项：`--no-imagemagick`；`--imagemagick`（24.04、26.04 连 HEIC 插件一起装）；`--imagemagick-no-heif`（只用于 24.04、26.04）。不写时保持现状。
- 全量复验：在 detached、干净（未跟踪的文件也算）、目录名若是 12 位提交号就与 HEAD 一致的检出里运行 `python3 -I tests/linux/verify.py run --suite <mac|linux|image|facts|systemd> --target <mac|opk-2204|opk-2404|opk-2604> [--config <noim|im|im-heic>] --base <基线提交> --out <结果目录> [--only <正则>]`，各平台跑完后用 `python3 -I tests/linux/verify.py merge --out <结果目录>` 汇总。实测事实和 systemd 场景写在 `tests/linux/checks.py` 里，只在三台测试虚拟机里由 `verify.py` 运行：事实以虚拟机用户的身份跑，个别检查在内部用 `sudo -n`；systemd 场景经 `sudo -n` 以 root 跑。`tests/linux/vm.sh` 要在装了 Lima 的 Apple 芯片 Mac 上、从仓库的 Git 检出里运行；ZIP 解出的副本没有 Git，`sync` 不了。
- 核心清单：`format:check`、`check`、`omp:check`、`setup:test`、`install:test`、`station:test`、`diagrams:test`、`depth:test`、`results:test`、`inputs:test`、`lifecycle:test`、`public:test`、`readme:test`、`quotes:test`、`outline:test`、`reading:test`、`reading:live`、`language:test`、`linux:real`、`linux:e2e`、`mac:picker`、`share:test`、`mac:catalog`、`mac:approval`、`mac:idle`、`mac:back`、`mac:questions`、`project:test`、`workspace:pages`、`terminal:test`、`upgrade:test`、`e2e`、`catalog:payload`、`demo`、`lab` 冒烟，以及带 preview 后端的全部浏览器套件 `workflows`、`mobile:work`、`materials:test`、`mobile:continuity`、`delivery:test`、`results:use`、`inbox:test`、`review:test`、`approval:test`、`privacy:test`、`native:mobile`、`mac:browser`、`duo:identity`、`duo:reopen`、`browser`、`browser:webkit`、`terminal:chrome`、`terminal:webkit`。没有 ImageMagick、有 ImageMagick 各跑一遍；24.04 和 26.04 上再分有、没有 HEIC 插件。
- systemd 行为：autostart on、off、status；linger；重启虚拟机后服务自己起来；`systemctl --user restart omp-pocket` 后原生 tmux 会话还在；kill -9 bun 后自动重启，孤儿 cloudflared 被清掉，RPC 和 /lab 的 OMP 不残留；连接器退避重启；单元文件路径含空格、`%`、`$` 时能正常启动。
- WSL 实机验收（Windows 工作站，真 iPhone，约半小时）：
  1. 从 zip 安装，依次运行 doctor、setup，再配对。
  2. 设置 autostart on 和 WSL 三步，重启 Windows 并登录后，手机能连上；关掉所有 WSL 窗口，过 1 分钟仍能连上。
  3. 先用手机 /attach 复制完整的本机分享命令，在原 OMP 执行。仅在允许历史发现时验证 /mac 列表和恢复会话。新建项目和会话，再关闭后台；JPEG 和真机拍的 HEIC 照片；隔离会话读写文件正常，并看到不能运行命令的提示；/lab、/get、通知；防休眠开关提示「此操作不可用。」。
  4. 依次执行 `systemctl --user restart omp-pocket`、`./omp-pocket stop`、`./omp-pocket start`，原生会话都还在。
  5. Windows 睡眠、唤醒后，手机能恢复连接，WSL 的时钟没有落后。
  6. 在 `wsl --shutdown` 前后记录项目目录的 `stat -c '%d %i'`（有 Docker Desktop 的话，让它先起来）。
  7. `wsl --shutdown` 和空闲回收之后，设备、设置、任务库文件都完好。
  8. Windows 上的程序连 127.0.0.1:17864 时，Pocket 不接纳。
  9. 从手机向 /collab 会话发 `!echo test`，命令不会执行。
- 只能在一个平台上跑的测试，在另一个平台上打印 `SKIP <原因>`：`linux:real`、`linux:e2e` 只在 Linux 上跑，`bun test tests/mac-sips.test.ts` 只在 Mac 上跑。SKIP 不算通过。两边共用的 `check`、`setup:test`、`linux:cli` 不许有一条跳过。

## 排查

| 现象 | 先做什么 |
| --- | --- |
| doctor 有 × | 照那一行的提示处理，再运行 `./omp-pocket doctor` |
| 关掉 WSL 窗口后手机连不上 | 在 PowerShell 执行 `wsl --version` 核对版本，再对照[让 WSL 常开](#让-wsl-常开)逐步检查 |
| 开机后服务没起来 | 执行 `./omp-pocket autostart status` 和 `journalctl --user -u omp-pocket`。10 分钟内失败 5 次后 systemd 不再重启，处理后执行 `./omp-pocket start` |
| 睡眠唤醒后登录失败 | 用 `date` 和 Windows 的时间对比。Pocket 核对 Access 登录时只容许 5 秒误差，差得多时在 PowerShell 执行 `wsl --shutdown`，再打开 WSL 终端 |
| 502 | 先用 `./omp-pocket status`、`./omp-pocket address` 核对服务和 UNIX 路径。只有确认系统级连接器是专为此次重复安装时，才考虑 `sudo cloudflared service uninstall`。保留其他隧道 |
| 发照片提示缺少图片转换工具 | 按[安装依赖](#安装依赖)装 ImageMagick，不用重启服务 |
| 每张照片都提示「图片无法读取」 | 运行 `./omp-pocket doctor`，看有没有「转不了图片」一行；有的话，按它说的修好或移走那个转换工具 |
| 新建会话提示「会话目录暂不可用」 | 执行 `chmod -R go-w ~/.omp/agent/sessions`，再按[开始前](#开始前)检查 umask |
| 已启用私人检索，手机 `/health` 里没有它的入口 | 运行 `./omp-pocket doctor`；提示 mcp.json 组或他人可写时，执行 `chmod go-w ~/.omp/agent/mcp.json` |
