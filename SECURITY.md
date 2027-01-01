# Security · 安全说明

[中文](#中文) · [English](#english)

## 中文

**请通过 [harryhhx@gmail.com](mailto:harryhhx@gmail.com) 私下报告安全问题。** 写明版本、系统、影响和用示例数据复现的最少步骤。不要公开提 Issue，也不要发送真实域名、验证码、配对编号、令牌、会话正文、上传文件、密钥或整份日志。请只测试自己授权的本机环境。

### 工作台与主机信任

- 每台电脑有自己的登录和配对。仅允许自己完全控制的 HTTPS 来源。允许某个工作台后，该站点的代码能使用在该来源配对的设备权限。停用时在目标机移除允许来源并撤销设备。删除工作台的快捷入口不能替代撤销。
- 指令记录与设备接力副本分别在主机加密保存，密钥也在该用户目录。能读取整个目录的程序可能读取这些内容。指令记录最多保留 7 天，接力副本 15 分钟内可领取。不要把口令、验证码或密钥写进对话。运行时文件、私钥、备份和用户截图不可提交到仓库。
- 内网模式仅供自行管理的私网或 VPN，单独密码和设备配对仍需启用。根证书信任范围超出本站。只通过可信渠道传输公开证书，永不复制根私钥或向互联网转发 8443。见[内网方案](docs/WORKSPACE.md#局域网或已有-vpn)。

### 使用边界

- [Ubuntu 与 WSL2](docs/LINUX.md)没有 macOS 的系统沙箱。独立工作区的五个文件工具不包含 Bash。原生会话仍有本机用户的权限，WSL 的互操作和磁盘挂载可能让原生会话访问 Windows 文件与程序。手机里的「Mac」在该版本指运行 Pocket 的主机。

- 每套部署面向一名使用者。浏览器配对是设备授权。只通过登录进不了会话，还要在电脑或一台已配对的设备上核对编号。每台已配对的设备都能看见内容，能发指令、回答提问、批准操作，也能允许新设备加入。不要给不信任的人配对。不是你在加设备却看到「想加入」，点「拒绝」，说明有人能用你的邮箱登录，请马上检查邮箱。十分钟内拒绝三次后，暂时不再接受申请。
- 先在 Cloudflare Access 给整个主机名设置单个邮箱的 Allow，再发布 Tunnel。Pocket 还会校验主机名、Access 签名、签发方、应用 AUD 和邮箱。只发布 `pocket.sock`。管理套接字、协作中继和临时演练地址只留本机。[部署步骤](docs/INSTALL.md)
- 回复里的文件由主机决定能不能打开：必须是这条回复写到的、在这条会话文件夹里的普通文件，隐藏文件和名字像密码、密钥的文件一律不给。这是按名字判断，内容敏感而名字普通的文件仍会打开。网址只有点了才访问，对方网站看不到你的 Pocket 地址。`open-sessions.json` 只记进程号、会话编号、访问权限、当前这一轮的开始时间和步数，以及 OMP 关闭的时间，供重启后接回，24 小时后不再使用，不含标题、路径和对话。
- 手机只保存网页程序本身，文件名随内容变化，更新后换新。会话内容和页面数据仍标为不缓存。从主屏幕图标打开时，会先用这台设备上还没过期的加密连接，主机不认就重新核对设备密钥，撤销设备后马上失效。
- `/lab` 使用临时配置和固定回复。`/new` 默认工作区会自动执行工具并使用真实模型。原生 OMP 可按本机账号与项目权限操作文件和已登录服务。打开原生新建和 Mac 历史前，先检查设备、项目和工具权限。请勿把个人主机当多人共享服务。
- 网站、模型、MCP 和可选通知分别涉及你的服务商。提示、工具结果和附件内容可能由已配置的模型或工具处理。确认适合发送后再提交。切勿把聊天框当作密钥输入框。
- 设备密钥、草稿和部分批注保存在设备上，配置、历史与上传文件可保留在主机上。撤销信任不会删除历史文件，也不保证正在运行的工作立即停止。[数据位置与备份](docs/RESTORE.md#数据留在哪里)

### 运行环境

- 2.9.2 起需要 Bun 1.4.5 或更新，`./omp-pocket start` 不接受更早的版本。Bun 1.4.4 和 1.4.5 修复了四项已公开的高危漏洞，其中一项是 Brotli 解压时的越界写入。见 [Bun 安全公告](https://github.com/oven-sh/bun/security/advisories)。1.5.0 又修复了一批没有编号的安全问题，Pocket 的单元测试在它上面也全部通过。Bun 只为最新版本提供修复，请保持更新，包括只给 Pocket 用的那一份。[更新 Bun](docs/RESTORE.md#更新-bun)

### 通知

- 通知默认只写状态、时间和还没看的条数，Codex 的还写明是 Codex。每台设备单独选「写明内容」后，才会写出会话名、当前步骤、问题和推荐选项、要批准的工具名和 OMP 的说明、结果的第一句和失败原因。选择保存在 Mac 上，由 Mac 执行。
- OMP 的通知只用会话名和 OMP 自己写的文字，不带 OMP 正要运行的命令、工具输出、文件内容、你的答案、图片和批注。批准请求里的命令只在 Mac 上用来找出对应的那条说明，找不到就只写工具名。没起名的会话，名字取自你在手机上发的第一句话，不用文件夹名。OMP 在文字里提到的内容仍会出现，文件名、人名、公司名和金额也会保留。Pocket 会去掉链接、路径和像密钥的字符，写到密码或验证码时，那一句和它后面的内容都不发，但这些办法认不全。不要只凭通知批准操作，请到 Mac 上核对命令。
- 让 Pocket [读 Codex](#读取-codex) 以后，它写完、问你话或失败时也有通知。只写状态时是「Codex 写完了」这类话。选了「写明内容」的，写会话名（最多 24 个字）、回复的开头（最多 90 个字）和它问你的话，和手机列表里的一样，也先去掉链接、路径和像密钥的字符。
- 通知在 Mac 上加密，只有收件设备能解开。苹果、Google 或 Mozilla 的推送服务仍能看到设备的推送地址、发送时间、大小、缓急、保留时长、每个会话固定的编号、你的 Pocket 域名和这台 Mac 的公网 IP。Codex 会话的这个编号，由 Codex 自己的会话 ID 算出，还原不了，同一个会话一直不变。推送服务由此能看出两条通知属于同一个 Codex 会话，看不出是哪个会话、说了什么。
- 设备离线时，推送服务最多保留 24 小时。还没送出的提醒由 Pocket 记在这台 Mac 上，[等你走开再响](docs/USAGE.md#什么时候提醒)的也在内，也是最多 24 小时，只有设备、编号、状态、时间和是不是来自 Codex，没有文字。Access 登录到期后通知照常送达，配对满 30 天或在 Mac 上撤销设备后不再发送。设备丢失时请立即撤销。已交给推送服务的仍可能在 24 小时内到达，已显示的会留在设备上。

### 怎么知道你在不在电脑前

- 2.15.0 起，可选的菜单栏程序告诉 Pocket 你在不在这台 Mac 前，手机[该不该先不响](docs/USAGE.md#什么时候提醒)就看这个。没有装它，或者它没开着，Pocket 什么也不看。
- 它看四样：你上次碰键盘或鼠标是多久以前、那一下是哪个设备或哪个程序发的、屏幕锁着或关着没有、系统允不允许它发通知。这些都由系统记着，不用另外授权。它看不到你按了哪个键、点了哪里。
- 设备名和程序名只用来分清是你还是程序，不离开菜单栏程序。关于你在不在，告诉 Pocket 服务的只有三样：多少秒没碰、锁没锁、通知允许了没有，大约每 20 秒一次，只在这台 Mac 里面传。Pocket 不把它们写进文件，也不发给手机、别的电脑或任何服务器。Pocket 只告诉手机这台电脑会不会先不响，不说你在不在。不过等着的提醒在你走开时才发，手机和推送服务看发送时间，能猜到你大概什么时候离开。你回来碰到键盘鼠标时，Codex 窗口里正开着的那条会变成看过，手机和你允许的另一台电脑也能由此猜到你大概什么时候回来。
- Mac 上的提醒写会话名和回复的开头，和菜单里的一样。旁边有人或者正在投屏时，别人也看得到。已经出来、还没看的，锁屏后可能还留在通知列表里，锁屏上显示不显示看系统设置。你没点过「开启系统通知…」，程序不会让系统来问你。

### 读取 Codex

- Pocket 默认不读 Codex。只有在电脑终端执行 `./omp-pocket codex on` 才会打开，手机和网页都不能打开它。`./omp-pocket codex off` 关闭。
- 打开后，Pocket 从 Codex 的文件夹（一般是 `~/.codex`）里的三个记录库读会话的短名字、状态、最后那条回复和写完的时间，另看有没有排着的下一条消息、你在 Codex 里读过没有。不读会话的文件路径、所在文件夹和对话历史，也不读登录信息。不启动 Codex。
- 有一处例外。回复里有数字时，Pocket 在本机看一眼同一轮里你写的话，和 Codex 在这条回复之前说的最后一段，看是不是在说密码或验证码。如果是，带数字的那一行不显示。看过的内容不保存，也不发出去。
- Pocket 自己不在 Codex 的文件夹里新建、删除或改动任何文件。有一种少见的情况：最后一个 Codex 恰好在 Pocket 读的那几毫秒里关掉，Codex 就会把自己的两个附属文件（`-wal` 和 `-shm`）留在那里，等你下次用 Codex 时再清掉。里面的内容不受影响。
- 电脑的菜单栏、Mac 上的提醒和每台已配对的设备会得到会话名（最多 24 个字）、状态、时间、回复的开头（最多 90 个字）和它问你的话。从你允许的另一台电脑的工作台打开这台电脑时，也会看到这些。链接、路径和像密钥的字符会先去掉，但认不全，人名、公司名和金额照原样显示。请不要把密码写进对话。
- 读不到 Codex 时，手机页面只写读不到，以及在电脑上用哪条命令看原因。原因不发给任何设备，只在这台电脑上写，在菜单栏、`./omp-pocket codex` 和 `./omp-pocket doctor` 里。
- 哪些看过、哪些在 Mac 上提醒过，加密记在这台电脑上。里面只有时间、来自 OMP 还是 Codex，由会话编号算出、还原不了的代号，还有你设的提醒分钟数和有没有菜单栏程序在告诉 Pocket 你在不在，没有会话名和文字。[数据位置](docs/RESTORE.md#数据留在哪里)

### 用量与语音

- 仅在已配对设备打开的非测试可写会话中按需查询。`/usage` 可能让电脑上的 OMP 向服务商查询额度。Pocket 只传输筛选后的数字、套餐和状态，不发送账号标识和原始响应，也不往会话里写入用量报告。
- 使用 `/voice` 前核对识别电脑。点「转写」后才会加密传输音频。电脑只用已安装的本地识别器，通过内存管道处理，不创建录音文件。取消、退出页面或连接超时后终止识别。原始文件和操作系统的内存管理不受 Pocket 控制。加入草稿前不写入对话、附件库或接力记录。加入后按普通文字处理。系统键盘听写另受系统隐私设置约束。

### 设备丢失或凭据泄漏

1. 马上在原主机执行 `cd ~/omp-pocket` 和 `./omp-pocket devices`。用 `./omp-pocket revoke 设备ID` 撤销该设备。撤销之前，通知照常送到那台设备。无法确定时，`./omp-pocket revoke` 撤销全部设备。同时[撤销对应的 Access 登录](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)。
2. 怀疑站点被误放行时，先在 Cloudflare 关闭这条发布路由，保留 Access 保护。检查正在运行的任务和已上传文件，确认可以停止后执行 `./omp-pocket stop`。
3. 令牌泄漏时，在签发方撤销或轮换，检查使用记录。Tunnel 还要断开旧连接器，再从隐藏输入框更新。[Cloudflare 轮换步骤](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/remote-tunnel-permissions/) · [重新配置](docs/RESTORE.md#修改配置)

## English

**Report security issues privately to [harryhhx@gmail.com](mailto:harryhhx@gmail.com).** Include the version, platform, impact and minimal reproduction with synthetic data. Keep the report out of public issues. Omit real hostnames, one-time codes, device codes, credentials, keys, transcripts, attachments and raw logs. Test only installations you are authorized to use.

### Workspace and host trust

- Pair separately with each computer. Allow exact HTTPS origins under your control. Code served by an approved console can exercise the device permissions paired on that origin. Remove the allowed origin and revoke the device at the destination when retiring it. Removing a shortcut alone leaves the device paired.
- Task records and handoff copies are encrypted on the host. Their keys live under the same user account. Anyone able to read that entire directory may be able to read the data. Task records cover up to seven days and offers expire after 15 minutes. Keep passwords, codes and credentials out of conversations. Never commit runtime files, keys, backups or personal screenshots.
- Private mode is for a controlled LAN or VPN. Keep the separate password and device gate. Trusting a root certificate affects more than this site. Transfer only the public certificate over a trusted channel. Never copy the CA key or publish port 8443 to the internet. See [private connections](docs/WORKSPACE.en.md#lan-or-existing-vpn).

### Trust model

- On [Ubuntu and WSL2](docs/LINUX.en.md), the separate workspace offers five file tools without Bash. Linux has no macOS system sandbox. Native OMP runs with the host user's permissions. With WSL interoperability and drive mounts enabled, native sessions can also use Windows tools and files. The Mac tab refers to the connected host.
- Use one installation per person. Signing in is not enough to reach a session. The code of a new device must also be confirmed on the host or on a paired device. Every paired device can read content, act with the current session's permissions and allow another device. Do not share access with others. If a device asks to join and it is not yours, tap **Decline** and check your email account at once, because someone can sign in with it. After three refusals within ten minutes, no new requests are accepted for a while.
- Apply a single-email Access policy to the whole hostname before publishing the tunnel. Pocket also checks the host, signature, issuer, application audience and email. Route only `pocket.sock`. Keep management sockets, the collaboration relay and temporary lab links local. [Setup guide](docs/INSTALL.en.md)
- The host decides whether a file in a reply can be opened. The reply must name it, and it must be an ordinary file inside that session’s folder. Hidden files and files named like passwords or keys are refused. This goes by the name, so a sensitive file with an ordinary name still opens. Web addresses are contacted only when you tap them, and the site doesn’t learn your Pocket address. `open-sessions.json` holds process numbers, session ids, the access, the start and step count of the current turn and the time OMP was closed, so that sessions can come back after a restart. It is not used after 24 hours. It has no titles, paths or messages.
- The phone keeps only the web app itself, under file names that change with the content. Conversations and page data are still marked as not to be cached. Opened from the Home Screen icon, Pocket first uses the encrypted connection on this device while it is valid. If the host does not know it, the device key is checked again. Revoking a device ends it at once.
- `/lab` uses scripted replies. A fresh `/new` runs tools automatically with a real model in a separate workspace. Native sessions can act on the host user's files and signed-in services. Check device and project permissions before enabling native creation or history discovery.
- Your infrastructure, model, MCP and optional push providers each have their own data practices. Configured models and tools can process prompts, tool results and file contents. Check what you send. Never paste secrets into chat.
- Device keys, drafts and some review state live on the device. The host can retain settings, history and uploads. Revoking a device does not erase prior files or necessarily stop work already in progress.

### Runtime

- Version 2.9.2 and later need Bun 1.4.5 or newer. `./omp-pocket start` rejects older versions. Bun 1.4.4 and 1.4.5 fixed four published high-severity vulnerabilities, including an out-of-bounds write when decompressing Brotli. See [Bun's advisories](https://github.com/oven-sh/bun/security/advisories). Bun 1.5.0 fixes more security problems that have no advisory, and all of Pocket's unit tests pass on it too. Bun fixes only its newest release, so keep it current, including a copy that only Pocket uses. [Update Bun](docs/INSTALL.en.md#update-or-stop)

### Notifications

- Alerts show only a status, the time and how many results are waiting. One about Codex also says that it is about Codex. After you choose **Details** on a device, its alerts also carry the session name, the current step, the question and suggested choice, the name of a tool that needs approval and OMP's reason for it, the first line of the result and the reason for a failure. Your Mac keeps this choice for each device and enforces it.
- An alert about OMP uses only the session name and text that OMP wrote. It never carries the command OMP is about to run, tool output, file contents, your answers, images or annotations, but OMP can mention any of these in its own words. Pocket compares the command in an approval request, on your Mac only, to find the reason that belongs to it. Without a match the alert gives just the name of the tool. A session you have not named is called after the first message you sent from the phone, never after its folder. File names, names of people and companies, and amounts stay. Pocket removes links, paths and anything that looks like a key. Once a line mentions a password or a code, that line and everything after it stay on your Mac. None of this can catch everything. Don't approve an action from an alert alone. Check the command on your Mac.
- Once Pocket [reads Codex](#reading-codex), you also get an alert when Codex has finished, asks you something or has failed. Without **Details** it says something like “Codex has finished”. With **Details** it has the name of the session (up to 24 characters), the start of the reply (up to 90 characters) and its question to you, as in the list on your phone. Links, paths and anything that looks like a key are removed first here too.
- Your Mac encrypts each alert so that only the receiving device can read it. The push service (Apple, Google or Mozilla) still sees the device's push address, the time, size, urgency and expiry, a fixed number for each session, your Pocket hostname and your Mac's public IP address. The number of a Codex session is computed from its ID, can't be turned back and never changes. So the push service can tell that two alerts belong to the same Codex session, but not which one it is or what it says.
- If a device is offline, the push service keeps an alert for up to 24 hours. Your Mac remembers alerts it has not sent for up to 24 hours as well, including those that [wait until you leave](docs/WORKSPACE.en.md#when-you-are-alerted). It keeps the device, numbers, state, time and whether it is about Codex, but no text. Alerts continue after the Access login expires. They end 30 days after pairing, or as soon as you revoke the device on your Mac. Revoke a lost device right away. Alerts already handed over can still arrive within those 24 hours, and alerts already shown stay on the device.

### How Pocket knows whether you are at the computer

- From 2.15.0 on, the optional menu bar app tells Pocket whether you are at this Mac. That decides whether your phone [stays quiet for now](docs/WORKSPACE.en.md#when-you-are-alerted). If the app isn't installed or isn't running, Pocket looks at none of this.
- The app looks at four things: how long ago you last used the keyboard or mouse, which device or program that input came from, whether the screen is locked or off and whether macOS lets the app show notifications. macOS keeps all of this itself, so no extra permission is needed. The app can't see which key you pressed or where you clicked.
- The name of the device or program only serves to tell you from a program and never leaves the app. About you being there, the Pocket service gets only three things: the seconds since your last input, whether the screen is locked and whether notifications are allowed. It gets them about every 20 seconds, and they stay on this Mac. Pocket writes them to no file and sends them to no phone, no other computer and no server. Pocket only tells your phone that this computer can hold an alert back, not whether you are there. But what waited is sent when you leave, so its time tells the phone and the push service roughly when that was. When you come back and touch the keyboard or mouse, the reply open in the Codex window turns to seen, so your phone and another computer you have allowed can tell roughly when that was.
- A reminder on the Mac shows the name of the session and the start of the reply, as the menu does. Anyone beside you or watching a shared screen can read it. One that is already out and that you haven't seen may stay in the notification list after the screen locks. Whether the locked screen shows it is up to your system settings. macOS asks about notifications only after you choose **Turn on notifications…**.

### Reading Codex

- Pocket does not read Codex by default. Only `./omp-pocket codex on` in a terminal on the computer switches it on. No phone or web page can. `./omp-pocket codex off` switches it off.
- Once it is on, Pocket reads three record stores in the Codex folder, usually `~/.codex`: the short name of a session, its state, its last reply and when that was finished, whether a next message is queued and whether you have read the reply in Codex. It never reads the file path of a session, the folder it works in, its history or any login data. It doesn't start Codex.
- There is one exception. When a reply has digits in it, Pocket looks on this computer at what you wrote in the same turn and at what Codex said last before the reply in that turn, to tell whether they are about a password or a code. If so, the line with the digits is not shown. What Pocket looked at is not kept and not sent.
- Pocket itself creates, removes and changes no file in the Codex folder. There is one rare case: if the last Codex closes in the few milliseconds in which Pocket reads, Codex leaves two side files of its own (`-wal` and `-shm`) there and clears them away when you next use it. What is in them is not affected.
- The menu and the reminders on the Mac and every paired device get the name of a session (up to 24 characters), its state, the time, the start of the reply (up to 90 characters) and its question to you. The Home of another computer that you have allowed shows them too when it opens this one. Links, paths and anything that looks like a key are removed first, but this can't catch everything. Names of people and companies and amounts stay. Keep passwords out of the chat.
- When Codex can't be read, the phone page only says so and names the command that shows the reason on the computer. The reason itself is not sent to any device. It is shown on this computer only, in the menu and by `./omp-pocket codex` and `./omp-pocket doctor`.
- What you have seen and what the Mac reminded you of is recorded on this computer, encrypted. The record holds times, whether a session is from OMP or Codex, a code that is computed from its ID and can't be turned back, the minutes you set for reminders and whether there is a menu bar app that reports. It holds no name and no text. [Where data lives, in Chinese](docs/RESTORE.md#数据留在哪里)

### Usage and voice

- Only a paired device in a writable non-test session can request account and session reports. OMP may contact providers when checking limits. Pocket sends only selected numbers, plans and statuses, not account identifiers or raw reports, and does not append reports to a conversation.
- Check the selected host before using `/voice`. Only Transcribe transfers encrypted audio. Pocket pipes audio to a local recognizer without creating a recording file. Dismissal, page exit or connection timeout stops recognition. Original files and OS memory management are outside Pocket’s control. Unstaged audio and text do not enter the transcript, attachments or handoff history. Added text follows normal draft rules. Keyboard dictation is governed by the operating system’s privacy settings.

### Lost device or exposed credential

1. Act right away. On the host run `cd ~/omp-pocket`, then `./omp-pocket devices`. Remove the affected device with `./omp-pocket revoke DEVICE_ID`. Until then its alerts keep arriving. Omit the ID to revoke all devices. Also [revoke the relevant Access session](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/).
2. If the site is unexpectedly exposed, disable the dedicated route in Cloudflare while keeping Access in place. Review active tasks and uploaded files. Once safe, run `./omp-pocket stop`.
3. Rotate any affected credential at its issuer and review its use. For a [tunnel token](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/remote-tunnel-permissions/), disconnect old connectors and enter the replacement only in the hidden setup prompt.
