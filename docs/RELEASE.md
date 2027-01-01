# 版本记录 · What's changed

[中文安装](INSTALL.md) · [English setup](INSTALL.en.md) · [更新与回退](RESTORE.md#更新与回退) · [使用手册](USAGE.md)

## 2.15.0 · 在电脑前不响，走开再响 / Quiet at the Mac, rings when you leave

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/OMP-Pocket-2.15.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/SHA256SUMS) · [使用说明](USAGE.md#什么时候提醒) · [更新与回退](RESTORE.md#更新与回退)

- 你正用着这台 Mac 时，OMP 做完一轮，手机先不响，也不出通知，一般只有菜单栏的数字加一。做完、失败、回复最后问你一句，都是这样。这要用新的菜单栏程序，也要[允许列出 Mac 历史](USAGE.md#谁在等我)。没允许的，OMP 写完照旧马上响。弹出题目、等你批准、改稿回来、正在做事的窗口被关掉，还有隔离工作区里的会话，也照旧马上响。改稿回来，是你批注过的文件改好了，等你[验收](USAGE.md#改稿验收)。[什么时候提醒](USAGE.md#什么时候提醒)
- 锁屏，或者满 5 分钟没碰键盘鼠标，就算你走开。还没看过的一般合成一条推到手机，响一次。坐着看屏幕超过 5 分钟没动，手机也会响。直接合上盖子时手机不一定响，要带着走就先锁屏。
- 你在电脑前、某条回复写完 15 分钟还没看过，Mac 上出一条没有声音的系统通知，点它打开菜单。要先在菜单里允许系统通知。没允许时，你在电脑前写完的，手机先不响，Mac 上也只有数字。在菜单的「提醒」里改成 5、30 或 60 分钟，或者关闭，也可以在终端用 `./omp-pocket remind`。关掉的只是 Mac 上这条，走开时手机照样响。[Mac 上的提醒](USAGE.md#mac-上的提醒)
- 用 `./omp-pocket codex on` 打开读 Codex 以后，它写完、问你话或失败时，手机也会提醒，默认只写「Codex 写完了」这类话。在 Codex 里读过的不响。回话仍要到电脑上的 Codex 窗口里。没装菜单栏程序、它没开着，或者在 Linux 和 WSL2 上，Codex 写完，手机一分钟内就响，但写完那一刻 Codex 的窗口在最前面的算你读过，不响。[把 Codex 算进来](USAGE.md#把-codex-算进来)
- 只在 OMP 的终端里读了、没回话，Pocket 不知道，Mac 会提醒一次，你走开时手机也会响一次。点开菜单看一眼，就都不再提醒。
- 没装菜单栏程序、它没开着，或者还没换成新的，OMP 的通知和以前一样。2.14 的菜单栏程序开着时，Codex 只加数字，手机不响。从没在手机上点开过的 OMP 窗口，手机也和以前一样不响。
- 为了分清你在不在，菜单栏程序看你多久没碰键盘鼠标、最近一次是哪个设备或程序发的、屏幕锁着或关着没有。这些不离开这台 Mac。[看什么、告诉谁](../SECURITY.md#怎么知道你在不在电脑前)

**更新后做一次**　每台设备都从原图标进入，点会话标题，在详情底部刷新。不用重新配对。装过菜单栏程序的，这次要换：先更新 Pocket，再[换菜单栏程序](RESTORE.md#更新菜单栏程序)，打开后点一次菜单里的「开启系统通知…」，系统问的时候选「允许」。这一步别跳过，不然你在电脑前写完的只有数字，走开才响。更新时已经在等的几条只留数字，手机和 Mac 都不再提醒。OMP 的那几条，该响的写完时已经响过。从 2.14.0 以前的版本升级时，先看下面 2.14.0 的说明。

**验证范围**　整套测试在一台 Mac（macOS 27）上通过，Linux 那一套在 Ubuntu 22.04、24.04、26.04（arm64 虚拟机）上通过。其中一部分用的是真实的 OMP，Mac 上是 19.9.1，Ubuntu 上是 19.6.1。这一版新加的提醒不在这部分里，用的是测试造的会话。Pocket 从 2.14.1、2.14.0 和 2.12.0 升级、退回也演练过，换菜单栏程序没有演练过。你在不在电脑前、锁屏、唤醒、5 分钟和 15 分钟这些，是在测试里拨时钟、用假的菜单栏程序和假的推送服务验证的；Codex 的提醒用的是按它的格式生成的记录，没有对着真实的 Codex 试。菜单栏程序在这台 Mac 上真启动过一次，约 40 秒，锁着屏，连的是一个假的服务：它报出了空闲的秒数和屏幕锁着，也读到了系统通知还没问过。它还没有和 Pocket 一起真跑过。真的敲键盘动鼠标、用着的时候锁屏、合盖、唤醒和远程桌面，还有系统通知那几步（系统的询问、通知本身、点它打开菜单、划掉），都还没有在真机上试过，这一版也还没有在真机上日常用过。别的 macOS 版本、真实的推送服务（苹果、Google、Mozilla）、WSL2 和 x86_64 的 Linux 没有验证。

- While you are using this Mac, a finished OMP turn doesn't ring your phone. No alert reaches the phone and usually only the number in the menu bar goes up. That goes for a turn that is done, has failed or ends with a question to you. This needs the new menu bar app and [session discovery](WORKSPACE.en.md#who-is-waiting-for-me). With discovery off, a finished OMP turn still rings at once. A question that OMP pops up, an approval, a revision that is back, a window that was closed while it was working and the sessions in the separate workspace ring at once in any case. A revision is back when OMP has changed a file after your comments and it is ready for you to check. [When you are alerted](WORKSPACE.en.md#when-you-are-alerted)
- You count as gone when the screen is locked or when nobody has touched the keyboard and mouse for five minutes. What you haven't seen then arrives on your phone, usually as one alert that rings once. Your phone also rings if you sit and read for more than five minutes without touching either. If you just close the lid, don't count on a ring. Lock the screen first if you take the Mac with you.
- When you are at the Mac and haven't seen a reply 15 minutes after it was finished, the Mac shows one notification without a sound. Click it to open the menu. You have to allow notifications in the menu first. Until you do, a reply that is finished while you are at the Mac only adds to the number: your phone waits until you leave, and the Mac shows nothing. Under **Reminders** in the menu you can choose 5, 30 or 60 minutes or switch them off, and in Terminal you can use `./omp-pocket remind`. Off only means this notification. Your phone still rings when you leave. [Reminders on the Mac](WORKSPACE.en.md#reminders-on-the-mac)
- Once you have switched Codex on with `./omp-pocket codex on`, your phone also gets an alert when it has finished, asks you something or has failed. By default the alert says only something like “Codex has finished”. What you have read in Codex doesn't ring. You still answer in the Codex window on the computer. If the menu bar app isn't installed or isn't running, or on Linux and WSL2, your phone rings within a minute after Codex has finished, unless the Codex window is in front when it finishes: then the reply counts as read. [Add Codex](WORKSPACE.en.md#add-codex)
- If you only read a reply in the OMP terminal and don't answer, Pocket doesn't know. The Mac reminds you once, and your phone rings once when you leave. Open the menu and look at it, and neither happens.
- If the menu bar app isn't installed or isn't running, or until you have replaced it, alerts of OMP are as before. With the app of 2.14 running, Codex only has the number and your phone doesn't ring for it. An OMP window that you never opened on your phone doesn't ring there, also as before.
- To tell whether you are there, the menu bar app looks at how long ago you used the keyboard or mouse, which device or program the last input came from and whether the screen is locked or off. None of this leaves the Mac. [What it looks at and who is told](../SECURITY.md#how-pocket-knows-whether-you-are-at-the-computer)

**Once after the update.** On each device, open Pocket from the original icon, tap the session title and refresh at the bottom of the details. You don't need to pair again. If you use the menu bar app, you have to replace it this time. Update Pocket first, then [the app](INSTALL.en.md#the-menu-bar-app). Open it, choose **Turn on notifications…** in its menu once and allow them when macOS asks. Don't skip this. Without it, a reply finished while you are at the Mac only adds to the number until you leave. Replies that were already waiting when you updated keep their number, and neither the phone nor the Mac alerts you to them again. Those of OMP that were to ring did so when they were finished. If you come from a version before 2.14.0, read the notes of 2.14.0 below first.

**What was tested.** The full test suite passed on one Mac with macOS 27, and the Linux suite on Ubuntu 22.04, 24.04 and 26.04 in arm64 virtual machines. Part of each runs the real OMP: 19.9.1 on the Mac, 19.6.1 on Ubuntu. The new alerts are not in that part. They were tested with made-up sessions. Updating Pocket from 2.14.1, 2.14.0 and 2.12.0 and going back were rehearsed too, replacing the menu bar app was not. Whether you are at the Mac, a locked screen, a wake, the five and the fifteen minutes were tested by moving the clock, with a stand-in for the menu bar app and for the push service. Alerts for Codex were tested with records made in its format, not with Codex itself. The menu bar app was started for real once on that Mac, for about 40 seconds, with the screen locked and a stand-in for the Pocket service: it reported a number of idle seconds and the locked screen, and read that notifications had not been asked for yet. It has not run together with Pocket yet. Real keyboard and mouse input, locking the screen while in use, a closed lid, a wake, a remote desktop and the steps with system notifications (the system's question, the notification itself, a click that opens the menu, a dismissal) have not been tried on a real Mac yet, and this version has not been in daily use on one. Other versions of macOS, the real push services of Apple, Google and Mozilla, WSL2 and x86_64 Linux were not verified.

## 2.14.1 · 没看过的先不收起 / Unseen results stay open

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.14.1/OMP-Pocket-2.14.1.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.14.1/SHA256SUMS) · [使用说明](USAGE.md#什么时候算看过) · [更新与回退](RESTORE.md#更新与回退)

- Pocket 在电脑上打开的后台窗口做完了、结果你还没看过，现在先留着，不再空闲 5 分钟就收起。看过以后，或者写完满 4 小时后，才开始算空闲时间。电脑休眠的时间也算在这 4 小时里，晚上写完的，早上唤醒后几分钟就可能收起。收起以后，菜单里不再列出它，也不再计数。回复还在这条会话的历史里。[什么时候算看过](USAGE.md#什么时候算看过)
- Linux 和 WSL2 上没有菜单栏程序，窗口也一样先留着。只分享自己打开的终端、没有允许 Pocket 列出历史的，这一版没有变化。
- 窗口留着的时候，OMP 一直占着内存，也算在 Pocket 后台窗口 6 个的上限里，满了手机上就不能再新建原生会话。想早点腾出来，用 `/resources` 的「释放空闲窗口」或 `/close`，没看过的也会关。「本轮成功后关闭后台」照旧。[主机资源](STATUS.md#手机上怎样释放电脑内存)
- 一条会话同时只由一个 OMP 写。这样的窗口开着的时候，要在电脑上接着做这条会话，先关掉这个窗口，或者在终端运行 `./omp-pocket mac`，按列表提示进到它里面。[交给 Mac 继续](USAGE.md#交给-mac-继续)
- `/resources` 里这样的窗口写着「结果还没看过」，没有倒计时。「释放空闲窗口」一次最多 4 个，写着这句的排在最后，确认时也标出来。
- 回复以问句结尾、还在等你回话的窗口和以前一样，不归这一条管：最长 24 小时不自动收起，`/resources` 里写的是「等你处理」，「释放空闲窗口」不关它，要关用 `/close`。

**更新后做一次**　每台设备都从原图标进入，点会话标题，在详情底部刷新。不用重新配对。菜单栏程序这一版只有版本号变了，已经换成 2.14.0 的不换也能用，更新结束时提示的「请同步更新对应版本」这次可以不管。从 2.14.0 以前的版本升级时，先看下面 2.14.0 的说明。

**验证范围**　整套测试在 Mac 上通过，Linux 那一套在 Ubuntu 22.04、24.04、26.04（arm64 虚拟机）上通过。其中一部分用的是真实的 OMP，Mac 上是 19.9.1，Ubuntu 上是 19.6.1。从 2.14.0、2.12.0 和 2.10.0 升级、退回也演练过。4 小时是在测试里把时钟往前拨验证的，没有真的等过。另外用真实的 OMP 和真实的 5 分钟在 Mac 上看过一次：没看过的窗口过了空闲时间还留着，看过并离开后约 5 分钟收起。这一条还没有在真机上用过，真实屏幕上的菜单和资源页也没有看过。苹果真实的推送服务、WSL2 和 x86_64 的 Linux 没有验证。

- A background window that Pocket opened on the computer now stays while you haven't seen its result. It no longer closes after five idle minutes. The idle period starts once you have seen the result, or four hours after it was finished. Those four hours go on while the computer sleeps, so a window from the evening may close a few minutes after the computer wakes in the morning. Once it has closed, the menu no longer lists or counts it. The reply stays in the history of its session. [What counts as seen](WORKSPACE.en.md#what-counts-as-seen)
- It is the same on Linux and WSL2, which have no menu bar app. If you only share terminals that you opened yourself and don't let Pocket list your history, nothing changes in this version.
- While the window stays, OMP keeps its memory, and the window counts toward the limit of six Pocket windows. At six, the phone can't start another native session. To free it sooner, use **Release idle windows** in `/resources` or `/close`. Both close it, seen or not. **Close after this task succeeds** works as before. [Host resources](STATUS.en.md#can-i-free-memory-from-the-phone)
- Only one OMP at a time writes a session. While such a window is open and you want to go on with its session at the computer, close the window first, or run `./omp-pocket mac` in a terminal there and enter it with the command that it lists.
- In `/resources` such a window reads **Result not seen yet** and has no countdown. **Release idle windows** takes up to four at a time, windows marked like this last, and shows the mark again when it asks you to confirm.
- A window whose reply ends with a question, and that still waits for your answer, is not part of this change. As before, it doesn't close by itself for up to 24 hours, `/resources` shows it as **Needs you**, **Release idle windows** leaves it open, and `/close` closes it.

**Once after the update.** On each device, open Pocket from the original icon, tap the session title and refresh at the bottom of the details. You don't need to pair again. In the menu bar app only the version number changed, so if you have the one of 2.14.0, you can keep it, although the updater still asks you to refresh it. If you come from a version before 2.14.0, read the notes of 2.14.0 below first.

**What was tested.** The full test suite passed on a Mac, and the Linux suite on Ubuntu 22.04, 24.04 and 26.04 in arm64 virtual machines. Part of each runs the real OMP: 19.9.1 on the Mac, 19.6.1 on Ubuntu. Updating from 2.14.0, 2.12.0 and 2.10.0 and going back were rehearsed too. The four hours were tested by moving the clock, not by waiting. With the real OMP and five real minutes it was watched once on a Mac: a window with an unseen result stayed past the idle period, and closed about five minutes after the result was seen and the session left. This change has not been tried on real devices, and nobody has looked at the menu or the resource page on a real screen. Apple's real push service, WSL2 and x86_64 Linux are not verified.

## 2.14.0 · 谁在等我 / Who is waiting for me

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.14.0/OMP-Pocket-2.14.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.14.0/SHA256SUMS) · [使用说明](USAGE.md#谁在等我) · [更新与回退](RESTORE.md#更新与回退)

- Mac 菜单栏图标旁边多了一个数字，写着有几个会话停下来等你、你还没看过。点开菜单，最上面的「在等你」写着是哪个会话、过了多久，还有它问你的话或回复的开头。这要用可选的菜单栏程序。OMP 的窗口要连着 Pocket，主机也要允许列出 Mac 历史，新安装默认没有允许。[在菜单里看](USAGE.md#谁在等我)
- 你在电脑终端里用 Codex 开的会话也可以列进来。Pocket 默认不读 Codex，在终端执行 `./omp-pocket codex on` 打开，`./omp-pocket codex off` 关闭。Pocket 自己不改 Codex 文件夹里的任何东西。Codex 做到一半等你批准时，这里看不到。[把 Codex 算进来](USAGE.md#把-codex-算进来) · [读什么、不读什么](../SECURITY.md#读取-codex)
- 让 Pocket 读 Codex 以后，手机的工作台和 `/tasks` 里多一组「Codex」。手机上只能看，不发通知，回话仍在电脑上的 Codex 窗口里。「全部标为已看」也管这一组。
- 在菜单里显示过，或者在手机上停留 3 秒，就算看过，数字跟着减少。看过的还在列表里，颜色变淡。[什么时候算看过](USAGE.md#什么时候算看过)
- 读不到 OMP 或 Codex 时，菜单里会写明原因，不会当成没有会话在等。[怎么处理](USAGE.md#写着读不了或读不到时)

**更新后做一次**　每台设备都从原图标进入，点会话标题，在详情底部刷新。不用重新配对。装了菜单栏程序的，还要[另外构建并替换](RESTORE.md#更新菜单栏程序)，数字才会出现。更新前已经写完的会话都算看过，所以开始时没有数字。还在用 Bun 1.4.5 以前的版本时，先更新 Bun。

**验证范围**　整套测试在 Mac 和 Ubuntu 22.04、24.04、26.04（arm64 虚拟机）上通过，用的是真实的 OMP，Mac 上是 19.9.1，Ubuntu 上是 19.6.1。从 2.12.0、2.10.0 和 2.9.2 升级、退回也演练过。读 Codex 用的是按它的格式生成的记录，在 Mac 和这三个 Ubuntu 版本上都跑过，没有在日常使用的 Codex 上试过。菜单在测试里只画成图片，没有在真实屏幕上看过，读屏软件也没有试。这一版还没有在真机上用过。苹果真实的推送服务、WSL2 和 x86_64 的 Linux 没有验证。

- A number beside the icon in the Mac menu bar says how many sessions have stopped and wait for you that you haven't seen yet. **Waiting for you** at the top of the menu shows which sessions they are, how long ago they stopped, and their question or the start of the reply. This needs the optional menu bar app. OMP windows are listed when they are connected to Pocket and session discovery is on. It is off after a fresh install. [In the menu](WORKSPACE.en.md#who-is-waiting-for-me)
- Sessions that you started with Codex in a terminal on the same computer can be in the list as well. Pocket doesn't read Codex by default. `./omp-pocket codex on` in a terminal switches this on, and `./omp-pocket codex off` switches it off. Pocket itself changes nothing in the Codex folder. Pocket can't tell when Codex stops halfway for an approval. [Add Codex](WORKSPACE.en.md#add-codex) · [What Pocket reads](../SECURITY.md#reading-codex)
- Once Pocket reads Codex, Home on your phone and `/tasks` have a **Codex** group. You can look at it there, without alerts, and answer in the Codex window on the computer. **Mark all caught up** includes it.
- A session counts as seen once the menu has shown it or it was in view on your phone for three seconds, and the number goes down. It stays in the list, dimmed. [What counts as seen](WORKSPACE.en.md#what-counts-as-seen)
- If OMP or Codex can't be read, the menu says why, so it doesn't look as if nobody were waiting. [What to do](WORKSPACE.en.md#when-it-cannot-be-read)

**Once after the update.** On each device, open Pocket from the original icon, tap the session title and refresh at the bottom of the details. You don’t need to pair again. If you use the menu bar app, [build and replace it separately](INSTALL.en.md#the-menu-bar-app). The number appears only then. Sessions that finished before the update count as seen, so there is no number at first. If you still have a Bun older than 1.4.5, update Bun first.

**What was tested.** The full test suite passed with the real OMP on a Mac (19.9.1) and on Ubuntu 22.04, 24.04 and 26.04 in arm64 virtual machines (19.6.1). Updating from 2.12.0, 2.10.0 and 2.9.2 and going back were rehearsed too. Reading Codex was tested with records generated in its format, on the Mac and on those three Ubuntu versions, not with a Codex in daily use. The tests only draw the menu as a picture: nobody has looked at it on a real screen or tried it with a screen reader. This version has not been tried on real devices. Apple's real push service, WSL2 and x86_64 Linux are not verified.

## 2.13.0 · 搜索一次查完，短回复点一下 / Search in one go, short answers in one tap（随 2.14.0 发布 / Released with 2.14.0）

- 搜索会话正文不用再反复点「继续搜索」。以前每次只查 32 MB，没找到就显示「0 条会话」。现在自动查完全部会话，页面写明已经查了多少个。结果超过 32 条时才需要点「继续搜索」。[搜索正文](USAGE.md#整理与搜索会话)
- OMP 做完、等你说话时，最后一条回复下面有「可以，开始吧」「继续」「可以」「批准」。点一下把这句话填进输入框，你再点发送。再点一次同一个按钮就取消。Pocket 不会替你发出。[短回复](USAGE.md#在手机回答-omp)

<!-- -->

- A search through your conversations no longer needs **Keep searching** again and again. A request used to read 32 MB and then show “0 sessions”. Now Pocket reads every session by itself and says how many it has read. You tap **Keep searching** only when there are more than 32 results. [Search](WORKSPACE.en.md#home-and-the-terminal)
- When OMP has finished and waits for you, the last reply has **Yes, go ahead**, **Continue**, **OK** and **Approve** under it. One tap puts the words into the field, and you tap Send. A second tap on the same answer takes them out. Pocket never sends them for you. [Short answers](WORKSPACE.en.md#home-and-the-terminal)

## 2.12.0 · 几台设备一起用，待处理一键看完 / Several devices at once, Pending in one tap

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.12.0/OMP-Pocket-2.12.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.12.0/SHA256SUMS) · [使用说明](USAGE.md#iphone-和-ipad-同时在线) · [更新与回退](RESTORE.md#更新与回退)

- 手机、iPad 和电脑浏览器可以同时登录、同时操作，最多 4 台。谁都不会被挤下线，「接手控制」取消了。回复、排队的消息和待处理在每台上都一样，草稿留在写它的那台。[几台一起用](USAGE.md#iphone-和-ipad-同时在线)
- 加设备不用再回到电脑前。新手机或 iPad 登录后显示一个编号，在已配对的设备上核对，点一下「允许」就进来。第一台仍在电脑上核对。[加一台设备](USAGE.md#iphone-和-ipad-同时在线)
- 移除一台设备时，只撤回它自己还在排队的消息。以前会清掉整个队列。
- 「待处理」上方多了「全部标为已看」。新成果和以问句结尾的回复一次清空，点错了按「撤销」。OMP 正等着你回答或批准的，还有暂停的队列，会留下。
- 任务做完时生成的文件偶尔没记进成果，点开那条任务看不到文件。修好了。

**以前配对过的设备**　每一台都直接能操作，不再需要点接手。先运行 `./omp-pocket devices` 看一下名单，不认识或不用的，用 `./omp-pocket revoke 设备ID` 移除。

**更新后做一次**　每台设备都从原图标进入，点会话标题，在详情底部刷新。不用重新配对。还在用 Bun 1.4.5 以前的版本时，先更新 Bun。

**验证范围**　整套测试在 Mac 和 Ubuntu 22.04、24.04、26.04（arm64 虚拟机）上通过，用的是真实的 OMP。从 2.10.0、2.9.2 和 2.8.0 升级、退回也演练过。真机上简单试用过，包括两台设备同时在线。用「允许」加设备只在模拟的手机浏览器里测过。苹果真实的推送服务、WSL2 和 x86_64 的 Linux 还没有验证。

- Use your phone, iPad and a computer browser at the same time, up to four of them. None signs another one out, and **Take control** is gone. Replies, queued messages and **Pending** are the same everywhere. Drafts stay on the device where you wrote them. [Several devices at once](WORKSPACE.en.md#several-devices-at-once)
- Add a device without going to the computer. A new phone or iPad shows a code after you sign in. Compare it on a device you already paired and tap **Allow**. The first device is still confirmed on the computer. [Add a device](WORKSPACE.en.md#several-devices-at-once)
- Removing a device withdraws only the messages it still had in a queue. Until now the whole queue was dropped.
- **Mark all caught up** above **Pending** clears new results and replies that end with a question. **Undo** brings them back. Questions and approvals that OMP waits for stay, and so do paused queues.
- Fixed: a file made at the very end of a task was sometimes missing from its result.

**Devices you paired before.** Each of them can now act right away, without taking control. Run `./omp-pocket devices` once to look at the list, and remove what you don't know or use with `./omp-pocket revoke DEVICE_ID`.

**Once after the update.** On each device, open Pocket from the original icon, tap the session title and refresh at the bottom of the details. You don’t need to pair again. If you still have a Bun older than 1.4.5, update Bun first.

**What was tested.** The full test suite passed with the real OMP on a Mac and on Ubuntu 22.04, 24.04 and 26.04 in arm64 virtual machines. Updating from 2.10.0, 2.9.2 and 2.8.0 and going back were rehearsed too. Real devices had a short trial, with two of them connected at the same time. Adding a device with **Allow** was tested only in simulated phone browsers. Apple's real push service, WSL2 and x86_64 Linux have not been verified yet.

## 2.11.0 · 会话不丢，打开更快 / Sessions come back, Pocket opens faster（随 2.12.0 发布 / Released with 2.12.0）

- Mac 重启或 OMP 关掉以后，在电脑上重新打开同一个会话，手机上原来开着的会自己接回来，没发的文字还在。最长等 24 小时。你在手机上断开的、在 OMP 里停止分享的不接回。[哪些会接回](USAGE.md#omp-关掉以后)
- 任务做到一半 OMP 被关掉时，手机写「已中断」、是哪个会话和几点发生的，开了通知的设备会收到一条。以前这种情况没有提醒。
- 打开更快。先显示列表和当前会话，其他会话的内容随后补齐，点哪个先补哪个。网页程序留在手机里，更新后自动换新，会话内容不会这样保存。从主屏幕图标打开时沿用还没过期的加密连接。网络很慢但还在传时，不再当成断线。
- 超过三列的表格右边还有内容时，右侧会变淡。
- 更新程序和另一个启动、停止操作不会再同时进行。

**快了多少**　在电脑上模拟手机网络，开着四个长会话，从点开到能看到内容：25 Mbit/s 时从 1.9 秒降到 1.0 秒，5 Mbit/s 时从 5.0 秒降到 1.5 秒。0.3 Mbit/s 时以前 30 秒还打不开，现在约 8 秒。真机上的数字会不同。

- Restart your Mac or close OMP, then open the same session on the computer again. A session that was open on your phone comes back by itself with your unsent text. Pocket waits up to 24 hours. Sessions you disconnected on the phone or stopped sharing in OMP stay away. [What comes back](WORKSPACE.en.md#when-omp-is-closed)
- If OMP is closed in the middle of a task, your phone shows “Interrupted” with the session and the time, and devices with alerts get one. Until now nothing told you.
- Pocket opens faster. The list and the current session come first. The text of the others follows, and one that you tap is next. The web app itself stays on the phone and is replaced after an update. Conversations are never kept this way. Opened from the Home Screen icon, Pocket goes on in its encrypted connection while that is still valid. A slow connection that still brings something no longer counts as lost.
- A table with more than three columns fades out at the right edge while there is more to see.
- The updater no longer runs at the same time as another start or stop.

**How much faster.** With a simulated phone network on a computer and four long sessions, the time from opening to readable text fell from 1.9 to 1.0 seconds at 25 Mbit/s and from 5.0 to 1.5 seconds at 5 Mbit/s. At 0.3 Mbit/s it did not open within 30 seconds before and now takes about 8. A real phone will differ.

## 2.10.0 · 把结果看完、用上 / Use the result

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.10.0/OMP-Pocket-2.10.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.10.0/SHA256SUMS) · [使用说明](USAGE.md#打开回复里的链接和文件) · [更新与回退](RESTORE.md#更新与回退)

- 回复里的网址和文件点一下就能打开。文件只限这条回复写到、又在这条会话文件夹里的，隐藏文件和名字像密码、密钥的不会打开。[能打开哪些](USAGE.md#打开回复里的链接和文件)
- 点已完成的任务或完成通知，会话还停在这次结果上、又没有文件或代码改动时，直接进入对话。其余情况仍打开该次结果。
- 语音转写好的文字，在锁屏、切后台、切换会话或另一台设备接手时自动进入草稿，不会发送。没有转写的录音仍会清除，回来后有提示。
- Pocket 意外退出后约 10 秒自己重启，再接回手机上开着、OMP 还在运行的 Mac 原生会话。更新和正常重启后也会接回。连续退出多次就停下，不会一直重试。

**更新后做一次**　从原图标进入，点会话标题，在详情底部刷新。不用重新配对。还在用 Bun 1.4.5 以前的版本时，先更新 Bun。

**验证范围**　整套测试在 Mac 和 Ubuntu 22.04、24.04、26.04（arm64 虚拟机）上通过，用的是真实的 OMP。从 2.9.2 和 2.8.0 升级、退回也演练过。真 iPhone 上只做过简单试用。苹果真实的推送服务、WSL2 和 x86_64 的 Linux 还没有验证。

- Tap a web address or a file in a reply to open it. A file opens only if that reply names it and it is inside the session’s folder. Hidden files and files named like passwords or keys don’t open. [What opens](WORKSPACE.en.md#open-links-and-files-in-a-reply)
- A finished task or its alert opens the conversation when the session still ends with that result and there is no file or code change to show. Otherwise the saved result opens as before.
- A finished transcript goes into the draft when you lock the phone, leave the page, switch sessions or another device takes over. Nothing is sent. Audio that was not transcribed is still cleared, and Pocket tells you when you return.
- After an unexpected exit Pocket starts again in about 10 seconds and brings back the native Mac sessions that were open on your phone, as long as their OMP still runs. They come back after updates and normal restarts too. It gives up after repeated exits.

**Once after the update.** Open Pocket from the original icon, tap the session title and refresh at the bottom of the details. You don’t need to pair again. If you still have a Bun older than 1.4.5, update Bun first.

**What was tested.** The full test suite passed with the real OMP on a Mac and on Ubuntu 22.04, 24.04 and 26.04 in arm64 virtual machines. Updating from 2.9.2 and 2.8.0 and going back were rehearsed too. A real iPhone had only a short trial. Apple's real push service, WSL2 and x86_64 Linux have not been verified yet.

## 2.9.2 · 通知写明内容 / Alerts that say what happened

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.9.2/OMP-Pocket-2.9.2.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.9.2/SHA256SUMS) · [使用说明](USAGE.md#任务和通知) · [更新与回退](RESTORE.md#更新与回退)

- 通知可以写出会话名、第几步、OMP 问你的问题和结果第一句，失败时写原因和下一步。每台设备单独选，没选过的仍只写状态。文字由 OMP 写，没起名的会话用你在手机上发的第一句话作名字。人名、公司名和金额照原样显示。Pocket 会去掉像密钥的字符，但认不全，请不要把密码写进对话。[通知里写什么](USAGE.md#任务和通知)
- OMP 还在等命令或子任务时，不报「已完成」。一次请求的结果只响一次，很快补的一句并进同一条，中途提问或等你批准时另外响。选「关键节点和进度」的设备，运行 3 分钟报第一次进度，之后有新进展才报，至少隔 10 分钟，没有新进展时隔 30、60、120 分钟。进度都不响。
- Pocket 在前台满 3 秒就算看过，不再推送。手机离线或 Mac 断网时，结果和提问留 24 小时，连上再送，晚到 10 分钟以上的写明几点发生。iPhone 离线期间有好几条时，通常只会收到最新的一条，末尾写着另有几条没看。
- 回复以问句结尾时写「等你回复」，Pocket 在电脑上打开的窗口留到你回话，最长 24 小时。还有后台任务的窗口不会自动关，自己关时会先提醒。会话顶部也写着第几步。

**更新后做一次**　先更新 Bun（[Mac](RESTORE.md#更新-bun) · [Ubuntu / WSL2](LINUX.md#更新与回退)），要 1.4.5 或更新，再更新 Pocket。旧版 Bun 有已公开的高危漏洞，版本不够时 `start` 和更新都会停下并给出命令。其他项目还要用旧版时，可以只给 Pocket 换新版。换好后先运行 `cd ~/omp-pocket` 再启动，不然这个窗口用的还是旧版。然后从原图标进入，点会话标题，在详情底部刷新。开了通知的设备，顶部会问一次要不要写出任务内容，点「开启」或「不用」。不用重新配对。

**验证范围**　整套测试在 Mac 和 Ubuntu 22.04、24.04、26.04（arm64 虚拟机）上通过，用的是真实的 OMP。真 iPhone、苹果真实的推送服务、WSL2 和 x86_64 的 Linux 还没有验证。

[推送服务能看到什么](../SECURITY.md#通知)

- Alerts can give the session name, the step, OMP's question and the first line of the result, or the reason for a failure and what to do next. Each device chooses for itself. Without a choice they still show only a status. OMP writes the text, and a session without a name goes by the first message you sent from the phone. Names of people, companies and amounts stay as written. Pocket removes anything that looks like a key, but it can't catch everything, so keep passwords out of the chat.
- Pocket no longer reports “Done” while OMP still waits for a command or a subtask. The result of a request rings once, and a short addition soon after joins the same alert. Questions and approvals on the way ring as well. On devices set to **Events and progress**, progress alerts start after 3 minutes. The next one comes when there is something new, at least 10 minutes later, or after 30, 60 and 120 minutes without news. Progress alerts never ring.
- A page that stays in front for 3 seconds counts as seen, and what you have seen isn't sent. If the phone is offline or the Mac has no network, results and questions are kept for up to 24 hours and arrive when the connection is back. One that is more than 10 minutes late says when it happened. If several came while an iPhone was offline, you usually get only the newest, and it says how many more there are to see.
- A reply that ends with a question reads “Reply needed”. A window that Pocket opened on the computer stays until you answer, for up to 24 hours. A window with background work doesn't close by itself, and Pocket tells you before you close it. The top of the session shows the step as well.

**Once after the update.** Update Bun to 1.4.5 or newer first ([Mac](INSTALL.en.md#update-or-stop), [Ubuntu and WSL2](LINUX.en.md#update-and-roll-back)), then Pocket. Older versions of Bun have published high-severity vulnerabilities. If yours is too old, `start` and the updater stop and print the command. If other projects still need the old one, you can give only Pocket the new Bun. After the update, run `cd ~/omp-pocket` before you start Pocket, or that window keeps using the old version. Then open Pocket from the original icon, tap the session title and refresh at the bottom of the details. On a device with alerts, the page asks once whether they may show task details. Tap **Turn on** or **No thanks**. You don't need to pair again.

**What was tested.** The full test suite passed with the real OMP on a Mac and on Ubuntu 22.04, 24.04 and 26.04 in arm64 virtual machines. A real iPhone, Apple's real push service, WSL2 and x86_64 Linux have not been verified yet.

[What the push service can see](../SECURITY.md#notifications)

## 2.9.1 · 后台与内存 / Background sessions and memory（随 2.9.2 发布 / Released with 2.9.2）

- 点进度或打开 `/close`，为当前任务选择「本轮成功后关闭后台」。仅限 Pocket 启动的原生窗口，离开会话、保存结果并核对空闲后才关闭。用 `/tasks` 查看结果。
- `/resources` 分开显示主进程、子进程、Pocket 服务和转写内存，并说明空闲回收时间与保留原因。录音只经内存传给语音识别，不写临时文件，关窗或连接丢失会取消转写。
- Mac 菜单栏可只退出图标，也可确认停止 Pocket 服务。需分别更新主机和菜单栏程序。

Use `/close` to opt in for the current task. Only an idle Pocket-managed native window with a saved result can close after success. `/resources` separates host, session, child and speech memory and shows estimated idle time. Voice processing uses a memory pipe and stops on dismissal or disconnection. The updated Mac menu distinguishes quitting the menu from stopping services. Update the host and the menu app separately.

## 2.9.0 · 用量中心与语音输入 / Usage and voice input（随 2.9.2 发布 / Released with 2.9.2）

- 点终端底部用量或用 `/usage`，查看主机报告的账号额度、重置时间、会话消耗和上下文。`/context` 保留原用途。命令菜单按会话类型和权限显示。
- `/voice` 支持录音或选音频，在已配置的电脑上本地转写。核对后追加到原会话草稿，不自动发送。[设置与隐私](USAGE.md#语音输入)

Use `/usage` to check reported account limits, session usage and context. `/voice` transcribes a short recording locally on the selected computer. Review before adding to your draft. [English guide](WORKSPACE.en.md#usage-and-voice-input)

## 2.8.0 · 图表批注与长回复 / Diagram markup and long replies

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.8.0/OMP-Pocket-2.8.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.8.0/SHA256SUMS) · [使用说明](USAGE.md#图表标注与长回复) · [更新与回退](RESTORE.md#更新与回退)

- 全屏看图时点「标注」，框选区域并为编号加备注。「追问」把完整标注图和对应问题放进当前会话的草稿，检查后再发送。也可以直接导出带编号的 PNG。
- 点「加载全文」查看超出预览长度的 OMP 回复。正文、沉浸阅读、分栏预览和会话成果集共用本次加载的内容。支持中途取消、重试和收回全文。

Mark areas of an SVG or Mermaid diagram, then export a numbered PNG or add it to a draft with your questions. Load long replies on demand from the conversation, Reader, preview or session results. [English guide](WORKSPACE.en.md#diagram-markup-and-long-replies)

## 2.7.0 · 阅读与成果 / Reading and session results

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.7.0/OMP-Pocket-2.7.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.7.0/SHA256SUMS) · [升级与回退](RESTORE.md#更新与回退)

- `/artifacts` 在当前会话找图表、表格、代码和文件。点「定位原文」回到回复，或引用到草稿继续问。
- `/reader` 隐藏工具和终端输出。全屏看图时点「导出」，可保存整图 PNG，设备支持时可复制和分享。
- 网络恢复后自动续接，主机重启后只认原有授权和会话身份，不重发消息或审批。[使用手册](USAGE.md#会话成果集与沉浸阅读)

Find session results with `/artifacts`, read replies in `/reader`, and export full diagrams as PNG. A trusted page can return to its authorized session without replaying actions. [English guide](WORKSPACE.en.md#session-results-and-reader)

## 2.6.1 · 全屏看图 / Full-screen diagrams

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.6.1/OMP-Pocket-2.6.1.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.6.1/SHA256SUMS) · [使用说明](USAGE.md) · [English guide](WORKSPACE.en.md#home-and-the-terminal)

- 点 SVG 或 Mermaid 图右下角的四角按钮，双指缩放、单指拖动。读长图时点「适宽」，从顶部往下读。点百分比看原尺寸，点「整图」还原。
- 横竖屏切换时保留正在看的位置。图块不变时，回复结束不会重置缩放。点「完成」回到原文；原图被改写或访问权限被撤销时，查看器自动关闭。
- 打开离线演示并发送「图表示例」即可试用。升级主机后从原图标刷新，输入 `/health` 核对 Web 和 Host 均为 `2.6.1`。

Tap the expand button on an SVG or Mermaid diagram. Pinch to zoom or drag to pan. **Fit width** starts at the top of a long diagram. Tap the percentage for actual size, **Fit** for the whole diagram and **Done** to return. The viewer keeps your place during rotation and closes if the source disappears or access changes.

## 2.6.0 · 会话图表 / Inline diagrams

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.6.0/OMP-Pocket-2.6.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.6.0/SHA256SUMS) · [手机效果](showcase/diagrams-zh.webp) · [Phone preview](showcase/diagrams-en.webp)

- OMP 回复中的 SVG 和 Mermaid 代码块一结束就显示图形。生成途中收起未完成的绘图代码；切换会话再回来，仍能在原文中看图。
- 点图放大，滑动看细节，再点一次缩小。点「源码」查看或复制原文。分栏预览、全屏和 `/changes` 也能看图。
- 图表在设备上绘制，不经过第三方绘图服务。无法预览时保留源码。带图的回复最多显示 32,000 个字符，普通消息仍为 6,000 个字符。
- 打开离线演示，在终端发送「图表示例」。更新主机后从原图标刷新，输入 `/health` 核对 Web 和 Host 都是 `2.6.0`。

SVG and Mermaid blocks now render in place before the answer finishes. Tap a diagram to zoom or open it in the preview pane. **Source** shows the original code. Rendering stays on the device; unsupported diagrams fall back to source. Send **Diagram example** in the offline terminal to try it. [Update instructions](INSTALL.en.md#update-or-stop)

## 2.5.1 · 统一字号 / Consistent text size

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.5.1/OMP-Pocket-2.5.1.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.5.1/SHA256SUMS) · [使用图解](CONTINUE.md) · [Walkthrough](CONTINUE.en.md)

- `/home`、会话与成果列表、项目工作台、任务中心的主要文字沿用会话正文字号。首页标题与会话标题对齐。原来保存的字号继续生效。
- 点会话标题，用 A− 或 A+ 调整，点数字恢复默认 12px。也可以输入 `/font 14`，范围是 11–18px。字号保存在当前设备的浏览器或主屏幕应用里。
- 窄屏或大字号下，问题状态可以另起一行，文件说明可以换行。触控按钮保留原有点击范围。更新主机后请保存未发内容、刷新原图标并用 `/health` 检查两端版本。
- 修复 Duo 在 Safari 多标签下带键盘首次展开时，系统工具栏可能遮挡提交键的问题。

Home, sessions, results, Project hub and the task center now use your conversation text size. Enter `/font 14` or tap the session title and adjust **A−** or **A+**. Tap the size to reset to 12 px. Long labels wrap on narrow screens. On Duo, the first unfold with the keyboard open in a multi-tab Safari window keeps the answer field and submit button above the keyboard. Keep your existing app icon and refresh after saving drafts.

## 2.5.0 · 连续处理 / Work through your list

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.5.0/OMP-Pocket-2.5.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.5.0/SHA256SUMS) · [操作图解](CONTINUE.md) · [Walkthrough](CONTINUE.en.md)

- 从工作台、项目或任务中心打开一条待办，点「下一项」或输入 `/next`，依次查看当时列出的其他待办。按原来的顺序走一轮，不跨主机。项目内不跨登记目录。已解决的问题和已读结果会跳过，新到的事项留到回列表再处理。
- 点左箭头或输入 `/back`，恢复原视图、搜索、筛选和展开的列表。旧条目移出筛选后，尽量回到邻近记录。历史仍需先预览，再确认继续。
- 切换时本页暂存对应问题的文字和单选草稿。输入法组字时不会跳转，等待核对期间继续编辑会取消跳转。导航不会提交回答、批准操作或恢复队列。多选题保留 OMP 的逐项同步规则。
- 改进 Duo 带键盘开合时的输入框和提交键布局。断线、刷新页面或交接控制权后请从列表重新进入。更新前先保存未发内容，更新后用 `/health` 核对 Web 和 Host。

Open a pending item, then use **Next** or `/next` within this host and project. Return with the back arrow or `/back`. Text and single-choice drafts stay with the original question on this page. Navigation never submits an answer or grants approval. The editor keeps its controls within the available space while folding. [Installation and updates](INSTALL.en.md#update-or-stop)

## 2.4.0 · 项目工作台 / Project hub

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.4.0/OMP-Pocket-2.4.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.4.0/SHA256SUMS) · [操作图解](HUB.md) · [Walkthrough](HUB.en.md)

- 从工作台或 `/hub` 进入当前主机的项目。按项目名、会话标题或编号找回工作。首页最多固定 3 个项目。窄屏逐层查看，宽屏可同时看目录和详情。
- 把问题、审批、暂停队列和未读结果放在前面。点开材料查看版本，点会话预览历史。关闭 Pocket 后台后，工作台等主机更新记录再列出历史。浏览和固定都不会启动 OMP。
- 批注草稿在目录刷新时仍可编辑。核对期间点击不会触发发送，原文件改变后仍需复核。
- 更新不会开启会话发现、原生新建或 iCloud 收件。仅主动分享的主机继续用 `/attach`。在原图标刷新后，`/health` 中 Web 和 Host 都应显示 `2.4.0`。

Open `/hub` to return to a registered project on the current host. Pin up to three projects to Home. Search by project, session or ID. Preview a saved session, inspect materials and check results before deciding whether to start OMP. A background file check no longer takes you out of an editable review draft. Existing control and sharing settings stay in place. [Update instructions](INSTALL.en.md#update-or-stop)

## 2.3.0 · 任务回执与主机资源 / Task receipts and host resources

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.3.0/OMP-Pocket-2.3.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.3.0/SHA256SUMS) · [操作图解](STATUS.md) · [English guide](STATUS.en.md)

- `/tasks` 点时钟，或输入 `/recover` 回看本设备的任务。区分主机收到、OMP 确认与运行结果，断线后不自动补发。`/progress` 显示本轮回执和工具调用。
- `/health` 查看断线和最近恢复时间，核对主机与网页版本。脱敏报告只复制到剪贴板。
- `/resources` 查看进程、内存和保留原因。原生发现开启时，可将空闲回收从默认 5 分钟改为 15、30 或 60 分钟，或确认释放空闲后台。手动终端、隔离工作区和仍有工作的窗口不参与批量清理。
- 静态网页资源支持 gzip。更新主机后刷新原图标，沿用绑定、历史、材料目录和现有授权。

Open the clock in `/tasks` or use `/recover` to check a mobile receipt before retrying. `/progress` adds delivery milestones. `/health` shows recent outages and version mismatches. `/resources` lists linked processes and lets you release verified idle windows when discovery is enabled. Static bundles support gzip. Update the host and reload the original icon to keep your pairing and current permissions.

## 2.2.2 · 接入分享 / Connect a share

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.2.2/OMP-Pocket-2.2.2.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.2.2/SHA256SUMS) · [分享指南](SHARING.md) · [English guide](SHARING.en.md)

- 手机和终端按主机显示 Mac、Linux 或 WSL2。命令 `/mac` 保留。只允许主动分享时，它显示本机命令和状态，不会开放历史。
- `/attach` 可以复制完整的控制或只读命令。登记延迟或首次确认没有到达时，Pocket 会重新核实并尝试接入。修复了个别长标题截断后无法登记的问题。
- 更新主机后刷新原图标。已有绑定、保存记录、收件目录和权限沿用原设置。

The phone and CLI identify Mac, Linux or WSL2. Use `/attach` to copy the full control or read-only command. With discovery off, `/mac` opens the same guide. Delayed registration and a missing initial greeting trigger verified retries. Refresh your original phone icon after updating the host.

## 2.2.1 · iCloud 收件与预览 / iCloud intake and preview

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.2.1/OMP-Pocket-2.2.1.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.2.1/SHA256SUMS) · [收件步骤](MATERIALS.md) · [English guide](MATERIALS.en.md)

- Mac 仅收到 iCloud 文件信息时，工作台也会计入待归档。已启用的收件夹在没有新文件时仍可进入。
- 点文件名先预览。带下载图标的文件会在点开时请求 Mac 下载。勾选和确认归档分开，返回列表时保留有效的选择。
- 连续归档和大文件分块传输会自动控制请求频率，减少反复同步引起的断连。主机的请求上限保持不变。
- 网络或下载异常时可刷新重试。目录、文件版本或控制设备有变化时重新核对。已有项目副本与收件夹设置保留。更新主机后刷新原来的主屏幕图标。

Pending counts now include iCloud files awaiting download. Tap a filename to request a Mac download if needed and preview it before filing. Refresh after an interruption. Filing remains an explicit step. Bulk transfers now pace requests and avoid unnecessary session refreshes. The host keeps the same request limit. Update the host and refresh your original Home Screen app.

## 2.2.0 · 项目材料库 / Project materials

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.2.0/OMP-Pocket-2.2.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.2.0/SHA256SUMS) · [中文指南](MATERIALS.md) · [English guide](MATERIALS.en.md)

- 手机收件时不必启动 OMP。`/materials` 按项目保存文件、文字摘录和来源备注。支持相同内容合并、保留同名新版、预览和选材。
- 在启用原生项目的主机，选好后复用项目中的在线会话，或明确新建会话。材料先进入草稿，点发送才开始处理。
- Mac 可用 `./omp-pocket intake on` 启用 iCloud 云盘的专用文件夹。只放可同步的副本，回到 Pocket 确认归档。默认关闭，不会扫描聊天记录。Ubuntu 与 WSL2 继续用文件选择器。
- 先备份并升级主机，再刷新原手机图标。保留现有会话和设备。个人 iOS 原型不属于发行包。

Save files and text to a project across multiple sessions. Choose exactly which versions to use. Preview the draft before sending to a writable session in that project. Requires native project access. The Mac-only iCloud intake folder is opt-in. Update the host first and refresh the existing Home Screen app.

## 2.1.1 · 工具目录兼容修复 / Tool directory fix

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.1.1/OMP-Pocket-2.1.1.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.1.1/SHA256SUMS) · [更新与回退](RESTORE.md#更新与回退) · [English guide](WORKSPACE.en.md#when-the-tool-directory-looks-empty)

当 OMP 只有独立的会话命令、没有技能块和 MCP 分组时，旧版会把整个目录判为不可用。2.1.1 会核对命令条目与会话工具清单，保留可核实的本机 CLI，在 `/skills` 和 `/health` 显示来源提示。不会根据裸名称猜测服务归属或放开访问。升级后刷新原图标，无需重新配对。

Pocket now handles profiles that list session commands without a skills block or an MCP group. The host checks the command list against the session roster, shows verified local executables and reports the limited source information. It never infers an MCP service or grants access from a bare name. Update the host, keep the original icon and refresh.

## 2.1.0 · 多智能体协作 / Agent collaboration

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.1.0/OMP-Pocket-2.1.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.1.0/SHA256SUMS) · [上手](WORKSPACE.md) · [English guide](WORKSPACE.en.md)

- 工作台点「协作」或输入 `/agents`。单会话先拟好分工草稿。原生 OMP 报告子任务时，在协作页和 `/progress` 查看进度。
- 多会话模式把同一目标分别发给当前主机的 2–4 个空闲会话。先核对每条指令，再确认发送。会话权限保持不变。
- 断线后按编号查回执，没有自动重发。勾选已完成的回复，预览后放入目标会话的草稿，不会自动发送。
- 修正 Duo 带键盘展开、旋转后分工表单被遮挡的问题。更换输入框再折回时，正在编辑的文字会留在可见区域内。Safari 地址栏出现异常时，可见行数会减少。建议从主屏幕图标进入。
- 更新前先处理草稿、附件、审批和运行中的任务。按[升级说明](RESTORE.md#更新与回退)更新主机，在原图标内刷新。保留绑定、历史和已登记的主机。详见[协作指南](WORKSPACE.md#协作)。

Open **Team** or type `/agents`. Draft instructions for one native OMP session or review separate prompts for 2–4 idle sessions on the current host. Follow reported agents and check delivery after reconnecting. Collect selected answers in an editable draft. Each session keeps its own permissions. Duo keeps the active field visible through display changes. If Safari's address bar reduces the space after folding, use the paired Home Screen app. [Team guide](WORKSPACE.en.md#team) · [Upgrade and roll back](WORKSPACE.en.md#upgrade-and-roll-back)

## 2.0.0 · 工作台与设备接力 / Home and device handoff

[安装 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.0.0/OMP-Pocket-2.0.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.0.0/SHA256SUMS) · [上手](WORKSPACE.md) · [English guide](WORKSPACE.en.md)

- 打开工作台先看需要你回答的问题和待查看的成果。短暂切走保留原位置，点通知直接去对应任务。设置里可以改回终端优先。
- `/hosts` 汇总已登记并单独配对的电脑。切换电脑时显示发送目标。权限、项目和工具仍由各台主机管理。
- `/recover` 核对近 7 天指令和暂停队列。`/relay` 给另一台已绑定设备发送草稿、批注和审阅进度，接收方在 15 分钟内主动导入。不会代发消息或转交审批权限。
- 支持调整终端与预览的左右顺序和宽度。大屏可同时查看会话列表、对话和文件。在 Duo 上打字时切换内外屏，工作区会校正异常的键盘高度。离线 HTML 默认进入可操作的工作台示例。
- 新装有本机向导，支持自有域名或能直达的受控内网。老用户保留站点和原图标，先按[升级说明](RESTORE.md#更新与回退)更新程序。2.0 的独立 ZIP 安装之后可通过命令检查、更新和回退。

Open Home for questions and results across paired computers. Switch back to the same conversation after a brief interruption. Use `/hosts` to verify the destination, `/recover` for receipts and paused queues, and `/relay` for an explicit, time-limited handoff. Preview panes can switch sides. On Duo, the editor adjusts when you open or fold the display while typing. The installer now offers your own domain or an existing private network. For upgrades from 1.x, keep the original icon and follow the [upgrade guide](WORKSPACE.en.md#upgrade-and-roll-back). Future ZIP updates support an integrity check and code rollback.

## 1.11.0 · Ubuntu 与 WSL2 / Ubuntu and WSL2

[下载安装包](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v1.11.0/OMP-Pocket-1.11.0.zip) · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v1.11.0/SHA256SUMS) · [Mac](INSTALL.md) · [Ubuntu 与 WSL2](LINUX.md)

- 电脑用 Apple 芯片 Mac、Ubuntu 22.04 / 24.04 / 26.04 或 Windows 上的 WSL2，都下载同一个 ZIP。手机和 iPad 继续用原来的界面。在 WSL2 里，Pocket 只看到当前 Ubuntu 发行版里的 OMP 会话。
- 修复 OMP 19.8.6 把多个工具合成一个命令后，`/skills` 和 `/health` 漏列 MCP 服务的问题。服务名称和工具数量会一起显示，私人数据源仍需单独授权。
- Linux 新增中英文自检、`./omp-pocket doctor --summary`、可选的 systemd 用户服务和隧道重连。独立工作区提供五个文件工具。照片转换需要 ImageMagick。长任务期间请保持主机唤醒。
- 初次安装先在电脑上登录 OMP，再用自己的域名、Access 和 Tunnel 配对。每台主机使用独立的入口。已有安装请[备份并更新](RESTORE.md#更新与回退)，保存草稿后刷新原图标，无需重新配对。
- Ubuntu 的回归测试在 arm64 虚拟机上运行。此前的 v1.9.0 已在 WSL2 x64 和 iPhone 上完成配对、`/lab` 和真实会话收发测试。升级后请用自己的手机再试一次，尤其是合盖和唤醒。

[Mac installation](INSTALL.en.md) · [Ubuntu and WSL2 installation](LINUX.en.md)

- Use one ZIP for Apple silicon Macs, Ubuntu 22.04, 24.04 and 26.04, or Ubuntu inside WSL2. The phone connects to the host you choose. In WSL2 it sees OMP sessions inside that distribution.
- Fixed missing MCP entries in `/skills` and `/health` when OMP 19.8.6 groups tools under one command. The directory lists service names and tool counts. Private integrations still require their own authorization.
- Linux adds bilingual diagnostics, a compact `./omp-pocket doctor --summary` report, optional systemd startup and supervised tunnel recovery. The separate workspace has five file tools. Image conversion needs ImageMagick. Keep the host awake for long jobs.
- Sign in to OMP on the host. Set up a separate hostname, Access policy and tunnel per computer. To update, finish current tasks, back up, replace the code and refresh the original home screen app after saving drafts. Keep the existing pairing.
- Automated tests run in arm64 Ubuntu VMs. A separate WSL2 x64 and iPhone test on v1.9.0 covered pairing, `/lab` and a live conversation. After upgrading, check your own phone and test sleep and wake on your PC.

## 1.10.0 · 跨会话未读 / Unread sessions

- 「最近」新增「未读」视图。输入 `/unread all`，点会话从第一条新消息开始读。窄屏也可以直接点侧栏的未读数。
- 修复把会话数当成消息数，以及工具回执触发提示的问题。切换会话保留未读位置和草稿。已开启续读时，即使离开时会话还是空的，也能恢复首批新消息的位置。
- 未读摘要只在有控制权的设备上显示。列表使用已同步内容，跨页计数不加载旧页正文。接管控制权、清空历史或关闭会话后，旧列表会更新。

[操作与截图](USAGE.md#跨会话未读) · [更新主机，刷新原图标](RESTORE.md#更新与回退)

- Open **Sessions → Unread** or type `/unread all`. Pick a session to start at its first new message. On narrow screens, use the unread count in the drawer.
- Counts now reflect messages, excluding tool receipts. Keep your drafts and reading position while switching. With reading memory on, Pocket can restore the first batch even if the session was empty when you left.
- Only the controlling device sees these excerpts. The list uses the messages already on the device. Checking counts across pages does not load their text. Control changes, cleared history and closed sessions invalidate old entries.

[See the steps](INSTALL.en.md#unread-sessions) · [Update your host and refresh the original icon](INSTALL.en.md#update-or-stop)

## 1.9.0 · 从第一条新消息读起 / Catch up in order

- 点新消息数或输入 `/unread`，从第一条开始读。点「返回原处」接着看上文，点「最新」跳到末尾。跳转保留输入框里的草稿。
- 一次收到很多回复时，当前页留在原处。向下滑到页尾可以接着读。工具调用和命令回执不计入消息数。
- 阅读长对话时减少逐行测量。跳转后旋转手机，第一条新消息仍在视野内。修复折叠时阅读区高度变化，以及跳转后立即滑动偶尔无法翻页的问题。

[操作与截图](USAGE.md#从第一条新消息读起) · [更新主机并刷新原图标](RESTORE.md#更新与回退)

- Tap the count or type `/unread` to start at the first new message. **Go back** restores your previous line. **Latest** takes you to the end. Your draft stays put.
- A burst of replies keeps the current page in view. Scroll down for the next page. Tool calls and command results stay out of the count.
- Long conversations need fewer layout measurements. The first new message stays in view when you rotate your phone. Scrolling immediately after a jump now loads the next page.

[Try the sample](INSTALL.en.md#catch-up-in-order) · [Update the host and refresh the original icon](INSTALL.en.md#update-or-stop)

## 1.8.1 · 旋转与草稿 / Rotation and drafts

- Duo 合屏时，修正了横竖屏切换后输入框被键盘盖住或跳到页首的问题。系统仅报告键盘工具条时，会根据触摸和已观测到的软键盘尺寸预留空间。
- 长按消息收藏时，手指下方的标签不再触发系统选词菜单。短横屏里，「保存」与备注框并排。
- 重新打开一条长对话，点输入框上方的「恢复」，文字和光标回到原处。阅读位置保留，草稿不会自动发送。

[操作与截图](USAGE.md#消息收藏与续读) · [更新 Mac 并保留原图标](RESTORE.md#更新与回退)

- On the folded Duo, the input stays above the keyboard through rotation, including when the web app reports only the accessory bar.
- Holding a message opens the bookmark editor without selecting the label underneath. **Save** moves beside the note in short landscape windows.
- **Restore** now appears above the input. It restores a local draft and cursor in place, even if you reopened an earlier page. Nothing is sent automatically.

[Guide and screenshot](INSTALL.en.md#bookmarks-and-reading-position) · [Upgrade the host and keep your existing icon](INSTALL.en.md#update-or-stop)

## 1.8.0 · 收藏与续读 / Bookmarks and reading position

- 长按消息或点「…」收藏。用 `/bookmarks` 查找备注、筛选项目、回到原文或加入多选引用。
- 本机加密保存阅读位置 7 天。回来后，新消息从分界线开始。可单独关闭续读，保留收藏。
- 点计时条或输入 `/progress`，查看最近一轮的工具耗时、失败和本轮文件。展开时间线会列出最近 80 次调用。
- Duo 右栏加入收藏。iPad 分屏按两栏可用宽度计算，支持快捷键和比例设置。调整代码块、表格和对话间距。

**升级**　保存未发内容，更新 Mac 端。回到原手机图标，点会话标题 → 底部刷新。无需重装图标或重新配对。[使用说明](USAGE.md#消息收藏与续读) · [升级与回退](RESTORE.md#更新与回退)

- Hold a message to bookmark it. `/bookmarks` searches notes and excerpts, filters by project and takes you back to the original. Use **Quote** to add it to a selection.
- Encrypted reading positions expire after seven days on this device. An unread marker shows where new messages begin. Turning this off keeps your bookmarks.
- Tap the timer or type `/progress` to inspect the last 80 calls in the latest run, including failures, timing and links to available files.
- Duo gains a bookmark shortcut. Split view accounts for sidebars and supports an external keyboard. Code, tables and replies have more room.

**Update**　Save unsent work, [update the Mac host](INSTALL.en.md#update-or-stop) and refresh from the session title in the existing Home Screen app. Keep the same pairing.

## 1.7.0 · 跨轮引用 / Quote across turns

以前要把一个问题和几轮之后的答复放在一起，得来回翻找。现在输入 `/quote`，勾选需要的内容，点「已选」就能按原顺序核对。

- `/quote 日期` 可按关键词找问答。在「对话目录」点「多选」，或从消息旁的「…」→「多选引用」开始。筛选与翻页保留勾选。
- 复制可取得完整选文。追加到草稿时保留原有文字，过长会明确提示使用摘录。整理引用不会调用模型。
- 切换会话或控制设备时清空当前选择。保留原有同名技能快捷命令。使用已有主屏幕图标，在会话标题里刷新即可。

Enter `/quote` to select questions and replies, even across pages. **Selected** previews them in conversation order. Filter by keyword with `/quote date`, or start from **Select messages** next to a message.

- Copy keeps the complete selected text. **Quote in draft** preserves your existing text. If space is tight, review the excerpts before adding them. Nothing is sent automatically.
- The selection clears when you change sessions or another device takes control. Existing shortcuts named `/quote` still work. Reload from the session title in your current Home Screen app.

[使用步骤](USAGE.md#跨轮引用) · [升级与回退](RESTORE.md#更新与回退) · [English setup](INSTALL.en.md#update-or-stop)

## 1.6.0 · 对话目录 / Conversation outline

想回头看上一个问题，点会话标题 →「对话目录」。用 `/outline 日期` 找相关问答，点回复查看原文。长对话中可点「返回原处」继续之前的阅读，草稿和选区保留。

- `/find` 可以带着关键词切到目录。查到的那条消息仍在时，新回复不会重置选择。向上翻看旧消息时，也能留在原位。
- 修复了关闭后台后立即新建偶尔显示找不到会话的问题。只刷新列表，建会话、启动进程和提交任务都不会因这次刷新重复执行。
- iPad 转屏时会等候正确的屏幕尺寸。验收时其他文件变化不再打断当前点击，提交前仍核对原件。
- 更新前先保存未发的内容，按[更新步骤](RESTORE.md#更新与回退)更新 Mac。继续使用原主屏幕图标，点会话标题 → 底部刷新。菜单栏应用需单独重新构建。

Tap the session title and choose **Conversation outline**, or type `/outline date`. Jump to a question or reply. Use **Go back** in long conversations to return to your reading position with your draft intact.

- Carry a query from `/find` into the outline. New replies keep the selected match in place while the message remains available.
- Opening a session immediately after closing a background window now refreshes stale listings. The refresh never replays a launch or a prompt.
- Fixes tablet rotation and missed taps during document review. Pocket still verifies each file before approval.
- [Update the Mac host](INSTALL.en.md#update-or-stop), then reload from the session menu in your existing Home Screen app. Rebuild the optional menu bar app separately.

[安装说明](INSTALL.md) · [English setup](INSTALL.en.md) · [回看长对话](USAGE.md#回看长对话)

## 1.5.1 · 中英文切换 / English and Chinese

点会话标题或「…」，在顶部的「语言」选 **自动、中文、English**。首次配对页也有这三个选项。自动跟随浏览器，iPhone、iPad 和不同浏览器分别保存选择。

- 切换时保留会话、草稿、光标、设备编号和批注位置。斜杠命令的写法不变。输入的内容、模型回复、文件名和代码保留原文。
- 任务、文件预览、改稿验收、技能列表和系统通知提供中英文。通知沿用状态摘要，不带聊天内容。
- Mac 菜单栏有独立的「语言」菜单。安装向导和命令行提示跟随终端环境，也可用 `OMP_POCKET_LANG=en` 或 `OMP_POCKET_LANG=zh` 指定。
- 从 1.5.0 更新时，先处理未发消息和附件，按[更新步骤](RESTORE.md#更新与回退)更新 Mac 端，从原主屏幕图标进入，点会话标题 → 底部刷新。无需重新配对。菜单栏 App 需要单独重建。

[语言设置](INSTALL.md#切换语言) · [中文首页](../README.md) · [离线演示](../OMP-Pocket.html)

Tap the session title or the three dots, then choose **Auto**, **中文** or **English** under Language. The same control is available before pairing. Auto follows the browser. Each device can keep its own choice.

- Switch in place without changing the session, draft, cursor, device code or comment anchors. Commands keep their names. Your input, model replies, file names and code stay in their original language.
- Tasks, file previews, revision review, skills and notifications now support both languages. Alerts still contain only status information.
- The Mac menu bar has its own Language submenu. Setup and Terminal prompts follow your shell locale. Set `OMP_POCKET_LANG=en` or `OMP_POCKET_LANG=zh` to override it.
- Upgrading from 1.5.0? Save unsent work and [update the Mac host](INSTALL.en.md#update-or-stop). Launch your existing Home Screen icon, tap the session title and reload from the bottom. No new pairing is required. Rebuild the optional menu bar app separately.

[Language settings](INSTALL.en.md#language) · [English README](../README.en.md) · [Quick guide](../Open%20Pocket.html)

## 当前源码 · Source snapshot

当前版本在 Mac 上运行。安装包不含个人站点、工具授权或历史记录。新装时请使用自己的域名、Access 应用和隧道。第三方服务按各自的权限设置接入。

This version runs on a Mac. Configure your own domain, Access application and tunnel. You'll need your own accounts for external tools. The version history below describes product milestones. It doesn't promise a separate public download for every version.

- [离线演示](../OMP-Pocket.html)和中英文首页共用同一份样表。解压后从本机打开即可试用。The offline demo uses the same spreadsheet as the [English walkthrough](../README.en.md).
- 新安装默认使用独立工作区。启用 Mac 历史和原生新建需要分别确认。Existing installations are protected from accidental setup. History discovery and native session creation are separate opt-ins.
- 发布副本保留 [MIT 声明](../LICENSE)和[第三方许可](../THIRD_PARTY_NOTICES.md)。
- See [security guidance](../SECURITY.md) before connecting a device.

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
