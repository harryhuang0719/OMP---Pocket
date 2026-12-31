# 复验方法

普通用户请从[首次安装](INSTALL.md)开始。这里只列开发和发布前的复验方法。脚本使用临时配置、隔离浏览器和本地固定响应器，不需要个人模型密钥。

## 从源码包复验新装

先在独立目录解压测试包，确认能找到独立版 OMP、Python、Bun 和 tmux。新装入口与首次配对需要一起验证。

- `bun run omp:check` 在临时用户目录启动本机安装的 OMP，用固定脚本代替模型，核对手机会显示什么，约半分钟。不联网，不读自己的会话。要先看还没安装的版本，把那个 OMP 文件的路径写在后面。有一项不过就先别发版。它只由人运行，约占 800 MB 内存，后台服务、`/health` 和 `doctor` 都不会启动它。
- `bun run check` 包含类型检查、单元测试和独立域名测试。`tests/deployment.test.ts` 在本地生成临时签名，通过真正的 UNIX 入口模拟 Access，核对域名、团队、邮箱、应用 AUD、请求来源、设备签名和管理命令隔离。
- `bun run setup:test` 在临时 HOME 中通过伪终端填写安装向导，用本地替身代替 cloudflared，并让 Pocket 使用临时端口。覆盖取消、令牌隐藏和权限、首次启动、重复启动、设备拒绝与撤销、停服、修改历史可见性和旧版保护。外网跳转用模拟响应。这个测试不会新增 Cloudflare 配置。
- 要核对真实外网，先在自己的 Cloudflare 账号上配置 Access，确认 Tunnel 显示 Healthy，再执行 `./omp-pocket check`。用未登录的 Safari 首次访问时应出现指定团队的登录页。最后在选定的浏览器完成配对和 `/lab` 收发。测试过网页和本机入口不等于验证过每个读者的 DNS、证书和邮件投递。

## 发布前核对运行环境

看一遍 [Bun 安全公告](https://github.com/oven-sh/bun/security/advisories)、[Bun 新版说明](https://bun.com/blog)的 Security 一节和 [cloudflared 版本说明](https://github.com/cloudflare/cloudflared/releases)。Bun 有些安全修复只写在新版说明里，没有公告。有新的高危修复时，提高 `scripts/selfhost.py` 里的 `BUN_MIN`。换 Bun 版本要同时改 `scripts/toolchain.json`、`package.json` 的 `@types/bun`、`bun.lock`、`tests/linux/provision.sh` 和安装文档，`bun run linux:cli` 会核对它们一致。再用新版 Bun 跑完下面的测试，并执行 `bun run demo` 重建离线 HTML。

## 运行测试

在一台主机上一次跑一轮完整的浏览器和终端测试。`lab-smoke` 会比较同一用户在测试前后的固定应答器进程，另一轮 `tests/preview.ts` 恰好启动时也会被计入。如果看到多出进程，先核实归属，不要批量停止 OMP。

以下命令从 Git 工作副本根目录执行。`bun run public:check` 检查 Git 暂存区，不能在解压后的目录执行。只拿到源码包时，改用 `python3 -I -B scripts/check-public.py --zip /path/to/source.zip`。Linux 的全量脚本在 Mac 宿主检查 Git 索引，在 Ubuntu 客机复验打包规则、双语界面和两条离线演示。

先按[贡献指南](../CONTRIBUTING.md)安装 Node.js 和 Playwright 浏览器。在 Mac 项目目录中，现有依赖可以直接使用。重新安装依赖时使用锁文件。WebKit 也可以通过 POCKET_WEBKIT 传入 Playwright 对应版本的 pw_run.sh。

```sh
bun install --frozen-lockfile --ignore-scripts
bun run format:check
bun run check
bun run omp:check
bun run setup:test
bun run install:test
bun run station:test
bun run diagrams:test
bun run depth:test
bun run results:test
bun run inputs:test
bun run lifecycle:test
bun run menu:test
bun run project:test
bun run mac:questions
bun run mobile:work
bun run materials:test
bun run mobile:continuity
bun run quotes:test
bun run reading:test
bun run reading:live
bun run inbox:demo
bun run inbox:test
bun run review:demo
bun run readme:test
bun run outline:test
bun run language:test
bun run public:test
bun run public:check
bun run review:test
bun run approval:test
bun run review:vault
bun run workspace:pages
bun run native:mobile
bun run experience
bun run quick:test
bun run preview:test
bun run workflows
bun run duo:cover
bun run delivery:test
bun run results:use
bun run terminal:test
bun run share:test
bun run upgrade:test
bun run mac:picker
bun run mac:catalog
bun run mac:idle
bun run mac:back
bun run mac:approval
bun run mac:browser
bun run e2e
bun run demo
bun run screens
bun run duo:webkit
bun run duo:chrome
bun run duo:pwa
bun run duo:appearance
bun run duo:focus
bun run duo:controls
bun run catalog:payload
bun run duo:corners
bun run duo:rotation
bun run duo:return
bun run duo:portrait
bun run duo:keys
bun run duo:gestures
bun run duo:identity
bun run duo:reopen
bun run terminal:webkit
bun run terminal:chrome
bun run browser
bun run browser:webkit
```

浏览器二进制由 Playwright 提供。未安装对应版本时，可使用 node_modules/.bin/playwright install chromium webkit。线上运行不用 Playwright。源码包不包含本机认证、工作目录、设备公钥、Cloudflare 运维目录与账号配置。

上面的 `bun run setup:test` 也会跑 `tests/linux_cli.py`，Linux 命令行逻辑在 Mac 上照样核对。Linux 与 WSL 的测试清单、虚拟机里的 systemd 检查和 WSL 实机验收，见 [Linux 与 WSL 说明](LINUX.md#复验)。Linux 通过不等于 Mac 通过。

## 2.14.1 没看过的窗口先留着

- `bun test tests/waiting.test.ts`：没看过的回复让它的会话留 4 小时，从写完算起，排不进列表的也算；看过、撤销、重启、时钟被拨回和读不到 OMP 时各是什么结果。Pocket 第一次读的时候已经写完的不留，之后写完的不管成功、失败还是以问句结尾都留。
- `bun test tests/waiting-service.test.ts`：整个服务一起跑。Pocket 开的窗口做完后没人看，20 分钟后还在，`/resources` 写「结果还没看过」、不计空闲时间；在菜单里或手机上看过，再空闲 5 分钟收起；满 4 小时后也从头算这 5 分钟。手动关闭、「释放空闲窗口」和「本轮成功后关闭后台」照旧，以问句结尾的照旧留得更久，一条没看过的回复只留住它自己的窗口，中途重启 Pocket、有 4 分钟读不到 OMP 都不影响。
- `bun test tests/reliability.test.ts tests/run-state.test.ts`：这样的窗口仍算可以释放的，超过 4 个时写着「结果还没看过」的排在最后，手机上有草稿的照旧保留；没有手机连着的窗口也一样，定时的检查同样不关它。
- `bun run lifecycle:test` 里的 `tests/resource-view.mjs`：中文写「结果还没看过」，英文写「Result not seen yet」，都没有倒计时，「释放空闲窗口」把它算在内，确认时标出没看过的，排不进这一批 4 个的也写明。
- 真机补验，先允许 Pocket 列出历史：从手机的 `/mac` 继续一条测试历史，发一个要做一分钟左右的任务，让它不要提问，不等做完就切到另一条会话，没有就输入 `/lab`，只回到工作台不算离开。约 10 分钟后先看菜单栏图标旁边的数字还在，不要点开菜单。再在手机的工作台点「设置 → 主机资源」，那个窗口写着「结果还没看过」。写着「正在查看」的，在工作台点「会话 → 最近与已存会话」换到另一条，再刷新。最后点开菜单，那一条也在。这样就算看过了，约 5 分钟后窗口收起。
- 整套测试已在 Mac 上跑过，Linux 那一套已在 Ubuntu 22.04、24.04、26.04（arm64 虚拟机）上跑过，其中一部分用的是真实的 OMP（Mac 上 19.9.1，Ubuntu 上 19.6.1），从 2.14.0、2.12.0、2.10.0 升级和退回也演练过。4 小时是在测试里把时钟往前拨验证的，没有真的等过；另外用真实的 OMP 和真实的 5 分钟在 Mac 上看过一次，没看过的窗口过了空闲时间还留着，看过并离开后约 5 分钟收起。这一条还没有在真机上用过。没有验证：苹果真实的推送服务、WSL2 和 x86_64 的 Linux。

## 2.14.0 谁在等我

- `bun test tests/waiting.test.ts tests/waiting-types.test.ts`：最多列 12 个、没看过的在前，数字不受 12 个限制；看过的 24 小时后移走，没看过的留 7 天；第一次读时已经写完的都算看过；重启后看过和没看过的都不变；记录只有本人能读，坏了就重建，不会一下子冒出一堆。
- `bun test tests/waiting-omp.test.ts tests/waiting-omp-core.test.ts`：从会话文件里看 OMP 停在哪里。写完、提问、等批准和失败都算，你停掉的不算，只说「跑完再汇报」的，等结果来了，或者连接说 OMP 已经空下来，才算。没有在手机上点开的窗口也算。
- `bun test tests/codex.test.ts`：对着生成的 Codex 文件夹，只列你在终端里开的会话，写完 20 秒后才列；读过之后文件夹原样不动；问过密码的那一轮不露出数字；每种读不了都有原因。
- `bun test tests/waiting-service.test.ts tests/waiting-socket.test.ts`：OMP 和 Codex 放进同一个服务。运行中打开和关闭 Codex，哪些操作算看过，撤销恢复哪些，重启后不重来，设备只拿到名字、状态和过滤后的句子，拿不到读不了的原因；菜单怎么问、服务怎么答。
- `bun run setup:test` 里的 `CodexCommand` 在临时主目录里运行 `./omp-pocket codex`，核对中英文的输出，文件夹不合要求、或者 Codex 的记录放在别处时不做改动。`tests/linux_cli.py` 核对读不了的原因在服务、终端和菜单里都有、说法一致。
- `bun run menu:test` 核对菜单栏的数字和每一行，画出来的才算看过，服务不回答时写「暂时读不到」。菜单只画在内存里，不出现在屏幕上。想用眼睛看，按 `tests/menu-preview.swift` 开头的命令画成图片。
- `bun run lifecycle:test` 里的 `tests/waiting-rows.mjs` 用离线演示和假的主机，核对工作台和 `/tasks` 两处的字、排版、停留 3 秒、「全部标为已看」和撤销，以及从另一台电脑看时不算。`tests/waiting-online.mjs` 用真实的服务和生成的 Codex 文件夹从头走一遍。
- 真机补验：换上新的菜单栏程序，让一个 OMP 会话写完，看数字出现，点开菜单后消失。执行 `./omp-pocket codex on`，在真实的 Codex 里做完一件事，一分钟内菜单和手机上都能看到。在 Codex 里接着说一句，再打开菜单和手机上的列表，那一条都不在了。在 iPhone 和 iPad 上看一遍「Codex」这一组，再点「全部标为已看」和「撤销」。深色和浅色菜单各看一眼。
- 整套测试已在 Mac 和 Ubuntu 22.04、24.04、26.04（arm64 虚拟机）上跑过，用的是真实的 OMP（Mac 上 19.9.1，Ubuntu 上 19.6.1），从 2.12.0、2.10.0、2.9.2 升级和退回也演练过。真实的 Codex、真实屏幕上的菜单和读屏软件还没有试过，真机上还没有用过。没有验证：苹果真实的推送服务、WSL2 和 x86_64 的 Linux。

## 2.13.0 搜索与短回复

- `bun test tests/continuity.test.ts`：一次请求读完 48 MB 的历史，时间用完时停在会话中间、下一次从那里接着读，每次都写明读完几个、还剩几个。
- `bun run workflows` 最后一段让主机每次只读一个会话：页面不用点就查到底，查不到时写明已查全部多少个会话。
- `bun run lifecycle:test` 里的 `tests/short-replies.mjs`：OMP 做完才出现短回复，点一下只填输入框、不发送，再点取消；自己写了内容、OMP 在做或在提问时不出现；320 像素宽的英文界面每个按钮都完整。
- `bun test tests/private-access.test.ts`：主机接了外部检索时，同步不等它的权限检查，答案变了手机会收到；旧答案在重新检查期间照旧显示，但不能凭它发送；迟迟不回答的检查按拒绝算。
- 真机补验：搜一个只在很早的会话里出现的词；在一条做完的回复下点短回复再发送。

## 2.12.0 多台设备同时使用、一键看完

- `bun test tests/together.test.ts tests/deployment.test.ts tests/v2.test.ts`：两台设备同时给一个会话发消息、改同一个队列，移除其中一台时只撤回它排队的那几条，一台的连接到期不影响另一台，未配对的设备什么都拿不到。
- `bun run delivery:test` 用两套浏览器配置轮流发消息，中间没有任何接手步骤，两边都看到全部回复，草稿不串。
- `bun run inbox:test` 在一台上点「全部标为已看」，另一台同时清空，撤销后两边都恢复。`tests/inbox-demo.mjs` 核对四种宽度下的按钮，OMP 正等着回答的两题要留下。
- `bun run lifecycle:test` 里的 `tests/together.mjs` 开一台手机、一台平板：手机改排队的消息时平板点了继续，保存后仍暂停；看完含问句的结果后「撤销」还在；手机有草稿时平板关不掉那个会话。
- `bun run inputs:test` 核对两台设备都能看用量、都能语音输入，电脑同一时间只转写一台的录音。
- `bun test tests/joining.test.ts`：已配对的设备允许或拒绝新设备，编号只认当前那个、只能用一次，满 4 台只能拒绝，十分钟内拒绝三次后暂停，名字只有固定几种，老网页和老主机照旧。`tests/deployment.test.ts` 核对从别的工作台打开的页面看不到申请，也不能批准。
- `tests/together.mjs` 里第三台设备自己显示编号，手机点一下「允许」它就进入，刚弹出时的误触不算，被拒绝的那台不再追问。`bun run duo:identity` 核对哪些设备打开就有编号、哪些先提示加到主屏幕。
- 真机补验：手机和 iPad 同时开着，轮流发消息，各自锁屏再回来，都不用重新登录。用手机上的「允许」加一台 iPad。
- 整套测试已在 Mac 和 Ubuntu 22.04、24.04、26.04 的 arm64 虚拟机上跑过。真机上简单试用过，包括两台设备同时在线。还没有在真机上验证：用「允许」加设备。也没有验证：苹果真实的推送服务、WSL2 和 x86_64 的 Linux。

## 2.11.0 会话接回与打开速度

- `bun run mac:back` 用真实 OMP 在任务中途关掉窗口再重新打开，核对中断只报一次、会话自己接回、停止分享和手机上断开的不接回。换 OMP 版本时和 `omp:check` 一起跑。
- `bun test tests/open-sessions.test.ts tests/first-sync.test.ts`：等多久、记哪些、什么时候放弃，首次同步先给哪个会话、每次给多少、旧主机不认识新请求时怎么办。
- `bun run lifecycle:test` 里的 `tests/session-back.mjs` 核对两种语言下的关闭说明、草稿和阅读位置，`tests/first-open.mjs` 在慢网络下打开四个长会话，核对当前会话先到、其他的不显示为空、未读数不多报，再从主屏幕图标打开三次：沿用连接、服务重启过、设备被撤销。
- `python3 -I -B tests/maintenance.py` 核对更新期间别的启动进不来，新版没起来时先占住锁再换回旧版。
- `bun run public:check` 会拒绝安装步骤里的旧版本号。两个仓库都要跑。
- 真机补验：Mac 重启后打开 OMP，手机上原来开着的会话自己回来；用蜂窝网络从主屏幕图标打开；看一张四列以上的表。

## 2.10.0 看完结果、用上结果

- `bun run results:use` 在 WebKit、Chromium 上走一遍：回复里的网址和文件怎么认、点之前不访问外网、新窗口拿不到 Pocket 页面、文件预览和刷新、文件夹外和名字像密钥的文件被拒绝、只读设备打不开；再点已完成的任务，没有文件时进入对话，有文件或已经有新一轮时打开结果。
- `bun run inputs:test` 另验锁屏时转写文字进入草稿，录音清除后有提示。
- `python3 -I tests/guard.py` 用假的服务程序检查意外退出、正常停止、第一次就没启动、反复退出、等待时执行停止、另一个命令占用锁。`tests/setup.py` 用真实服务强行结束一次，确认只剩一个连接器。
- `bun run mac:idle` 用真实 OMP 断开 10 秒后接回同一条会话，确认没有新增推理。
- 真机补验：点回复里的网址和文件各一次；点一个没有文件的已完成任务，页面停在那条回复的开头；转写完先不插入就锁屏，回来后文字在草稿里。
- 整套测试已在 Mac 和 Ubuntu 22.04、24.04、26.04 的 arm64 虚拟机上跑过。真 iPhone 上只做过简单试用。还没有验证：苹果真实的推送服务、WSL2 和 x86_64 的 Linux。

## 2.9.2 运行状态与通知

- `bun test tests/run-state.test.ts tests/activity.test.ts tests/finish-close.test.ts tests/safe-stop.test.ts`：OMP 还在等命令时不报完成、不关窗，自动重试不误报失败，还有几项后台任务，进度隔多久报一次，看过就不推，离线和重启后补发，待发记录里没有文字。
- `bun test tests/brief.test.ts`：从待办、回复和问题里取哪一句，遮掉链接、路径和像密钥的字符，中英文通知的写法。例子都是自拟的，不要放真实会话里的句子。
- `bun run delivery:test` 最后一步是 `tests/alert-choice.mjs`，走一遍顶部提示、「写明内容」和「只写状态」。`bun run lifecycle:test` 里的 `tests/run-state.mjs` 检查状态行，以及还有后台任务时的关窗确认；`tests/owner-states.mjs` 核对「等你回复」「等你批准」「失败」和还有后台任务时，每个页面写法一致、标题栏放得下，你回话之后也跟着变。
- `bun run linux:cli` 核对只给 Pocket 用的 Bun：什么时候用、什么时候不用并说明原因，以及 Mac 和 Linux 指南里的下载地址和校验值与 `scripts/toolchain.json` 一致。
- `bun run omp:check` 要对安装文档列出的每个 OMP 版本各跑一次，一次只跑一个。
- 真机补验，两种「通知里写什么」各走一遍：发一个十几秒的任务后马上锁屏，只响一次。让 OMP 给三个选项，再让它答完后反问一句，点通知都回到原会话。开飞行模式十几分钟后关掉，补到一条并写着几点发生。给一个超过 5 分钟、有待办清单的任务，进度不响，写着第几步。把「显示预览」设为「解锁时」，确认锁屏上看不到内容。
- 整套测试已在 Mac 和 Ubuntu 22.04、24.04、26.04 的 arm64 虚拟机上跑过。还没有验证：真 iPhone、苹果真实的推送服务、WSL2 和 x86_64 的 Linux。

## 2.9.1 进程退出与内存

- `bun test tests/finish-close.test.ts tests/reliability.test.ts tests/safe-stop.test.ts`：逐轮授权、回执缺失、新工作、撤权、关闭复核时的竞态、菜单停止保护和进程采样边界。
- `bun run lifecycle:test`：离线示例、旧版主机、双语进度与取消、保留原因和倒计时。用隔离 OMP 核实退出、写锁释放、重开已保存结果不启动新进程。
- `bun run inputs:test`：关窗、离线、两台设备同时用、整页退出。配置合成语音后检查识别结束的采样峰值和当前占用分开显示。Mac 另查菜单栏「取消」默认选中；仅使用隔离安装测试停服和恢复。

## 2.9.0 用量中心与语音输入

- `bun test tests/usage-provider.test.ts tests/usage.test.ts tests/deployment.test.ts`：多账号脱敏、缺失和重置窗口、缓存、快照与主动分享边界、临时签名设备、多台设备同时使用。
- `bun test tests/voice-capture.test.ts tests/voice.test.ts tests/speech-engine.test.ts`：单声道转换、越界和静音处理、加密分片顺序、过期、取消、内存管道、进程回收与草稿保护。
- `bun run inputs:test`：WebKit 和 Chromium 上的手机与平板。使用隔离的双主机、合成音频和测试识别器。两种浏览器都用合成音轨模拟麦克风输入，实际测试媒体编码、解码和停止音轨；不申请系统麦克风权限。设置 `POCKET_QA_VOICE_WAV` 为合成中文测试 WAV 的绝对路径，可在配置好本地识别的主机上测试实转写。同时指定 `POCKET_QA_VOICE_M4A` 可在 WebKit 验证 M4A 格式。测试句包含「工作进度」或「测试报告」。不要使用私人录音。
- 真机补验：Safari 和主屏应用分别检查拒绝麦克风、录音后取消、切后台释放、已有附件和草稿、编辑后手动发送。确认旁观设备不能读取账号用量，原生会话查看用量不触发模型对话。

## 2.8.0 图表批注与长回复

- `bun run demo` 后运行 `bun run depth:test`。用 WebKit、Chromium 核对圈选、按比例输入、缩放转屏、撤销、带标记的 PNG 像素、附图草稿、两台设备各看各的与只读限制。
- `bun test tests/reply-parts.test.ts tests/deployment.test.ts` 核对超长回复边界、跨页字符、分页、过期、权限和加密传输。离线演示中可发送「长回复示例」，检查加载、收回以及切换沉浸阅读。
## 2.7.0 阅读与成果

- `bun run demo` 后运行 `bun run results:test`。离线页验证两种语言、窄屏、转屏、字号、草稿、原文定位、清屏和只读会话。签名测试主机验证成果来源、同名文件换版、历史翻页、网络恢复、主机重启和撤销授权。
- `bun run diagrams:test` 同时验证导出。解码下载的 PNG，核对尺寸、两端像素、明暗主题和关闭后的资源回收。真机另测系统分享和复制图片。
- 续接时先上线同名的另一条会话，确认不带入草稿、不自动重发消息、附件或审批；原会话恢复后核对阅读位置和未发送文字。

## 2.6.1 全屏看图

- `bun run diagrams:test` 在 WebKit 和 Chromium 用合成消息验证 SVG、Mermaid、长时序图、适宽、双击、旋转、键盘、分栏与返回原位。流式改写和撤销设备权限后，查看器应关闭并移除图片。
- Chromium 另测合成双指缩放、取消手势后的拖动和图上纵向滑动。真机需单独核对：双指缩放时网页本身不变大，转屏后回到同一处，退出时未发草稿仍保留。

## 2.6.0 会话图表

- `bun run diagrams:test` 在 WebKit 和 Chromium 中通过临时主机接收合成消息。检查半段图表、闭合后继续输出、前文修订、转入历史时的显示状态，以及长 SVG 和 Mermaid 时序图。验证查找、引用行入口、放大、分栏和出错后继续绘图。
- 打开本版 `OMP-Pocket.html`，进入终端发送「图表示例」或 `Diagram example`。断网核对图形、明暗主题和窄屏；切走再回来，图表仍在原消息中。测试只用示例数据，不提交真实对话。

## 2.5.1 统一字号

- `bun run station:test` 会运行 `tests/home-size.mjs`。在离线演示里，分别用 WebKit 和 Chromium 比较工作台、会话正文、项目与任务中心的实际字号，覆盖 11–18px 的每一档。检查大字号问题标题、文件说明、栏目下划线和触控范围。
- 在会话中用 A+ 调大，回到 `/home`，刷新后再进入。输入 `/font 16`，再用标题菜单中的数字恢复 12px。确认页面间字号同步，搜索框聚焦时不会缩小输入文字。
- 在手机上用 18px 查看需要回复的长问题，在有键盘的情况下展开、折回。核对状态能换行，动作按钮可点，草稿不变。最后恢复原字号。
- Safari 同时保留两个标签，从 Duo 外屏进入问答、调出键盘再展开，特别检查第一次展开。核对题目、输入框、提交按钮位于系统键盘上方。折回再展开，单次提交只产生一次回答。`tests/reader.test.ts` 和 `tests/home-size.mjs` 覆盖浏览器工具栏变化时的尺寸序列、真实键盘读数恢复和冷启动保护。

## 2.5.0 连续处理

- `bun run station:test` 在 WebKit 和 Chromium 走完两种语言的首页、项目和任务中心。检查后退位置、文字与单选草稿、全屏成果和切换设备尺寸。软键盘缩放时，要检查输入框和按钮实际落在可触区域。
- `bun run project:test` 用临时的 OMP 会话和已配对测试设备，检查同一项目内切换、连续两次点击、输入法、延迟时继续打字、第二台设备和长历史恢复。核对会话数和模型请求次数。预览已存历史不会启动 OMP，明确确认后才恢复。
- `bun run check` 验证新到事项不插队，已处理、变化、歧义或超出权限的条目不再打开。复验 Duo 从外屏输入中展开，多标签 Safari 短暂报告键盘区域可用时，普通窗口与新输入仍采用自己的尺寸。
- 用[离线演示](CONTINUE.md)核对折叠与旋转。提交前复核原问题，临时回答只在当前页面。清理本轮测试身份和测试窗口。

## 2.4.0 项目工作台

- `bun run check` 检查同名目录、冲突编号、临时房间与主机编号、隐藏项目、版本计数和旧会话匹配。`bun run project:test` 启动临时 OMP 和两个已配对的测试浏览器，验证创建、材料、固定、在原会话回答、回到草稿、历史预览、撤回登记和第二台设备。
- `bun run station:test` 用 WebKit 和 Chromium 验证窄屏逐层进入、宽屏分栏、固定与返回。`bun run terminal:webkit` 和 `bun run terminal:chrome` 验证仅分享主机不显示登记目录。
- `bun run review:test` 检查编辑草稿时更新无关文件。核对期间按钮不可发送，结束后保留原稿。替换原件仍需确认，重复点击不会重复提交。
- 真机可按[图文指南](HUB.md)再走一遍。确认使用无敏感信息的测试项目。不要把真实材料、问题正文或浏览器存储内容附到公开反馈中。

## 2.3.0 回执、连接与主机资源

- `bun run check` 覆盖中断计数、报告字段、记录边界、过期的窗口快照、休眠计时、读取失败时暂停回收以及静态资源压缩协商。
- `bun run native:mobile` 在 WebKit 和 Chromium 运行本地模拟模型。核对提问保护、断网重连、回执与原始进程数。切换浅色和深色、320 像素窄屏与展开横屏。截图只用临时数据。
- `bun run terminal:test` 和 `bun run share:test` 检查隔离进程可见范围与主动分享。`bun run terminal:webkit` 与 `bun run terminal:chrome` 检查仅分享时不出现回收控件。
- `REAL_IDLE=1 bun run mac:idle` 按真实时间等待默认回收周期。在等待期间核对原桌面窗口存活，退出后核对历史、进程和写入锁。不要用日常会话测试释放操作。

## 2.2.2 接入分享

`bun run share:test` 用临时 OMP 窗口验证进程筛选、登记延迟、首次确认丢失和自动重连。重试后只应有一个接入者，不得重复提交任务或重放接入前的文字。`bun run terminal:webkit` 与 `bun run terminal:chrome` 还会在配对的临时浏览器里验证 `/mac` 引导、只读与控制两种分享、控制按钮与窄屏布局。平台名称来自主机。模拟 WSL2 标签和 Ubuntu 虚拟机均不能代替 WSL2 真机验收。

## 2.2.1 收件夹验收

`bun run check` 测试零分配块的非空文件、下载中的替换和撤销、分块校验与陈旧版本。`bun run materials:test` 在两种浏览器模拟下载成功。Mac 另在未登录 iCloud 的临时目录模拟未下载项、失败和恢复。打开两张工作表后返回，核对勾选不丢失、尚未归档、没有启动 OMP。同名文件连续保存后，导入一份 10 MiB 合成文件，检查没有返回 429、关闭面板或多出模型请求。实机云同步须另行验证，只用用户自选的非敏感样本。

## 2.2.0 项目材料库

- `bun run check` 包括独立项目、权限交接、分块校验、去重、同名新版、旧版本冻结、重启、目录变化、批量回滚、收件夹链接和源文件保留。
- `bun run materials:test` 用独立签名设备和本地固定应答器检查文件、摘录、预览、选择会话、送出一次、关闭和两台设备之间的隐私。Mac 在临时目录模拟 iCloud 已下载副本，不会使用测试者的 iCloud 云盘。其他主机走文件选择器。
- 真机另验微信能否交出文件、同一账户同步、未下载项和弱网重开。使用无业务内容的虚构样本，记录版本与通过情况即可。

## 2.1.1 工具目录验收

- `bun run check` 用合成输入核对普通会话命令、换行、缺失清单、名称不匹配和已登记的 MCP 服务。无法核实的输出继续报错。
- 另在 OMP 19.8.6 上执行 `node tests/bare-commands.mjs`。临时用户只加载 26 个独立命令。WebKit 和 Chromium 分别用中英文走签名配对、`/skills`、带筛选的目录和 `/health`。检查零推理请求、无探测按钮、无命令名或描述泄露。
- Ubuntu 的验收使用无主机目录挂载的测试环境。单独核对 Windows 上的 WSL 和真机结果。

## 2.1.0 协作验收

- `bun run check` 覆盖分工全量预检、重复提交、同一会话的两种入口、设备撤销、发送中断、重启恢复、子任务脱离父回合及最终回复归属。
- `bun run station:test` 在中英文离线示例里检查 7 种宽度。另用签名浏览器通道模拟两个独立站点，核对选择焦点、草稿、旁观权限、预览过期、断线核对、已有回复和未发项。
- 配好 OMP 19.8.6 后，在项目根目录运行 `bun --no-env-file tests/team-native.ts`。脚本启动两个临时 OMP 终端和本地固定回复服务，一个终端实际调用 `task`。应看到两个子任务，父会话收到最终回复，每个目标只完成一次。测试不需要真实模型账号。旧版工具的事件格式可能不同。
- 在 Duo 主屏幕版从外屏填写共同目标，展开后转竖屏。核对内容和预览按钮，再在下方的分工说明输入文字，带着键盘转横并折回。输入框和预览按钮都应留在键盘上方。另测小窗、缩放、键盘收起和附件。验收记录分开写模拟器、浏览器与实际设备的结果。

## 2.0.0 工作台验收

- `bun run station:test` 在 WebKit 和 Chromium 里检查 320、393、466、669、951、1194 与 1440 像素宽的真实演示入口。检查冷启动待办、问答、未读成果、草稿、操作区和离线行为。再通过两台本机模拟主机核对来源、独立配对、草稿交接和重启后的暂停队列。
- `bun run install:test` 检查本机安装向导、来源校验、摘要不一致、版本切换及失败回退。额外使用 `python3 -I -B tests/local-site.py /path/to/caddy`，以回环地址和临时目录验证 HTTPS、密码及设备关卡。
- `bun run approval:test` 包括经接收方确认的审阅交接。`bun run duo:reopen` 区分新启动与原会话回到前台。真机需另查浏览器的登录态、背景通知和不同网络间的可达性。
- 跨主机和网关用合成数据，不连接生产站点。Ubuntu 虚拟机测试不覆盖真实 Windows 睡眠策略、局域网路由或手机证书信任。用户自行管理的 OMP、模型、域名、设备登记和外部数据权限不随发行包交付。

## 1.11.0 主机与手机联调

- 在空目录核对发行包的 `SHA256SUMS`，确认 `./omp-pocket --version`、手机标题详情和安装包版本一致。旧版升级还要对照原设备、会话、项目和待处理项。
- Ubuntu 22.04、24.04 和 26.04 分别运行命令行、真实 OMP、隔离工作区和模拟隧道测试。检查 `doctor --summary` 的两种语言，确认输出中没有主目录、域名或令牌。
- WSL2 需要在真实 Windows 电脑单独核对配对和收发。记录实际 Pocket 与 OMP 版本。关掉终端、系统重启及休眠恢复逐项记录，未测的行为不当作通过。

- `bun run mobile:continuity` 让滚动通知晚于同步结果到达。收到新消息时保留阅读位置，点「最新」后恢复跟随。
- `bun run approval:test` 先在批注待定时加入同类型候选文件，核对「通过」始终可点，单次触摸即可进入下一条。在最后一次通过后分别替换已批注的表格和写入无关文件。前者要求重新复核受影响的条目，后者允许一次触摸完成。测试仍检查模型调用次数和本地记录清除。

## 1.10.0 跨会话未读

1. `bun run check` 核对空会话、历史清空、计数边界、连续更新与断开时的取消逻辑。缺少权限、代次不匹配或记录被截断时，不能补算不完整的计数。
2. `bun run reading:test` 在六种屏幕宽度、两种浏览器下用离线会话验证 `/unread all` 补全、窄屏入口、过滤、首次跳转、逐条清除、草稿和双语显示。
3. `bun run reading:live` 使用本机临时配对。离开空会话后一次追加 84 条消息，刷新后首条应为第 169 条。只发工具回执应无未读。再验证普通切换、跨页跳转、两个独立草稿、后台清空记录及移除设备。未读列表不得启动新窗口或触发模型。
4. `bun run mobile:continuity` 与 `bun run duo:focus` 检查已结束提醒、搜索、第二台设备与关闭回执。

## 1.9.0 新消息与阅读位置

1. `bun run check` 覆盖可读范围、计数请求、权限切换、清空记录、连续两批更新和 4,096 行阅读位置查找。
2. `bun run reading:test` 在离线演示里检查中英文、深浅色、窄屏与大屏的消息数、横竖屏往返后第一条的可见性、返回原处、草稿和重复体验。
3. `bun run reading:live` 使用两台临时浏览器和合成记录。停在第 22 条，离开后追加 84 条消息和若干工具回执，两次重载后仍应看到 84。第一条为第 169 条。返回后再添 5 条，计数应为 89。滑到下一页，再返回第 22 条，点「最新」到第 257 条。清空记录、移除设备后不能残留上一页的内容或计数。
4. `bun run duo:gestures` 和 `bun run duo:focus` 检查折叠往返、查找和输入区域。手工再试一次主屏幕版的横竖屏切换，检查键盘、草稿和阅读位置。

## 1.8.1 旋转与草稿

- `bun run duo:cover` 复现主屏幕版的两类异常。合屏横向 678 × 466 时，键盘打开，可视高度可能仍为 398。转回竖向 466 × 678 时，可视高度可能只剩 32 或 49。检查输入、发送、收藏备注和保存按钮在可点范围内，键盘收回后恢复完整高度。
- `bun run check` 包含键盘工具条、双侧安全区、浏览器标签、窗口尺寸不匹配等反例。`bun run reading:test` 检查手势结束后备注框可编辑，移动手指不触发收藏。
- `bun run reading:live` 在 168 条合成消息中停在第 22 条，保存草稿、刷新、定位并点「恢复」。检查文字完整、位置不跳、没有新增推理。`bun run delivery:test` 另验不确定回执和重复发送保护。
- 从 Safari 将临时测试站点添加到主屏幕，在 iOS 27.3 的 iPhone Duo、iPhone 18 Pro 和 11 英寸 iPad Pro 模拟器检查转向、接手和键盘。Duo 的首次启动报告数据迁移告警，之后 Safari、主屏幕图标和软键盘可用。此次覆盖合屏、英文和拼音输入及 iPad 双栏。外接实体键盘、Windows WSL2 和真实手机另行验收。

## 1.8.0 收藏、续读和进度

- `bun run check` 覆盖分页边界、重复内容、记录截断、工具时间和权限校验。`bun run reading:test` 用 WebKit 和 Chromium 打开离线演示，在 320、393、466、669、951、1194 像素宽度检查长按、备注、项目筛选、引用、快捷键和分栏。
- `bun run reading:live` 使用临时配对、合成记录和原生 OMP 固定响应器。刷新后要能恢复第 22 行的行内位置，跳回第 12 条收藏，离开后只把 12 条新对话计为未读。关闭续读要保留收藏。两台设备同时打开时，都看不到对方的本地备注。
- 时间线覆盖同时运行的工具、失败、继续、结束和同名文件替换。原始参数、结果和句柄不应出现在面板。不要用真实用户会话或个人目录做公开截图。

## 1.7.0 跨轮引用

- `bun run check` 检查按原会话顺序组合、身份和版本核对、超长文本、跨天时间、命令保护、同名旧快捷命令和 Unicode 边界。
- `bun run quotes:test` 在 WebKit 和 Chromium 里测六组视口，包含英文、中文、搜索、键盘、复制失败、取消和接着写。测试只读演示数据，剪贴板使用本地替身。
- `bun run mobile:continuity` 在带签名的临时会话里跨页选择，再接入第二台测试设备，确认选文留在原设备、新设备看不到、推理计数未增长。

## 1.6.0 对话目录与阅读位置

- `bun run outline:test` 在 WebKit 和 Chromium 里打开打包好的离线演示。覆盖中文和英文、320 至 1194 像素、查找带词转入目录、键盘收起、选中文字、清屏及网络访问检查。
- `bun run mobile:continuity` 使用临时身份、原生 OMP 和固定回复。检查翻页、追踪新消息时保持选中项、返回之前的行、保留草稿和选择区。关闭后立即新建，再从目录取更早一页，核对模型轮数没有增加。
- `bun run check` 包含目录分组和会话列表刷新竞态。并发读取只重新扫描一次，仍检查新会话的占用状态，拒绝接管正在使用的窗口。
- `bun run screens` 覆盖平板返回横屏时残留的正方形尺寸。`bun run approval:test` 用无关文件更新和原件替换两种情况检查验收按钮。

## 1.5.1 语言切换

- `bun run language:test` 在 WebKit 和 Chromium 的窄屏、Duo 折叠与展开宽度、平板上，覆盖自动语言、手动覆盖、刷新、光标、技能搜索、跨语言批注和配对中的设备编号。使用合成会话，核对切换不创建额外窗口或模型请求。
- `bun run readme:test` 对中英文样表及代码引用分别断网演练。`bun run check` 验证通知仅从本机设置读取语言，没有选「写明内容」的设备只收到状态。
- `bun run setup:test` 和 `bun run menu:test` 分别验证中英文向导、令牌无回显、菜单选择及重复项目保护。真正的通知送达和设备外观还需在自己的主屏幕 App 验证。

## 首页演练

`bun run readme:test` 在 WebKit 与 Chromium 里断网打开仓库自带的 HTML，分别按手机和平板宽度走完 A03 批注、模拟发送、核对 B4 到 D4、验收、选中补丁第 3 行并返回原文。演练中出现外部请求或脚本错误都会失败。

## 1.5.0 改稿验收

- `bun run check` 包含任务状态、回执、原设备通知、重复消息、单元格地址、失效结论、快捷命令兼容与批次隔离。
- `bun run approval:test` 使用两套浏览器、临时签名设备和本机固定响应器，启动真实 OMP 子进程。检查五份示例文件的旧版保留、三条通过与两条再改、换版阻止发送、丢回包重连、手工选择改名文件、两台设备与关闭后清除。校验模型收到的原始文本，不把页面截图作为消息附件。
- `bun run review:vault` 仅使用本地浏览器存储，检查同一浏览器的多页冲突、过期、跨会话移用密文、篡改有效期和关闭时的未完成写入。
- `bun run review:demo` 使用 WebKit 和 Chromium 离线测试窄屏上下滑动、宽屏分栏、旋转、紧凑键盘、取消及完成。另用 iOS 27.3 模拟器的临时 WKWebView 测试应用加载离线演示，检查 [iPhone 17 Pro](glass/approve-phone.png)、[Duo 外屏](glass/approve-cover.png) 和 [iPad Pro 11 英寸](glass/approve-pad.png)。[PDF](glass/approve-pages.png) 和 [Excel](glass/approve-cells.png) 画面来自 WebKit 测试。以上均为合成文件，未向个人设备发送真实系统通知。
- 真机可用自己的主屏幕图标开启通知。把同一条会话中的两份示例文件分别批注，提交后退到后台，点改稿通知，在验收中通过第一条、退回第二条。确认草稿只有第二条，再决定是否发送。若文件另存，请先手动指定。实际模型运行可能产生费用。

## 1.4.2 私人服务隔离

- `bun run check` 覆盖本机开关缺失、凭据缺失、权限过宽、链接替换、服务禁用、缓存撤销和未授权收藏。离线演示不能包含私人服务名、快捷入口或实际站点地址。
- `bun run privacy:test` 使用临时用户目录、真实 OMP 与模拟授权。先让 OMP 列出同名工具，但拒绝服务授权，再分别验证授权和撤销。核对未获授权时手工输入技能也不会运行模型。
- `bun run native:mobile` 复查普通安装的技能调用和隔离模式。测试过程不使用维护者的 Mac 账号或私人服务。

## 1.4.1 工具清单和语义测试

- `bun run check` 同时验证 OMP 19.6 和 19.7 的清单格式。带连字符的服务名、名称前缀相同的两个服务、重复行、错误的命令后缀和已停用工具分别覆盖。
- `bun run workflows` 在临时目录中启动真实 OMP 和本地模拟的受限检索服务。通过 WebKit 与 Chromium 控制端输入 `/health`，手动点击测试，核对「语义命中」和检索正文不外显。此项只验操作流程。
- 上面的授权、检索和撤销测试都只使用合成服务。正常启动不会加载测试授权策略，也没有内置的团队服务。

## 1.4.0 多文件批注

- `bun run review:demo` 在 WebKit 与 Chromium 的六种窗口和离线模式中分别测试 CSV 选区与文本意见合并、文件换版、单条复核、编辑过的草稿重新整理、普通聊天草稿保留及零网络请求。
- `bun run review:test` 使用本地固定响应器、两个独立设备签名和真实 OMP 进程。核对 PDF 第 2 页、工作表范围、CSV 单元格、代码行与 PPTX 页码。换版后检查只有对应文件过期，确认前推理次数为零，确认后连续提交同一草稿只运行一轮。另测文件删除，第二台设备看不到未发的批注。
- `bun run terminal:test` 从手机协议单独验证原件已替换、文件已移除、引用其他会话的文件、伪造键、过期的连接和排队中发送均被拒绝。重放已收到的请求不会重复执行。
- `bun run check` 覆盖长摘录与输入上限、来源分组、旧版自定义命令、设备权限和单条引用。`bun run duo:cover` 在安装模式和缩放报告暂时失准期间打开再关闭预览。
- iOS 27.3 复测用 [iPhone 17 Pro Safari](glass/review-phone-verify.png)、[Duo 外屏的主屏幕图标](glass/review-duo-list.png)及 [iPad Pro 11 英寸 Safari](glass/review-ipad.png)。三台最终设备都完成 PDF 第 2 页与表格 C2 批注、替换原表、确认新版、提交一次、关闭后台。分别核对一次模型请求，关闭后测试进程和窗口均为零。仅使用临时配对与合成内容，未向实体设备发送推送。
- 初测 Duo 有模拟器迁移提示，在分栏开关遇到缩放异常后修正布局，并从新图标复测。第一台 iPad 在 XCTest 等待动画结束时多次超时，终止这次验收。另建一台干净的模拟器，去掉已聚焦文本框的多余点按后，完整流程通过。
- 发布前请在 macOS 用户目录下另建空目录，解压源码包。`bun run e2e` 有一项检查在隔离环境中无法读取用户目录的项目文件，若在 `/private/tmp` 展开源码，该目录不满足此检查的前提。

## 1.3.0 跨项目待办

- `bun run inbox:demo` 使用本地演示文件，禁用网络，分别在 WebKit 与 Chromium 验证 320、393、834、951 四种宽度。检查两个项目的待答问题、表格、补丁、稍后续答、标为已看和按项目回看。另在 28 个宽度分别切换 11 和 18 像素字号，模拟 99+ 条待办，检查标题栏按钮边界、遮挡和可点击区域。
- `bun run inbox:test` 使用临时配对和真实 OMP 进程，文件、问题和结果均为测试数据。分别在任务结束记录生成前、生成后返回前台，检查摘要。核对两台设备的已看状态一致、文件替换后拒绝旧预览、后续任务不会误收这份替换文件、无效 PDF 不会自动标为已看。
- `bun run mobile:continuity` 从待办进入暂停中的队列，核对待发条数、编辑和继续执行的顺序。`bun run workflows` 在关闭会话后从任务记录查看原回复和文件，核对进程数。`bun run check` 包含摘要去重、迟到记录和新任务的边界、只读设备限制、旧版记录兼容、文件和补丁类型、失效身份与服务重启后的已看状态。
- iOS 27.3 模拟器另测 [iPhone 17 Pro Safari](glass/inbox-iphone.png)、[Duo 外屏主屏幕 Web App](glass/inbox-duo.png) 和 [iPad Pro 11 英寸 Safari](glass/inbox-tablet.png)。在预先登记的示例项目里创建会话，从待办打开表格，完成单选、文字、单选三步问答。文字题点「稍后」，从待办点「续答」核对原文，提交后用 `/close` 关闭后台。三台设备对应的测试进程和 tmux 窗口均已归零。Duo 初次启动有系统迁移告警，随后安装和上述操作均正常。
- 上述测试在本机完成，未使用个人项目内容，未向实体设备发送推送。实体设备的键盘、系统推送和真实网络切换仍需单独核验。

## 1.2.2 操作连续性

- `bun run mobile:continuity` 在签名 WebKit、Chromium 会话中分别检查 180 条分批记录、阅读位置与草稿。使用两个临时原生 OMP 同时等待问题，交叉填写、暂存并核对回复。另查暂停、换序、撤回、改写、继续以及原始指令没有被重复发送。
- `bun run workspace:pages` 在私有临时目录生成 529 条合成消息，使用实际 OMP RPC 重新打开，确保先看到最新一页，并能向前翻完所有记录。`bun run mac:questions` 逐步重连核对原生待答题、起始时间和工具次数。
- `bun run check` 验证旧游标和旧队列版本失效、回执先于执行开始、暂停和撤权、工具结束、失去确认以及队列增量同步。

## 1.2.1 连续答题和项目创建

- `bun run mobile:work` 使用真实 OMP 和本机固定回复，依次触发单选、文字、单选。验证首题自动打开、同一个对话框呈现下一题、中文组词期间不打断、原草稿保留和「稍后」不重复弹出。另验多选逐项回执、在另一台设备回答和后台进程退出。
- `bun run mac:questions` 在隔离的 OMP 会话发起三步问题，分别在单选、文字和最后的单选等待时替换 Pocket 连接服务。核对原生窗口、进程、题目和消息顺序不变，旧答题编号失效。所有回答来自测试用例。正常停服仍会保护等待输入的会话。
- `bun run project:test` 检查创建空项目不自动开窗口。复用请求不会创建重复目录，过期的连接、关闭原生模式、路径、同名目录和链接均被拒绝。通过新项目进入时核对原生工作目录和退出后的文件保留。
- `bun run check` 的双设备测试检查两台都能操作、未配对的设备都不能，并验证手机创建请求不能提供路径、模型或工具设置。
- `bun run duo:controls` 检查离线演示的弹窗和尺寸。模拟器另测 iOS 27.3 的 iPhone 17 Pro Safari、Duo 外屏主屏幕版，从「添加项目」开始，回答三步问题，核对 `/close` 后 OMP 进程与 tmux 窗口归零。Duo 初次启动有系统迁移告警，随后安装和操作均正常。模拟器使用独立设备编号、空项目及合成任务。未用实体设备复测新功能。

## 1.2.0 的验收路径

测试数据使用合成项目和本机固定回复，模型请求不出本机。模拟器与浏览器自动化使用不同的测试配置。

- `bun run menu:test` 在临时 HOME 构建并运行菜单栏使用的 Swift 客户端。核对包含空格、括号和特殊字符的目录可以登记，重复添加不会重置已有选项，移除入口不改原文件。需要 Swift 编译工具。该测试不操作生产菜单栏。
- `bun run project:test` 用真实 OMP 验证原生工作目录、启动配置、重复请求、项目历史、进程内存、成果列表、单选、多选和文字问题。目录移动、被替换、链接或撤销后拒绝从旧入口启动。`bun run mac:approval` 另验原生审批不交给手机。
- `bun run mobile:work` 在 WebKit 和 Chromium 连接同一个临时 Mac 的两台签名浏览器。检查在一台回答后另一台的答题页收起，选项更新、引用、消息操作、缩略图、公式、长回复查找、右栏排序和跨尺寸切换。验证写入草稿、刷新和查看项目不会触发额外的模型调用。
- `bun run workflows` 检查 Pocket 后台筛选和内存状态，关闭前后同时核对 PID 和 tmux 窗口。可选 `REAL_IDLE=1 bun run mac:idle` 等待真实的 5 分钟回收周期，确认桌面终端和草稿保留。
- `bun run duo:controls` 在离线演示中完成项目和提问。`bun run duo:cover` 额外回放主屏幕外屏冷启动时安全区从 0 变为 84 的情况，确认浏览器标签页、小窗和普通尺寸保持原布局。
- 本次在 iOS 27.3 临时模拟器复核了 iPhone Duo 外屏主屏幕版、iPhone 17 Pro 和 iPad Pro 11 英寸的 Safari。均通过临时编号配对，从示例项目新建，Mac 发出普通选择题，手机或平板回答，再用 `/close` 确认关闭。每台测试用的 OMP PID 与 tmux 窗口从 1 降至 0。Duo 模拟器首次启动曾报告系统迁移告警，此后能正常安装图标和操作。这轮没有在实体手机上重测系统推送或所有屏幕组合。

[项目入口](glass/project-home.png) · [手机回答](glass/answer-phone.png) · [Duo 退出确认](glass/close-background.png) · [网页多选](glass/multi-choice.png)

## 分栏和任务恢复

[早期分栏方案，供回归检查参考](glass/wide-compare.png)

- `bun run workflows` 记录临时 tmux 窗口数及原进程存活状态，分别核对正常关闭、未发草稿、仅断开、筛选后台、接回同一进程和开着预览执行 `/close`。`bun run mac:approval` 验证等待批准时阻止关闭。`REAL_IDLE=1 bun run mac:idle` 用实际经过的 5 分钟验证自动收起。`bun run check` 还模拟写入锁查询失败、无效响应、状态未知和确实已占用。

- `bun run preview:test` 覆盖 WebKit 与 Chromium 的 13 组窗口。核对左右分栏、手机窄屏上下分栏、合盖外屏、全屏进出、编辑光标、键盘、旋转、按钮命中与分隔线。`duo:webkit` 和 `duo:chrome` 还会检查实体折叠缝的两种方向。
- `bun run workflows` 在一次性签名环境和两个独立浏览器里同时操作。用合成文件验证 PDF 逐页绘制和缩放、Excel 工作表、PPT 表格、Word 正文、CSV、图片、代码和错误回退。核对收藏、短命令、自动显示名、项目视图、正文检索、归档、历史结果、同一窗口的多条任务与通知重开。第二台设备操作时，第一台的预览链接要保持不变，重新打开记录不得启动 OMP。
- `bun run check` 检查历史过期、结果摘要匹配、已替换文件、软链接、压缩数据预算、超大图片、短命令冲突、观察权限、搜索分页和模拟时钟下的保活行为。`mac:idle` 还检查按原生进程、会话和权限重连后能否恢复工具行。
- iOS 27.3 独立模拟器上用合成资料复验 iPhone 17 Pro、iPad Pro 11 英寸与 Duo 的 Safari，另验证 Duo 的主屏幕模式。Duo 模拟器首次启动曾有数据迁移告警，Safari 自动化部分操作会等待系统动画回调。区分模拟器和物理设备的验收结果。

## 手机操作与阅读

1.1.1 在临时 iPhone 17 Pro、iPhone Duo 外屏和 iPad Pro 11 英寸模拟器中，通过 Safari 与隔离的签名服务配对。每次新建只启动一个本机 OMP 进程，打开「常用技能」后从会话详情确认关闭。三次均验证原进程和 tmux 窗口从 1 降至 0，模型请求为 0。Duo 模拟器额外从主屏幕验证表格预览、技能排序、系统键盘搜索和旋转保留草稿。所有测试使用独立环境和合成资料，未做本版本实体机验收。

- `bun run quick:test` 在 WebKit 和 Chromium 里分别检查 13 组窗口。验证星标和详情入口、排序、中文搜索、无结果、外接键盘选择、草稿保留与冲突提示。`bun run workflows` 另用两台有签名的测试设备，验证文件预览中切换技能后仍是同一个下载链接，另一台设备的收藏顺序一致。
- `bun run duo:focus` 和 `terminal:webkit`、`terminal:chrome` 检查分栏里的代码和补丁、增删行统计、复制按钮、折行、返回上一级、定位原文、工作区读取与原生会话的目录边界。

- `bun run demo` 重建离线演示。`bun run experience` 在 WebKit、Chromium 各跑 13 种视窗，检查深浅两种外观、按钮可点击范围、键盘、输入法组合事件、搜索、原草稿、Esc、Tab、最大字号以及短窗口的首个搜索结果。演示不访问真实服务。
- `bun run native:mobile` 的临时用户有 48 份合成技能。检查按名称过滤、翻页、无匹配、选中后不自动提交、草稿原文保留。另检查表格滚动仅作用于表格、行内代码、转义竖线、右对齐数字、代码块、列表、引用和 HTML 字面量。
- `bun run check` 覆盖旧会话格式、重复请求、失败后的重试以及切换会话后迟到的响应。列表仅传名称和注册数量，测试不需要个人技能目录。
- iOS 27.3 的临时 iPhone Duo 模拟器通过 Safari 安装合成演示，验证在主屏幕图标输入 `/skills`、点技能后继续输入、`/skill cd` 加 Tab 补全及软键盘位置。首启曾报告系统数据迁移失败，随后 Safari、主屏幕应用和键盘交互均可操作。该项只代表模拟器。

## 原生会话和工具

1. `bun run check` 核对配置解析、命令别名、环境搜索路径、新建记录、只读边界和异步任务。`bun run setup:test` 检查原生模式的本机开关、权限、链接保护与关闭状态。
2. `bun run native:mobile` 在 WebKit 和 Chromium 中使用临时设备、临时 OMP 和本地固定响应器。点 ＋、执行 `/new` 或 `/isolated` 并核对进程数。查看 `/skills sample-check` 不产生模型请求，`/skill:sample-check` 和 `/skill project-notes` 通过普通 OMP 消息进入模型。测试内使用合成技能，不能据此推断某人的实际账号权限。
3. 使用者可在 Mac 运行 `./omp-pocket skills`，核对实际后台可见的默认名称。在一条可控制的原生会话输入 `/skills` 并筛选已安装技能。先用只读任务核对实际返回，再试正式工作。检查只读和隔离会话不能借助快捷命令启用 Mac 工具。
4. 复验长命令时，使用自己的测试窗口，观察 OMP 转入后台的事件、Pocket 窗口的状态和结束回执。审批、运行中、草稿或 Mac 正在查看的窗口应继续保留。进度和通知仅覆盖 Pocket 观察到的活动。

## 0.9.0 任务通知、交付和外屏

### 真机测试通知

2026 年 12 月 15 日，使用者在 iPhone Duo 上确认收到 0.9.0 的测试通知。这里记录的是手动测试通知送达。长任务达到 90 秒的首次进度提醒、每 3 分钟的后续提醒和各类任务结束状态由独立测试覆盖，不计入这次真机确认。

[从主屏幕安装到测试通知](INSTALL.md#安装到主屏幕) · [单独验证新设备](INSTALL.md#开启并测试通知)

### 如何复验

- `bun run duo:identity` 使用 WebKit 和 Chromium 检查 iPhone、两类 iPad 网页标识、主屏幕 App 与 Mac 的首次提示。确认只看提示不会创建配对密钥，已有绑定继续可用。`bun run setup:test` 检查 Mac 终端在显示网址时按先安装、后申请编号的顺序引导。

- `bun run check` 包含旧版信任兼容、独立撤销、多台设备同时使用、旧通道拒绝、回执、增量还原、交付路径与文件变更检查。通知用临时密钥、隔离传输和可控时钟。另在本地执行通知脚本，检查锁屏文案、跳转和前台消息范围。
- `bun run delivery:test` 在 WebKit、Chromium 上各创建独立的两套浏览器配置，运行本机签名服务和隔离 OMP。覆盖恢复草稿、分块下载、图片预览、丢失分块回执、丢失最终响应、发送前断网、恢复通道、两台轮流发送和单独退出。Chromium 另行注册实际 Service Worker，用模拟浏览器授权与订阅验证两种推送模式及关闭。测试后端不连接外部推送服务。
- `bun run duo:cover` 回放 466 × 678 外屏、84 像素右侧状态区、折回、按键中心和不同键盘高度。对照没有右侧状态区的窄窗口及普通双侧安全区。`bun run duo:pwa` 单独验证内屏横向的状态栏与系统边缘控件之间仍有足够余量。
- 在 Xcode 27.3 的独立 iPhone Duo 模拟器中，由 Safari 添加合成演示到主屏幕，核对 1398 × 2034 外屏。打开 Web App 后逐一触发新建、查找、对照、命令、代码、Mac、任务和详情，试用英文软键盘、光标和 Esc，再切换系统外观。首次启动报告系统数据迁移告警，之后 Safari 与主屏幕 Web App 均能打开。只清理本次创建的设备。[浅色外屏](glass/duo-cover.png) · [深色键盘](glass/duo-cover-keys.png)
- 对 10 MiB 合成文件测量加密分块请求正文。原方式 54 个分块、17.81 MiB，新方式 14 个分块、13.34 MiB。对同一段 3,000 字中文分 60 次追加，在同一测试信封下完整发送约 411 KiB，增量发送约 68 KiB。数字不含 HTTP/TLS、额外握手、最终提示或真实网络耗时。
- 在另一台设备复验时，需要设备授权和实际提供商网络。用主屏幕图标进入 `/notify`，点击「发送测试通知」，先确认通知中心收到，再让任务在后台运行超过 3 分钟并检查进度与最终提醒。两种「通知里写什么」各看一遍锁屏。Mac 端收到推送服务的成功响应无法单独证明锁屏已呈现。

## 0.8.3 跨屏适配

`bun run screens` 使用 WebKit 和 Chromium 打开合成离线终端。每个引擎回放 189 组视窗，每组覆盖阅读、输入和命令补全，共 567 个状态。宽度从 320 到 1920 CSS 像素。另测连续旋转、键盘错误回报、窗口按钮、会话抽屉、完整草稿和选区、58 像素高的 Safari 命令栏。报告位于本机 `docs/glass/checks/grid-*.json`。视窗数量不代表测试过相同数量的实体设备。

### Xcode 27.3 模拟器

以下设备使用临时模拟器、Safari「添加到主屏幕」和合成工作区，无需真实账号或配对。表中为展开或竖向的逻辑尺寸，横屏交换两轴。

| 设备 | 尺寸 | 重点复核 |
| --- | --- | --- |
| iPhone SE 第三代 | 375 × 667 | 小屏键盘、横向仅余 145 像素、旋转与收键盘 |
| iPhone 13 mini | 375 × 812 | 两侧安全区、横向输入和草稿 |
| iPhone 17 Pro | 402 × 874 | 打字时输入宽度从 94 增至 226 像素，Safari 横向最短可见高度 58 像素 |
| iPhone 18 Pro Max | 440 × 956 | 向两侧旋转、系统临时只报告 68 像素遮挡时的恢复 |
| iPhone Duo | 669 × 951 | 顶部时钟区域、标题点击、带键盘转回、Esc |
| iPad mini (A20 Pro) | 756 × 1158 | 全屏、375 × 486 和 996 × 710 浮窗，左右侧栏和系统窗口按钮 |
| iPad Pro 11 英寸 (M5) | 834 × 1210 | 旋转时短暂出现正方形窗口。回转后分别测试立即恢复的屏幕读数和晚一帧恢复的 834 × 834 读数。键盘可用高度从 406 误报为 192.9，以及从 870 误报为 413.3 时，都要保留正确的输入位置和草稿 |
| iPad Pro 13 英寸 (M5) | 1032 × 1376 | 横竖屏侧栏、输入、收键盘和 375 × 690 窄窗 |

首次出现系统滑行输入说明时，先退出说明，再验证正常键盘。Duo 模拟器首次启动报告过系统数据迁移告警，随后实测了主屏幕图标、标题点击、带键盘旋转和 Esc。模拟器中使用英文软键盘，浏览器回放补充中文草稿、输入法合成事件和不同的键盘高度。第三方悬浮键盘、硬件键盘组合和所有系统版本未逐一实机验证。保留原设备绑定时，使用下方本地预览复验，避免把测试模拟器接入日常会话。

## 0.8.2 主屏幕竖屏

`duo:portrait` 在 WebKit 和 Chromium 模拟竖屏窗口 669 × 869、外屏读数 466 × 678 和完整面板 669 × 951。检查已保存的旧上移偏好不会在竖屏生效、侧栏选会话、双栏和查找、系统明暗切换、标题和按键可点击、键盘开合及偏移、底部手势区、普通浏览器。再模拟可点击高度先于窗口读数更新，确认能恢复完整高度。屏幕数据只来自测试样本。

### iOS 27.3 实测范围

在新建的 iPhone Duo 模拟器上使用 Safari「添加到主屏幕」，打开固定演示会话。对照版本只使用本机地址，不使用真实设备数据。下列读数以 CSS 像素为单位。

| 检查 | 观察结果 |
| --- | --- |
| 默认安装及单独设置全屏显示 | 竖屏 669 × 869，大视口高度为 951，顶部安全区为 0 |
| 同一个旧图标更新页面 | 启动和刷新后仍为 669 × 869 |
| 新图标启用透明状态栏 | 竖屏 669 × 951，顶部安全区为 82。测试点中纵坐标 81 未收到点击，85、100、130 收到点击 |
| 新旧图标同时保留 | 同一网址的第二个图标没有读到第一个图标的测试存储标记，重新打开第一个图标仍可读到原标记 |
| 英文键盘旋转 | 竖屏第一次输入结束于 572，横屏为 374，转回时系统曾报告 254.5。修复后输入框回到 572，Esc 在 550 收到点击，收起后草稿保留 |
| 首次从横屏带键盘转入 | 无竖屏样本时输入框结束于 556，Esc 收到点击 |
| 主题 | 同一窗口跟随系统深色、浅色、再深色，已输入的 5 个字符仍在 |

仅模拟器上的本地诊断页回报尺寸及是否存在测试标记。仓库里的 `duo:preview` 禁止网络连接请求，只加载同一地址的静态资源。中文输入法高度另外使用浏览器回放核验。受系统状态栏策略和图标安装时间影响，实际手机读数可能不同。

### 在 iPhone 或 iPad 模拟器上复核

启动一台专用的 iPhone 或 iPad 模拟器。在项目目录运行 `bun run screens:preview`（也可继续使用 `bun run duo:preview`），用模拟器 Safari 打开终端显示的本机地址，依次点分享、添加到主屏幕，确认「作为网页 App 打开」已启用。保留终端进程，从新图标启动。这个本机页面只提供固定样例与静态资源，不连接 OMP，也不需要邮箱或设备配对。它使用随机端口，停止后旧地址会失效。复核结束按 Ctrl+C。

1. 展平内屏，竖屏点右栏命令按钮选 `/viewport`，记录高度、顶部安全区和状态。轻点标题，确保能打开详情。
2. 打开键盘，输入几字不发送。向左和向右横置，转回竖屏，收起键盘，检查首行、输入区和草稿。再切换会话，展开和收起侧栏。
3. 切换系统深浅色，检查状态、标题和按钮是否重叠。iPad 上拖动窗口右下角，确认窗口控制键与会话入口可以分别点击。Duo 上折回外屏再展开。截图只保留样例页面。模拟器无法证明已安装的真机图标有相同的状态栏行为。

## 0.8 历史、后台与附件

- `mac:idle` 仅使用临时的本地 OMP 和私有 tmux，验证预览与确认、跨重启接入、原生图片、当前会话和草稿保护、收起后仍可恢复。默认推进空闲采样时间，`REAL_IDLE=1 bun run mac:idle` 使用真实间隔。
- `mac:approval` 检查未决审批不可被收起。`mac:catalog` 验证普通桌面、失效的窗口句柄、重复点击、错误权限、历史恢复和原目录保留。
- `terminal:test` 通过临时设备检查分块、校验、重发、文件落盘和图片传入测试模型。`terminal:webkit`、`terminal:chrome` 还会实际操作选择器。
- `duo:controls` 覆盖图片与文件草稿、移除、只读、大小和数量保护、预览、跨会话关闭、短窗口首页和二次选择。 `duo:appearance` 区分淡黄和深蓝控制区，保持正文与代码配色对比。

## 0.7.1 快捷键与退出

`duo:keys` 检查精简栏和完整栏的 Esc 可见性、点击中心、命令取消、输入焦点、按键大小及重叠。`terminal:webkit` 与 `terminal:chrome` 验证仅关闭当前独立会话、原记录恢复、忙碌与草稿拦截。`mac:browser` 验证退出 Mac 访客后，仍可用当前绑定重新选择同一运行中窗口。都使用临时样本。

## 0.7 复验

- `duo:focus` 用两种引擎检查主屏幕默认布局、会话栏偏好、长草稿扩展、最近列表及搜索键盘、后台会话结束提示、原权限与只读、连续成功工具折叠、错误保留、命令面板、Diff 与文件定位。包含三档透明度和 Chromium 增强对比度测试。
- `terminal:test` 验证签名请求、完整目录回退、版本命中、错误游标与目录变化。`catalog:payload` 使用 10、50、100 条合成索引，计算各 30 次响应的实际加密载荷。
- 两个 `terminal:` 浏览器脚本都从临时工作区读回测试文件。`mac:browser` 在真实的隔离签名通道上切换活跃和已恢复的 Mac 会话，并确认不显示工作目录入口。
- `upgrade:test` 同时恢复一条已对话的记录和一条刚创建的记录，核对身份、四条显示记录、当前选择和模型调用次数。仅一次性升级回执能触发恢复。
- 比较上一版布局时用 `POCKET_PREVIOUS=/path/to/old.html bun run duo:pwa`。macOS 的 `e2e` 会验证隔离子进程不能读取用户主目录下的项目清单，请从用户主目录下的检出目录执行。

## 主屏幕与会话交接

- `mac:catalog` 和 `mac:browser` 在临时配置中检查反向发现和接入。使用本机 OMP、tmux、私有套接字与固定模型。验证不同会话的选择、重复连接和查看权限。`mac:approval` 用需审批的工具写入作为反例，确认审批留在 Mac 且文件未生成。
- `duo:return` 模拟内外屏读数不一致、从竖屏返回横屏和初次载入时窗口已缩短的情形。验证 951 × 587 的点击边界、顶栏与外层页面不滚动、正文独立滚动、重复打开键盘、12 秒自动还原、点标题确认和手动撤销。完整窗口、可触达标题和视窗读数滞后由测试驱动分别模拟，不代表 iOS 已释放系统区域。
- `duo:appearance` 在同一页面深色 → 浅色 → 深色切换，核对正文背景和系统主题色、主操作颜色、正文及代码配色的对比度，以及编辑焦点、草稿和选区。
- `mac:picker` 在隔离目录启动两端真实 OMP，通过虚拟终端检查新建时的标题、跨目录筛选、桌面接手、同一日志、改名、写入保护和手机恢复。
- `duo:pwa` 按深色与浅色分别检查 18 种布局。用 `POCKET_PREVIOUS` 指向早期离线演示可重新测量前后尺寸。
- `duo:corners` 用保守的圆形遮罩验证图标和文字的位置、按钮中心点击、字体一致性、字号重置和偏好迁移。遮罩是测试条件，未宣称为硬件精确半径。
- `duo:rotation` 在同一页面内打开搜索、输入并旋转，模拟旧的视觉视窗和多次重复事件。比较旧版时可提供 `POCKET_BEFORE_TURN` 指向旋转修复前的离线演示。
- 用 `POCKET_SHOTS=1` 生成本地截图。只有合成样本可加入仓库。测试不会将工作会话正文输出到报告。

## Duo 真机回转检查

[主屏幕横屏示例](glass/return-light.png)

保留原绑定，先处理未发送的草稿。点会话标题，用详情底部的刷新按钮加载当前版本。竖屏打开查找，再回输入区键入几字，横屏收起键盘。检查输入框贴近下沿、草稿不丢、右侧按钮可点。点右侧终端图标选择 `/viewport` 可查看当前读数，无需弹出键盘。

竖屏显示「系统顶部」时，核对标题没有被切掉，键盘开合后草稿和方向键仍可用。横屏显示「系统保留」并且确有留白时，收起键盘，可点标题旁的「贴顶」。如果顶栏被裁掉，等 12 秒或点「还原」即可退出。只有在能看见、能点到会话标题时才轻点标题保留。完整高度下不会要求试用。无需清除网页数据或删除主屏幕图标。

## Duo 输入与折叠

`bun run demo` 构建隔离演示，之后的布局和输入脚本都读取这个本地文件。`duo:identity` 与 `duo:reopen` 另起仅监听本机的临时服务验证设备密钥复用。用 `POCKET_SHOTS=1 bun run duo:webkit` 和 `POCKET_SHOTS=1 bun run duo:keys` 刷新图例。浏览器二进制须与锁文件的 Playwright 版本匹配。键盘脚本接受可选的 `POCKET_PREVIOUS`，传入旧版离线演示的绝对路径可以再次计算前后差异。省略时仅评测当前界面，输出写入 `docs/glass/checks/keyboard-local.json` 并保留原有对比记录。线上部署和登录项状态检查单独记录，测试脚本不操作生产服务。

- `duo.mjs` 覆盖 WebKit 公布的十种视窗组合、非对称安全区、命令列表、宽屏对照、只读、折叠和滚动。分段矩形和键盘可视区域是模拟值。
- `duo-keys.mjs` 在两种浏览器测试八种键盘尺寸、点击范围、长按、包含 emoji 和组合音标的草稿、选区、中文组合事件、长文本跟随、多会话编辑位置与运行中停止。真实输入法候选窗由手机系统控制。
- `duo-gestures.mjs` 验证展开时触底再折回的阅读位置、长输出切换和草稿隔离。Chromium 增测触控滚动、横向代码和命令列表。
- `browser-identity.mjs` 在临时身份上同时打开两个标签页，检查首次连接产生的密钥一致。再用另一个隔离的浏览器配置发起申请并停止等待，确认第一次绑定仍可用。回执不保存设备编号或密钥。
- `device-restart.mjs` 为 WebKit 与 Chromium 分别创建临时、可持久化的浏览器配置，绑定本地测试服务，彻底退出浏览器再重开。确认同一密钥签名、同一会话编号、正文未以明文存储、未发草稿只在点击恢复后回到输入框，且 `/context` 可正常查询。脚本不读取系统 Safari 数据。
- 检查登录配置用 `omp-pocket autostart status` 和 `codesign --verify --strict --deep "$HOME/Applications/OMP Pocket.app"`。本机运行状态用 `omp-pocket check` 读取，避免在有正在运行的任务时做冷启动。
