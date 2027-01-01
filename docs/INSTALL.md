# 在自己的 Mac 上安装 OMP Pocket

[English](INSTALL.en.md) · [回到首页](../README.md) · [Ubuntu 和 WSL2](LINUX.md) · [常见问题](#卡住了先查哪里) · [更新或停用](RESTORE.md)

**先试再买域名。** 在电脑上解压源码，双击 `OMP-Pocket.html` 即可离线体验。实际使用需要自己的模型账号。外网方案准备自己的域名与 Cloudflare，内网或已有 VPN 可以不用域名。源码里没有可以共用的服务器、账号或网址。

**安装向导**　先做完第 1 步，准备好 Homebrew 和它的 Python，在终端运行 `cd ~/omp-pocket && ./omp-pocket install`。向导可按需安装工具，设置连接并显示手机入口。它会问第 4–6 步得到的网址、团队名、邮箱、AUD 和隧道令牌，请先备好。还没备好也可以只装工具，问到「Pocket 子域名」时按 Control-C 退出，备齐后运行 `./omp-pocket setup`。启动后接着做第 7 步。双击 `Install Pocket.command` 效果相同，但从浏览器下载的脚本，macOS 第一次会拦下。这时打开「系统设置 → 隐私与安全性」，点「仍要打开」。只查看安装计划用 `./omp-pocket install --plan`。使用[局域网或已有 VPN](WORKSPACE.md#局域网或已有-vpn)请改走对应步骤。已有安装直接[查看升级说明](RESTORE.md#更新与回退)。

下面是使用自有域名的手动步骤。

1. **Mac 能自己回答问题**　先完成第 1–3 步。安装工具，登录模型，用 `doctor` 和本机演练排查环境。
2. **只有你能打开网址**　第 4–7 步先加邮箱登录，再连通隧道。这两项都在自己的 Cloudflare 账号下完成。
3. **配对常用设备**　第 8 步从主屏幕图标申请编号，再回 Mac 核对。已有网址可以[直接配对](#安装到主屏幕)。

## 开始前要准备什么

| 需要 | 用途和费用 |
| --- | --- |
| 一台自己的 Mac | 这篇教程按 Apple 芯片的 Mac 编写。远程使用时 Mac 要已登录、保持唤醒并联网。无需租服务器 |
| iPhone 或 iPad | 用 Safari 打开，可添加到主屏幕。建议先用最常用的设备配对。最多信任 4 个浏览器，可以同时使用 |
| 能用的模型账号 | OMP 负责调用你选的模型。准备支持登录的账号或 API 密钥，费用和额度由模型服务商决定 |
| 仅外网需要域名、Cloudflare 账号和一个能收信的邮箱 | 外网方案用域名提供固定网址，Cloudflare 核验邮箱并把请求送回 Mac。域名通常按年续费，已有可用域名可以复用 |

> **只给自己使用。** 新安装的 `/new` 默认在隔离工作区自动执行工具（YOLO）。开启原生模式后，手机可按 Mac 的 OMP 权限读写本机文件、使用已登录服务。即使使用独立工作区，也只应让自己信任的设备接入。两种工作模式都可能消耗模型额度。不要将站点开放给所有人，也不要把令牌、验证码、配对编号或模型密钥发给别人。

## 1. 下载项目，找到 Mac 终端

如果要用终端解压，可用 `ditto -x -k "/路径/源码包.zip" "/路径/空目录"`，避免中文文件名乱码。

1. 下载本版的 [OMP-Pocket-2.15.0.zip](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/OMP-Pocket-2.15.0.zip) 和 [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/SHA256SUMS) 到「下载」文件夹。如果只看到文件夹、没有 ZIP，说明 Safari 已自动解压。到废纸篓找回原来的 ZIP，放回「下载」再校验。打开「终端」执行 `cd ~/Downloads && shasum -a 256 -c SHA256SUMS`。看到 `OMP-Pocket-2.15.0.zip: OK` 才能继续。失败时请从同一发布页重新下载两个文件。双击 ZIP，打开解压后的文件夹。
2. 找到包含 `README.md`、`package.json` 和 `omp-pocket` 的文件夹，把这个文件夹重命名为 `omp-pocket`。按 **⌘C** 复制这个文件夹，按 **⇧⌘H** 打开个人主目录，再按 **⌘V** 粘贴。已有同名文件夹时请先看[更新方法](RESTORE.md#更新与回退)，不要覆盖。
3. 按 **⌘ 空格**，搜索「终端」并打开。下文的代码块在这里逐行粘贴，按回车执行。若报错，先解决这一行再继续。每次新开终端先回到项目目录。

```sh
cd ~/omp-pocket
ls README.md package.json omp-pocket
```

**看到三个文件名**就找对了。提示 `No such file` 一般是多套了一层文件夹，或名字还带着 `-main`。

## 2. 装好 Mac 需要的工具

先运行 `brew --version`。看到版本号，直接跳到下面的「安装依赖」。如果提示 `command not found`，按下一段安装。

**第一次用 Homebrew**　先执行以下命令。如果弹出开发者工具安装窗口，点「安装」并等它结束。提示已装好可以继续。

```sh
xcode-select --install
```

再按 [Homebrew 官网](https://brew.sh/)安装。以下是官网的安装命令。需要 Mac 登录密码时，终端输入不显示字符，输完回车即可。

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

安装结束后，**照终端末尾 `Next steps` 的提示执行添加 PATH 的命令**。重新打开终端，再次运行 `brew --version`，应能看到版本号。[Homebrew 安装说明](https://docs.brew.sh/Installation)

**安装依赖**　[Bun](https://bun.com/docs/installation) 运行网页和服务，需要 1.4.5 或更新，[Python](https://formulae.brew.sh/formula/python@3.14) 负责安装向导，[tmux](https://formulae.brew.sh/formula/tmux) 管理后台窗口，[cloudflared](https://formulae.brew.sh/formula/cloudflared) 连接隧道，[qrencode](https://formulae.brew.sh/formula/qrencode) 显示手机二维码。

```sh
brew install python tmux cloudflared qrencode
brew install bun
cd ~/omp-pocket
chmod +x ./omp-pocket ./*.command ./macos/build.sh
bun install --frozen-lockfile --ignore-scripts
```

提示 `bun was installed from the oven-sh/bun tap`，或其他项目还要用旧版 Bun 时，先看[更新 Bun](RESTORE.md#更新-bun)。后一种情况可以只给 Pocket 换新版。

## 3. 安装 OMP，先让电脑能回答问题

先运行 `omp --version`。若提示 `command not found`，继续安装。本机测试覆盖 19.6.1、19.7.0、19.8.6、19.8.15、19.8.16 和 19.9.1。其他版本可以先运行 `bun run omp:check`，约半分钟，不联网，也不读你的会话。它说对不上的部分，以电脑上显示的为准。已经有可用的独立版就跳过安装，保留自己的版本和登录。首次安装请先查看[上游安装脚本](https://omp.sh/install)。下面的命令选择 [OMP 19.6.1 独立版](https://github.com/can1357/oh-my-pi/blob/v19.6.1/README.md)。

```sh
curl -fsSL https://omp.sh/install | sh -s -- --binary --ref v19.6.1
export PATH="$HOME/.local/bin:$PATH"
omp --version
```

看到 `omp/19.6.1` 就装好了。若安装器提示 `is not in your PATH`，再按它显示的说明把路径加入终端配置，这样新开标签页也能找到 `omp`。

接下来在 Mac 登录模型账号。选择你能用的模型服务商，按提示完成浏览器登录，或在 OMP 的密钥提示处输入自己的 API 密钥。[OMP 登录说明](https://github.com/can1357/oh-my-pi/blob/v19.6.1/docs/providers.md)

```sh
cd ~
omp login
omp
```

进入 **OMP 对话框**后，用 `/model` 选模型，再发送「只回复 OK，不要使用工具」。能收到回复再往下走。这次对话可能消耗额度。建议用 OMP 保存的登录，单独在某个终端里临时设置的密钥不会自动带到后台。

按 **⌘T** 新开一个终端标签页，运行本机检查。

```sh
cd ~/omp-pocket
./omp-pocket doctor
```

看到「本机依赖检查通过」后，可以先用 `bun run lab` 试一次。只在这台 Mac 的浏览器里打开刚输出的一次性地址，发送「运行 YOLO 写入测试」，回终端输入 `check` 查看结果，输入 `quit` 退出。这里用固定回复和临时目录。**这个本机链接不能给手机用，也不要把它发布到外网。**

## 4. 购买或复用自己的域名

下面用 `example.com` 表示你买的域名。你只需要注册一次根域名，之后可以用 `pocket` 这个前缀组成手机网址，例如 `https://pocket.example.com/`。示例不能直接使用。

- **没有域名**　注册并验证 [Cloudflare 账号](https://dash.cloudflare.com/)，进 **Register domains** 搜索喜欢的英文域名，查看注册费、续费和自动续订设置。选定后点 **Purchase**，填写联系方式并付款，按邮件提示完成验证。[购买域名图解](https://developers.cloudflare.com/registrar/get-started/register-domain/)
- **已有域名**　如果它已在你的 Cloudflare 账号内显示 **Active**，直接使用一个未占用的子域名。若 DNS 在其他服务商，可按[接入现有域名](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/)迁入。已有网站、公司邮箱或 DNSSEC 时，先核对全部记录和迁移步骤，没把握就使用独立域名。

**检查点**　在 Cloudflare 中能看到根域名为 **Active**。先不要给 `pocket` 添加 IP 记录，后面通过隧道发布。无需公网 IP、路由器端口转发或更换手机 VPN。

## 5. 只允许自己的邮箱登录

一个容易混淆的地方是域名、团队名和隧道名。域名给手机访问，团队名标识登录页，隧道名只用于你自己辨认。

在 [Cloudflare 控制台](https://dash.cloudflare.com/)操作。**先配置 Access，再发布网址。** Access 管谁可以登录，下一步的 Tunnel 管怎样连回 Mac。

1. 打开 **Zero Trust**，按引导设置团队名并选择套餐。个人可先查看 Free 方案，按页面要求填写付款信息。假设团队登录地址是 `mydesk.cloudflareaccess.com`，记下的团队名就是 `mydesk`。忘记时去 **Zero Trust → Settings** 查看。[首次设置](https://developers.cloudflare.com/cloudflare-one/setup/)
2. 打开 **Zero Trust → Integrations → Identity providers → Add new identity provider**，添加 **One-time PIN**。这就是邮箱验证码登录。[配置邮箱验证码](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)
3. 打开 **Zero Trust → Access controls → Applications → Create new application**，选择 **Self-hosted and private**，应用名填 `OMP Pocket`。点 **Add public hostname**，子域名填 `pocket`，域名选自己的根域名，**Path 留空**，覆盖整个站点。[添加应用](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
4. 在 **Access policies** 新建并关联一条策略。名称可填 `Only me`，动作选 **Allow**，在 **Include → Emails** 只填自己能收信的完整邮箱。登录方式只选 **One-time PIN**，保存应用。检查没有 `Everyone`、整个邮箱后缀或 `Bypass` 之类更宽的规则。[策略说明](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/)
5. 在应用列表选刚保存的应用，点 **Edit → Additional settings**，找到 **Application Audience (AUD) Tag**。这是这个应用的 64 位标识，稍后会用到。[在哪里找 AUD](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/#get-your-aud-tag)

## 6. 创建隧道，在 Mac 填一次向导

在 Cloudflare 打开 **Networking → Tunnels → Create a tunnel**。如果要选连接器，选 `cloudflared`。名称可填 `pocket-mac`。创建后保留网页，暂时还没连接是正常的。[创建隧道](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/)

Pocket 会负责启动连接器，**跳过网页上的系统服务安装命令**。回到 Mac 终端，运行以下命令。

```sh
cd ~/omp-pocket
./omp-pocket setup
```

| 向导依次询问 | 填什么 |
| --- | --- |
| Pocket 子域名 | 第 5 步保护的完整地址，例如 `pocket.example.com`，换成你自己的 |
| Zero Trust 团队名 | 例如 `mydesk`，与域名和隧道名称可以不同 |
| Access 放行的邮箱 | 与 Allow 策略完全一致 |
| Access 应用 AUD | 第 5 步复制的 64 位字符串 |
| 是否列出 Mac 会话 | 直接回车只接入 Mac 分享到 Pocket 的窗口。想从手机搜索、预览和接续本机历史就输入 `y` |
| Tunnel 令牌 | 在隧道 **Overview → Tunnel token** 复制以 `eyJ` 开头的长串。只在 Mac 隐藏提示中粘贴令牌，输入时看不到字符，粘贴后回车。[查找令牌](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/remote-tunnel-permissions/) |

核对网址和邮箱策略后，输入 `yes` 保存。令牌只填在这个隐藏输入框里。不要把安装命令整行粘进去，勿用 Cloudflare API Key、邮箱验证码或模型密钥。

```sh
./omp-pocket start
```

等隧道在 Cloudflare 显示 **Healthy**。记下终端输出的 **URL 路径**，它以 `/Users/` 开头、`/pocket.sock` 结尾。忘记了可运行 `./omp-pocket address`。

## 7. 把网址接到这台 Mac

回到刚才的隧道，点 **Routes → Add route → Published application**。创建时若直接进入发布页，也可以在那里填写。

| 网页字段 | 填什么 |
| --- | --- |
| Subdomain / Domain | 与 Access 完全一致，例如 `pocket` 和你自己的根域名 |
| Path | 留空 |
| Service Type | 选 **UNIX** |
| URL | 复制 Mac 刚输出的 **URL 路径**。若网页只有一个完整服务地址框，则复制 **完整形式**，例如 `unix:/Users/alex/.config/omp-pocket/pocket.sock` |

点 **Add route** 保存。不要改写 Host，不要把 `~` 当作路径。**只能发布 `pocket.sock`**。`control.sock` 是本机管理入口，`17864` 用于本机 OMP 分享，开发和演示地址也要留在本机。[Cloudflare 支持的服务格式](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/protocols/)

回 Mac 检查，第二条命令会显示自己的网址和二维码。

```sh
./omp-pocket check
./omp-pocket address
```

**应看到「已跳到自己的 Access 登录页」**。这一步检查匿名访问会被引导去登录。最后还要在手机上验证登录、隧道和配对。如果没登录就能看到 Pocket，先停服并检查 Access 策略。

## 8. 安装手机端并完成配对

### 安装到主屏幕

用手机相机扫 Mac 上显示的二维码，在 Safari 中打开，或直接在 Safari 输入自己的 Pocket 网址。先完成 Cloudflare 邮箱登录，**看到 OMP Pocket 的连接页面后再添加图标**。如果现在看到的是邮箱登录页，先不要点「添加」。

- **iPhone**　打开 Safari 的页面菜单，点「共享」。也可以直接点工具栏上的分享按钮。向下找到「添加到主屏幕」。列表里没有时，在底部点「编辑操作」把它加回来。[Apple 的 iPhone 操作图解](https://support.apple.com/zh-cn/guide/iphone/iphea86e5236/27/ios/27)
- **iPad**　点「分享 → 查看更多 → 添加到主屏幕」。[Apple 的 iPad 操作图解](https://support.apple.com/zh-cn/guide/ipad/ipad8f1f7a29/27/ipados/27)

在所选设备上开启 **「作为网页 App 打开」**，再点「添加」。回到主屏幕，点刚添加的 **OMP Pocket** 图标。如果再次要求登录，使用同一个邮箱。

**之前已在 Safari 配对？** 新图标可能有独立的设备密钥。保留原来的 Safari 和图标，打开新图标取得编号，再在原来的 Safari 里点「允许」。无需清除网站数据。

### 第一次配对

1. **手机**　打开要长期使用的图标，屏幕上会显示设备编号，让页面保持打开。只用 Safari 网页时点「申请设备编号」。
2. **Mac**　打开「终端」，逐行执行以下命令。

   ```sh
   cd ~/omp-pocket
   ./omp-pocket pair
   ```

3. **Mac**　按提示核对并输入手机上的 **8 位设备编号**，10 分钟内有效。已有设备时按回车可保留原设备，再按提示命名。只有明确输入 `replace` 才会替换全部旧绑定。邮箱验证码只填在 Cloudflare 登录页。
4. **手机**　等待自动连接，或点「已在 Mac 确认」。输入 `/lab`，再发「你好」。收到固定回复就说明收发正常。输入 `/close` 退出测试，准备好后可用 `/new 我的第一个任务` 创建真实会话。

### 开启并测试通知

这是可选步骤。默认只在应用内提醒。iPhone、iPad 使用[主屏幕 Web App 接收系统推送](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)。

1. 从主屏幕图标进入 Pocket，输入 `/notify`，或点铃铛 →「通知」。
2. 选「关键节点和进度」或「仅关键节点」，出现系统弹窗时点「允许」。
3. 点 **「发送测试通知」**，在系统通知中心找 OMP Pocket 的「通知已开启」。这一步可以在前台测试。日常任务的结果，在 Pocket 里看过的不再推送。页面在前台满 3 秒，就算看过。装了可选的菜单栏程序、也[允许列出 Mac 历史](USAGE.md#谁在等我)的，你正用着这台 Mac 时，写完的先不响，[走开再响](USAGE.md#什么时候提醒)。没允许的（新安装默认没允许），OMP 写完马上响。想马上听到一次，在手机上发一个任务，回到主屏幕，再把 Mac 锁屏。
4. 在「通知里写什么」选一项，每台设备单独选。没选过时按「只写状态」，例如「任务已完成」。选「写明内容」后，会写出会话名、第几步、问题和结果第一句。

已经开了通知、还没选过的设备，页面顶部会问一次「通知里可以写出任务内容了」，点「开启」或「不用」。写明内容时，锁屏上也能看到，人名、公司名和金额照原样显示。Pocket 会去掉链接、路径和像密钥的字符，但认不全，请不要把密码和验证码写进对话。

[推送服务能看到什么](../SECURITY.md#通知)

修改任务结束后，发现候选新版时会提醒发起批注的设备。点通知回到这一轮验收。每台设备需单独开启通知，未开启也可以从 `/tasks` 查看。[通知设置](glass/notifications.png) · [提醒频率和排查](USAGE.md#任务和通知)

## 切换语言

在连接页或配对之后，点会话标题或「…」，找到「语言」。选 **自动** 跟随浏览器，或选 **中文**、**English** 固定显示语言。手机和 iPad 分别保存，系统通知也跟随接收设备。若浏览器禁止存储，当前页仍可切换，刷新后可能需要重新选择。

![右侧偏好区顶部的语言切换控件](showcase/settings-zh.webp)

切换时不刷新页面，不更换设备，不重发消息。你输入的内容、模型回复、文件名与代码保留原文。需要英文答复时可在任务中告诉 OMP。

Mac 菜单栏程序有独立的「语言」子菜单。终端提示跟随终端环境。单次可用 `OMP_POCKET_LANG=en ./omp-pocket setup` 或 `OMP_POCKET_LANG=zh ./omp-pocket setup` 指定语言。用 `export OMP_POCKET_LANG=zh` 可让当前终端标签页一直使用中文，`unset OMP_POCKET_LANG` 恢复跟随。

## 从项目新建

从工作台点开问题或成果，点「下一项」继续看，点左箭头回到刚才的位置。[试用 `/next` 和 `/back`](CONTINUE.md)

已有项目想接着做？启用原生新建后，点工作台 → [项目工作台](HUB.md) 或输入 `/hub`。这里可以预览历史、核对待办、查看材料和成果。仅分享一条会话时用 `/attach` 即可。

以下用法可选。先[启用 Mac 原生新建](#在手机使用-mac-上的技能)。新会话沿用 Mac 的权限。开启 YOLO 时，工具可以直接修改文件。请只登记可信的项目。

**要从零开始**，在手机或 iPad 输入 `/project` →「添加项目」，填写名称，例如「移动端改版」，点「创建项目」。Mac 会在 `~/Workspaces/OMP-Pocket/Projects/移动端改版` 建一个空文件夹。创建时不会启动模型。点「新建会话」后就可以发任务。

**要使用 Mac 已有的文件夹**，在 Mac 菜单栏点 OMP 图标 →「添加项目…」，选文件夹、核对手机显示名，点「登记」。选目录时也可以新建文件夹。回到手机项目列表，点右上角刷新。没有菜单栏程序时可以使用下方命令。

<img src="glass/project-list.png" alt="Duo 上的项目目录和添加项目按钮" width="268"> <img src="glass/project-create.png" alt="输入项目名，确认 Mac 上的空目录位置" width="268">

**要回到原来的工作**，输入 `/project`，点项目名。可以查看启动设置、接入已开的会话或预览历史。输入 `/close` 并选择「关闭后台」就能结束 Pocket 启动的空闲窗口，历史和文件保留。

以下命令在 Mac 的「终端」中执行。假如你的源码在 `~/omp-pocket`，可以直接用它做第一个项目。登记其他目录时，请换成自己的路径和名称。

```sh
cd ~/omp-pocket
./omp-pocket project add "$HOME/omp-pocket" --name "OMP Pocket"
./omp-pocket project list
```

[项目首页](glass/project-home.png) · [项目详情](glass/project-settings.png) · [怎样移除或更换目录](USAGE.md#登记与管理项目) · [关闭后台](glass/close-background.png)

## 边聊边看文件

1. 在 Mac 原生会话发任务时，写上「请把最终文件保存到当前项目的 Pocket-Out 文件夹」。隔离工作区也会显示根目录里的支持文件。Pocket 不会扫描整台电脑来找交付物。
2. 点消息下方的「新成果」或输入 `/preview`。点文件名进入预览。点文件夹换文件，或选「代码」「Diff」查看当前对话里的代码和补丁。拖动分隔线调整大小。iPad 和 Duo 宽窗口左右排列，iPhone 竖屏和窄窗口上下排列，打字时会优先保证输入空间。
3. PDF 可逐页查看和放大。Excel 可切换工作表，PPT 和 Word 显示文字及原生表格。要保留原版式，请点「保存原件」。`/split` 也会打开分栏，`/unpin` 关闭。操作只针对当前会话。
4. 比如要检查表格里的一段数字，点第一个单元格，再点最后一个，点底部「引用」。在草稿里补上「这几项合计对吗？」再发送。文件有更新时点刷新，原预览可核对后再用。
5. 离开后用 `/tasks` 点已完成的任务。原窗口被收起后，查看记录不会启动 OMP。已删除或被改写的文件不能当作原成果下载。需要继续工作再点「继续会话」。

[预览支持范围](USAGE.md#分栏预览) · [给多份文件写批注](USAGE.md#多文件批注) · [核对修改稿](USAGE.md#改稿验收) · [任务与通知](USAGE.md#任务和通知)

## 在手机使用 Mac 上的技能

**只想用隔离工作区可以跳过这一步。** 先在 Mac 的 OMP 里确认目标技能和工具能用。技能是给 OMP 的操作说明，MCP 是 OMP 连接其他服务的接口。Pocket 使用 Mac 已有的安装和登录。手机无需安装这些工具，也不用输入服务密钥。

1. 若只用已有会话，在手机输入 `/mac` 并选中一条可控制的会话，或从电脑主动分享窗口。要让手机直接新建原生会话，先确认第 6 步「是否列出 Mac 会话」已选 `y`。需要更改时看[修改配置](RESTORE.md#修改配置)。
2. 确认你信任每一台已配对的设备。**原生 OMP 可以访问独立目录以外的文件和已登录账号。Mac 设置为 YOLO 时，工具会自动执行。** 要启用，在 Mac 终端执行下面两行。

```sh
cd ~/omp-pocket
./omp-pocket native on
```

3. 回到原图标，点 **＋** 或输入 `/new 工作`。标题旁出现 `MAC` 后，点黄色星标打开「常用技能」。窄屏上也能点会话标题 →「常用技能」。如果只看到「隔离」或「只读」，先切到自己能控制的 Mac 会话。
4. 在搜索框试一个已安装的技能名，点技能后检查输入框。原来的任务文字会保留在技能名后面，确认后再按发送。点「所有工具」或输入 `/skills` 还能查看 MCP 和命令行工具。
5. 想单独开一个受限工作区，用 `/isolated`。需要固定回复测试，用 `/lab`。想恢复原来的新建方式，在 Mac 执行 `./omp-pocket native off`。已有会话、设备绑定和 `/mac` 设置保持不变。

例如，已经安装了名叫 `code-review` 的技能，可以试 `/skill code-review 只读检查最近一次提交`。实际名称以自己 Mac 上的 `/skills` 为准。技能说明不会授予外部服务的访问权。

[新建入口图例](glass/native-home.png) · [按名称查技能](glass/skill-browser.png) · [用 Tab 补全](glass/skill-type.png) · [技能用法与排查](USAGE.md#调用-mac-技能和工具)

## 任务等你回答时

当前会话的普通提问会直接弹出。单选或填字后提交，下一题接着出现。多选时点选项就会更新，确认勾选后点「下一步」。想先看原文就点「稍后」，再点会话上方「回答」回来。其他会话的提问可以从 `/tasks` 打开。点「稍后」保留的答案仅留在当前页面，刷新或断线后会清除。

审批、登录和敏感操作仍在 Mac 处理。要查看 Pocket 创建的原生窗口，在 Mac 终端运行 `./omp-pocket mac`。

<img src="glass/answer-phone.png" alt="iPhone 上选择导出格式" width="197"> <img src="glass/answer-duo.png" alt="Duo 主屏幕版的导出格式选项和右侧工具栏" width="284">

上图来自 iOS 模拟器的示例项目。[如何引用文件继续问](USAGE.md#引用材料继续问) · [如何设置通知](#开启并测试通知) · [多选说明](USAGE.md#在手机回答-omp)

## 常用入口

- **进度和结果**　点铃铛或用 `/tasks`。正在执行的任务可回到原会话。最近 7 天内最多保留 96 条任务结束记录，关掉窗口以后也能查看仍可读取的原结果。
- **整理会话**　点时钟，按「项目」分组。点会话旁的「…」修改显示名、置顶或归档。用 `/search 关键词` 搜消息正文。
- **常用技能**　点技能旁的星号收藏。收藏两项后点「排序」，用上下箭头调整。`/shortcut` 可以把 `brief` 设为某个技能的快捷命令。收藏和快捷命令保存在 Mac，每台设备都一样。
- **诊断**　输入 `/health` 看设备往返时间、OMP 版本和可用工具。列出的工具仍需各自的账号和访问权限。
- **调通知**　输入 `/notify`。选「关键节点和进度」后，长任务运行 3 分钟提醒一次，之后有新进展才提醒，至少隔 10 分钟。一直没有新进展时，隔 30、60、120 分钟再报，以后每 120 分钟一次。进度提醒都不响。
- **拿到成果**　可直接告诉 OMP「把最终文件保存到当前项目的 Pocket-Out 文件夹」。完成后输入 `/get`，选择文件，等「校验通过」再保存或分享。隔离工作区也支持取回根目录里的常见文档。
- **加入 iPad 或另一部手机**　在新设备上登录，它会显示编号。在已配对的手机上打开 Pocket，编号一致就点「允许」。两台可以同时使用，谁都不用重新登录。手边没有已配对的设备时，在 Mac 项目目录运行 `./omp-pocket add iPad` 核对。

[任务示例](glass/tasks.png) · [通知设置](glass/notifications.png) · [成果列表](glass/outputs.png) · [两台设备同时使用](glass/devices.png)

## 以后怎么用

| 想做什么 | 在哪里操作 |
| --- | --- |
| 确认版本 | Mac 项目目录运行 `./omp-pocket --version`，手机点会话标题，在详情底部查看版本 |
| 继续改上一条问题 | 点消息右侧「…」，选「重新编辑」或「引用到草稿」。点回复的「重新生成回复」会先写入草稿 |
| 减少后台窗口 | 点 Mac →「Pocket 后台」检查空闲时间和内存。输入 `/close`，选「关闭后台」才会立即结束对应窗口。不管它，空闲满 5 分钟也会自动收起。还有后台任务，或者 OMP 问了你一句、还没等到回答时，窗口会留着。结果你还没看过的，写完 4 小时内也留着，列表里写着「保留中」 |
| 手机直接开工 | 手机输入 `/new 项目名`，再发任务。`/usage` 看用量，`/context` 查上下文，`/voice` 转写语音，`/command` 看命令 |
| 只分享一个电脑窗口 | 在手机输入 `/attach`，选择控制或只读。把包含地址的命令粘贴到 Mac 的 OMP，停止用 `/collab stop`。[分享图解](SHARING.md) |
| 手机查 Mac 历史 | 安装时选了 `y` 才有 `/mac`。点历史先预览，再点「继续会话」才启动后台窗口 |
| 回电脑继续 | 原生后台用 `./omp-pocket mac` 查找窗口。隔离工作区用 `/handoff` 交接。[详细步骤](USAGE.md#交给-mac-继续) |
| 关闭 Pocket 后台 | 点会话旁的 × 或输入 `/close`，确认「关闭后台」。聊天和文件保留。里面还有后台任务时，点「先不关」留着，或点「停掉并关窗」一起结束。点 Mac →「[Pocket 后台](glass/managed-only.png)」可只列出仍在运行的托管窗口 |
| 保留窗口 | 选「仅断开手机，保留后台」。原来就在 Mac 打开的终端始终保留。`/stop` 用于中断任务，`/disconnect` 断开整台设备 |
| Mac 重启后恢复 | 登录、联网后，在项目目录运行 `./omp-pocket start`。需要自动启动可选装[菜单栏程序](RESTORE.md#登录时自动启动) |
| 查看状态或暂停外网 | Mac 终端在项目目录运行 `./omp-pocket status`。处理完任务和草稿后运行 `./omp-pocket stop` |
| 手机丢了 | 马上在 Mac 运行 `./omp-pocket devices` 查看 ID，`./omp-pocket revoke 设备ID` 只撤销丢失的设备。撤销之前，通知照常送到那台手机，Access 登录到期也不会停。不加 ID 撤销全部设备，同时在 Cloudflare [撤销该用户的 Access 登录](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/) |

## 卡住了先查哪里

| 现象 | 下一步 |
| --- | --- |
| 找不到 `omp-pocket` | 先执行 `cd ~/omp-pocket`，再执行 `./omp-pocket doctor`。开头有 `./` |
| 查不到 `omp`、模型不回复 | 重开终端，确认 `omp --version` 和 `omp login`。先让 Mac 的 OMP 单独回答一次 |
| 隧道没有变成 Healthy | 确认 Mac 醒着且联网。检查是否用了同一条隧道的令牌。[重填配置](RESTORE.md#修改配置) |
| 能收到验证码，登录后却是 403 | 核对完整域名、团队名、邮箱、应用 AUD。重建过 Access 应用就要重新复制 AUD |
| 收不到邮件 | 检查垃圾邮件、Allow 中的完整邮箱，以及应用是否已启用 One-time PIN |
| 看见 502 或无法回到 Mac | 对照 `./omp-pocket address`，检查 UNIX 路径和 `pocket.sock`。确认 `./omp-pocket status` 能看到本机服务 |
| 技能找不到或工具运行失败 | 确认标题为 `MAC`，用 `/skills 关键词` 查看。Mac 在项目目录执行 `./omp-pocket skills 关键词`，核对登录、安装位置与当前项目权限 |
| iPad 能看却不能发消息 | 电脑上的 Pocket 低于 2.12.0 时，同一时间只有一台能操作，先更新电脑，再在 iPad 上刷新。原生只读会话仍只读 |
| 页面只显示「仅应用内」，或顶部提示「这台设备收不到通知」 | 先确认是从主屏幕图标进入，再检查系统通知权限和专注模式。点「查看」或输入 `/notify`，重新选一次提醒方式，按[通知测试步骤](#开启并测试通知)看通知中心 |
| 发送时网络中断 | 先核对 Mac 是否收到，不要连续重发。仅上传中断且原附件仍在时，可在原页面点发送续传 |

[完整用法与截图](USAGE.md) · [修改配置、自动启动、更新和备份](RESTORE.md) · [版本记录](RELEASE.md) · [测试方法](QA.md) · [OMP 图标来源及许可](../web/omp/SOURCE.md)
